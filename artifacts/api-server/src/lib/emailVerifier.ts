import dns from "dns/promises";
import net from "net";
import { randomBytes } from "crypto";

// ─── Static lists ─────────────────────────────────────────────────────────────

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "tempmail.com", "throwaway.email",
  "yopmail.com", "sharklasers.com", "guerrillamailblock.com", "grr.la",
  "guerrillamail.info", "guerrillamail.biz", "guerrillamail.de",
  "guerrillamail.net", "guerrillamail.org", "spam4.me", "trashmail.com",
  "trashmail.me", "trashmail.at", "trashmail.io", "dispostable.com",
  "mailnull.com", "maildrop.cc", "spamgourmet.com", "spamgourmet.net",
  "spamgourmet.org", "spam.la", "getairmail.com", "fakeinbox.com",
  "10minutemail.com", "10minutemail.net", "10minutemail.org", "10minutemail.de",
  "minutemail.com", "mailnesia.com", "spam.su", "binkmail.com",
  "spamherr.com", "trashcanmail.com", "throwam.com",
]);

const ROLE_PREFIXES = new Set([
  "admin", "info", "support", "help", "contact", "noreply", "no-reply",
  "webmaster", "postmaster", "hostmaster", "abuse", "sales", "marketing",
  "billing", "office", "hr", "jobs", "careers", "team", "staff",
  "hello", "mail", "email", "newsletter", "notifications", "alerts",
  "security", "privacy", "legal", "press", "media",
]);

/**
 * Domains/providers known to accept ALL RCPT TO queries during SMTP — they
 * respond 250 to any address but may bounce afterward.  Treat as catch-all.
 */
const ACCEPT_ALL_PROVIDERS = new Set([
  "gmail.com", "googlemail.com", "google.com",
  "outlook.com", "hotmail.com", "live.com", "msn.com", "microsoft.com",
  "yahoo.com", "yahoo.co.uk", "yahoo.fr", "yahoo.de", "yahoo.es",
  "yahoo.com.au", "yahoo.it", "yahoo.ca", "ymail.com",
  "icloud.com", "me.com", "mac.com",
  "amazon.com",
  "twitter.com", "x.com", "vmware.com", "ibm.com",
  "nytimes.com", "facebook.com", "box.net",
  "zoho.com", "zohomail.com",
  "protonmail.com", "proton.me", "pm.me",
]);

// ─── Types ────────────────────────────────────────────────────────────────────

export interface EmailCheckResult {
  email: string;
  is_reachable: "safe" | "invalid" | "risky" | "unknown";
  misc: { is_disposable: boolean; is_role_account: boolean };
  mx: { accepts_mail: boolean; records: string[] };
  smtp: {
    can_connect_smtp: boolean;
    has_full_inbox: boolean;
    is_catch_all: boolean;
    is_deliverable: boolean;
    is_disabled: boolean;
  };
  syntax: { is_valid_syntax: boolean; domain: string; username: string };
}

interface SmtpResult {
  canConnect: boolean;
  isDeliverable: boolean;
  hasFullInbox: boolean;
  isCatchAll: boolean;
  isDisabled: boolean;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isValidEmailSyntax(email: string): { valid: boolean; username: string; domain: string } {
  const emailRegex =
    /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/;
  const parts = email.split("@");
  if (parts.length !== 2) return { valid: false, username: "", domain: "" };
  return {
    valid: emailRegex.test(email),
    username: parts[0] ?? "",
    domain: parts[1] ?? "",
  };
}

async function getMxRecords(domain: string): Promise<string[]> {
  try {
    const records = await dns.resolveMx(domain);
    records.sort((a, b) => a.priority - b.priority);
    return records.map((r) => r.exchange);
  } catch {
    return [];
  }
}

// ─── SMTP conversation ────────────────────────────────────────────────────────
//
// Protocol flow:
//   Server → 220 (banner)
//   Client → EHLO reacher.email
//   Server → 250-... (multi-line ok) / 250 <final>
//   Client → MAIL FROM:<probe@reacher.email>
//   Server → 250
//   Client → RCPT TO:<real@email.com>
//   Server → 250 ← isDeliverable = true
//   Client → RCPT TO:<random-fake@domain.com>   ← catch-all probe
//   Server → 250 ← isCatchAll = true / 5xx ← not catch-all
//   Client → QUIT
//
async function runSmtpConversation(
  mxHost: string,
  realEmail: string,
  domain: string,
  timeoutMs: number,
): Promise<SmtpResult> {
  const fakeUser1 = `zz${randomBytes(6).toString("hex")}`;
  const fakeEmail1 = `${fakeUser1}@${domain}`;

  return new Promise((resolve) => {
    let resolved = false;
    let canConnect = false;
    let isDeliverable = false;
    let hasFullInbox = false;
    let isCatchAll = false;
    let isDisabled = false;
    let stage = 0; // 0=banner 1=ehlo 2=mail-from 3=rcpt-real 4=rcpt-fake 5=quit
    let buffer = "";

    const finish = () => {
      if (!resolved) {
        resolved = true;
        try { socket.destroy(); } catch { /* ignore */ }
        resolve({ canConnect, isDeliverable, hasFullInbox, isCatchAll, isDisabled });
      }
    };

    const socket = net.createConnection({ host: mxHost, port: 25, family: 4 });
    socket.setTimeout(timeoutMs);

    const send = (cmd: string) => {
      try { socket.write(cmd + "\r\n"); } catch { finish(); }
    };

    socket.on("connect", () => { canConnect = true; });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("ascii");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line) continue;
        const code = parseInt(line.substring(0, 3), 10);
        if (isNaN(code)) continue;
        const isFinal = line[3] !== "-"; // '250 ' vs '250-'

        switch (stage) {
          case 0: // waiting for banner
            if (code === 220) {
              send("EHLO reacher.email");
              stage = 1;
            } else if (code >= 400) {
              finish();
            }
            break;

          case 1: // waiting for end of EHLO response
            if (!isFinal) break; // more EHLO lines to come
            if (code === 250) {
              send("MAIL FROM:<probe@reacher.email>");
              stage = 2;
            } else {
              finish();
            }
            break;

          case 2: // MAIL FROM response
            if (code === 250) {
              send(`RCPT TO:<${realEmail}>`);
              stage = 3;
            } else {
              finish();
            }
            break;

          case 3: // RCPT TO (real email) response
            if (code === 250) {
              isDeliverable = true;
              send(`RCPT TO:<${fakeEmail1}>`);
              stage = 4;
            } else if (code === 452 || code === 421) {
              hasFullInbox = true;
              send("QUIT");
              stage = 5;
            } else if (code === 550 || code === 551 || code === 553 || code === 554) {
              isDisabled = true;
              send("QUIT");
              stage = 5;
            } else {
              // 4xx/5xx other — not deliverable
              send("QUIT");
              stage = 5;
            }
            break;

          case 4: // RCPT TO (fake email) — catch-all probe
            if (code === 250) {
              isCatchAll = true;
            }
            // Whether the server accepted or rejected the fake address, we're done
            send("QUIT");
            stage = 5;
            break;

          case 5:
            if (code === 221 || code >= 200) {
              finish();
            }
            break;
        }
      }
    });

    socket.on("timeout", () => { send("QUIT"); finish(); });
    socket.on("error", finish);
    socket.on("close", finish);
  });
}

/**
 * Try the SMTP conversation against up to `maxMx` MX hosts.
 * Returns the first successful SMTP connection result, or the last failure.
 */
async function checkSmtpWithFallback(
  mxRecords: string[],
  email: string,
  domain: string,
  timeoutMs = 20_000,
  maxMx = 3,
): Promise<SmtpResult> {
  const hostsToTry = mxRecords.slice(0, maxMx);
  let lastResult: SmtpResult = {
    canConnect: false,
    isDeliverable: false,
    hasFullInbox: false,
    isCatchAll: false,
    isDisabled: false,
  };

  for (const mx of hostsToTry) {
    try {
      const result = await runSmtpConversation(mx, email, domain, timeoutMs);
      lastResult = result;
      if (result.canConnect) {
        // Got a real response (accept or reject) — stop trying fallbacks
        return result;
      }
      // canConnect = false means the port was blocked or timed out — try next MX
    } catch {
      // Try next MX
    }
  }

  return lastResult;
}

// ─── Main export ──────────────────────────────────────────────────────────────

export async function checkEmail(email: string): Promise<EmailCheckResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const syntax = isValidEmailSyntax(normalizedEmail);

  if (!syntax.valid) {
    return {
      email: normalizedEmail,
      is_reachable: "invalid",
      misc: { is_disposable: false, is_role_account: false },
      mx: { accepts_mail: false, records: [] },
      smtp: { can_connect_smtp: false, has_full_inbox: false, is_catch_all: false, is_deliverable: false, is_disabled: false },
      syntax: { is_valid_syntax: false, domain: syntax.domain, username: syntax.username },
    };
  }

  const isDisposable = DISPOSABLE_DOMAINS.has(syntax.domain);
  const isRoleAccount = ROLE_PREFIXES.has(syntax.username.toLowerCase());
  const isKnownAcceptAll = ACCEPT_ALL_PROVIDERS.has(syntax.domain);

  const mxRecords = await getMxRecords(syntax.domain);
  const acceptsMail = mxRecords.length > 0;

  let smtp: SmtpResult = {
    canConnect: false,
    isDeliverable: false,
    hasFullInbox: false,
    isCatchAll: isKnownAcceptAll,
    isDisabled: false,
  };

  if (acceptsMail) {
    try {
      const raw = await checkSmtpWithFallback(mxRecords, normalizedEmail, syntax.domain);
      smtp = { ...raw, isCatchAll: raw.isCatchAll || isKnownAcceptAll };
    } catch {
      smtp.isCatchAll = isKnownAcceptAll;
    }
  }

  // ─── Reachability scoring ──────────────────────────────────────────────────
  //
  //  invalid  = no valid syntax, no MX, or explicitly rejected mailbox
  //  risky    = catch-all, disposable, full inbox, or role account
  //  safe     = SMTP-verified deliverable, no flags
  //  unknown  = MX exists but could not verify via SMTP (port 25 blocked, etc.)
  //
  let is_reachable: EmailCheckResult["is_reachable"] = "unknown";

  if (!syntax.valid || !acceptsMail) {
    is_reachable = "invalid";
  } else if (smtp.isDisabled) {
    is_reachable = "invalid";
  } else if (smtp.isCatchAll) {
    is_reachable = "risky";
  } else if (isDisposable) {
    is_reachable = "risky";
  } else if (smtp.hasFullInbox) {
    is_reachable = "risky";
  } else if (smtp.isDeliverable && smtp.canConnect) {
    is_reachable = isRoleAccount ? "risky" : "safe";
  } else {
    is_reachable = "unknown";
  }

  return {
    email: normalizedEmail,
    is_reachable,
    misc: { is_disposable: isDisposable, is_role_account: isRoleAccount },
    mx: { accepts_mail: acceptsMail, records: mxRecords },
    smtp: {
      can_connect_smtp: smtp.canConnect,
      has_full_inbox: smtp.hasFullInbox,
      is_catch_all: smtp.isCatchAll,
      is_deliverable: smtp.isDeliverable,
      is_disabled: smtp.isDisabled,
    },
    syntax: { is_valid_syntax: syntax.valid, domain: syntax.domain, username: syntax.username },
  };
}
