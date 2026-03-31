import dns from "dns/promises";
import net from "net";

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
//   Server → 250-... (multi-line) / 250 <final line>
//   Client → MAIL FROM:<probe@reacher.email>
//   Server → 250
//   Client → RCPT TO:<email>
//   Server → 250 (deliverable) / 452/421 (full inbox) / 550-554 (disabled) / other
//   Client → QUIT
//
async function runSmtpConversation(
  mxHost: string,
  email: string,
  timeoutMs: number,
): Promise<SmtpResult> {
  return new Promise((resolve) => {
    let resolved = false;
    let canConnect = false;
    let isDeliverable = false;
    let hasFullInbox = false;
    let isDisabled = false;
    let stage = 0; // 0=banner 1=ehlo 2=mail-from 3=rcpt 4=quit
    let buffer = "";

    const finish = () => {
      if (!resolved) {
        resolved = true;
        try { socket.destroy(); } catch { /* ignore */ }
        resolve({ canConnect, isDeliverable, hasFullInbox, isCatchAll: false, isDisabled });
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

          case 1: // waiting for final line of EHLO response
            if (!isFinal) break; // intermediate multi-line response — keep waiting
            if (code === 250) {
              send("MAIL FROM:<probe@reacher.email>");
              stage = 2;
            } else {
              finish();
            }
            break;

          case 2: // MAIL FROM response
            if (code === 250) {
              send(`RCPT TO:<${email}>`);
              stage = 3;
            } else {
              finish();
            }
            break;

          case 3: // RCPT TO response — this is the key verification step
            if (code === 250) {
              isDeliverable = true;
            } else if (code === 452 || code === 421) {
              hasFullInbox = true;
            } else if (code === 550 || code === 551 || code === 553 || code === 554) {
              isDisabled = true;
            }
            // Regardless of result, end the conversation cleanly
            send("QUIT");
            stage = 4;
            break;

          case 4:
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
 * Try the SMTP conversation against up to `maxMx` MX hosts in priority order.
 * Falls back to the next MX if port 25 is blocked or the connection times out.
 */
async function checkSmtpWithFallback(
  mxRecords: string[],
  email: string,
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
      const result = await runSmtpConversation(mx, email, timeoutMs);
      lastResult = result;
      if (result.canConnect) {
        // Got a real server response — stop trying fallbacks
        return result;
      }
      // canConnect = false means port 25 was blocked/timed out — try next MX
    } catch {
      // Socket error — try next MX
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

  const mxRecords = await getMxRecords(syntax.domain);
  const acceptsMail = mxRecords.length > 0;

  let smtp: SmtpResult = {
    canConnect: false,
    isDeliverable: false,
    hasFullInbox: false,
    isCatchAll: false,
    isDisabled: false,
  };

  if (acceptsMail) {
    try {
      smtp = await checkSmtpWithFallback(mxRecords, normalizedEmail);
    } catch {
      // SMTP check failed entirely — leave defaults (all false)
    }
  }

  // ─── Reachability scoring (original logic) ────────────────────────────────
  //
  //  safe    = SMTP confirmed deliverable, not disposable, not full inbox
  //  risky   = disabled, full inbox, disposable, or role account
  //  invalid = bad syntax or no MX records
  //  unknown = MX exists but SMTP unreachable (port 25 blocked, timeout, etc.)
  //
  let is_reachable: EmailCheckResult["is_reachable"] = "unknown";

  if (!syntax.valid || !acceptsMail) {
    is_reachable = "invalid";
  } else if (smtp.isDeliverable && !isDisposable && !smtp.hasFullInbox) {
    is_reachable = isRoleAccount ? "risky" : "safe";
  } else if (smtp.isDisabled || smtp.hasFullInbox) {
    is_reachable = "risky";
  } else if (isDisposable) {
    is_reachable = "risky";
  } else if (acceptsMail) {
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
