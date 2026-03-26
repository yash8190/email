import dns from "dns/promises";
import net from "net";
import { randomBytes } from "crypto";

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
 * Domains known to accept ALL email addresses during SMTP verification
 * (catch-all infrastructure or deliberate anti-harvesting policy).
 * Emails at these providers cannot be confirmed via SMTP and should be
 * treated as "risky" even if the RCPT TO returns 250.
 */
const ACCEPT_ALL_PROVIDERS = new Set([
  // Google Workspace / Gmail
  "gmail.com", "googlemail.com", "google.com",
  // Microsoft
  "outlook.com", "hotmail.com", "live.com", "msn.com", "microsoft.com",
  // Yahoo
  "yahoo.com", "yahoo.co.uk", "yahoo.fr", "yahoo.de", "yahoo.es",
  "yahoo.com.au", "yahoo.it", "yahoo.ca", "ymail.com",
  // Apple
  "icloud.com", "me.com", "mac.com",
  // Amazon
  "amazon.com",
  // Large enterprise that block/mislead SMTP probing
  "twitter.com", "x.com", "vmware.com", "ibm.com",
  "nytimes.com", "facebook.com", "box.net",
  // Zoho (accept-all by default)
  "zoho.com", "zohomail.com",
  // Proton
  "protonmail.com", "proton.me", "pm.me",
]);

export interface EmailCheckResult {
  email: string;
  is_reachable: "safe" | "invalid" | "risky" | "unknown";
  misc: {
    is_disposable: boolean;
    is_role_account: boolean;
  };
  mx: {
    accepts_mail: boolean;
    records: string[];
  };
  smtp: {
    can_connect_smtp: boolean;
    has_full_inbox: boolean;
    is_catch_all: boolean;
    is_deliverable: boolean;
    is_disabled: boolean;
  };
  syntax: {
    is_valid_syntax: boolean;
    domain: string;
    username: string;
  };
}

function isValidEmailSyntax(email: string): { valid: boolean; username: string; domain: string } {
  const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/;
  const parts = email.split("@");
  if (parts.length !== 2) return { valid: false, username: "", domain: "" };
  const [username, domain] = parts;
  return {
    valid: emailRegex.test(email),
    username: username ?? "",
    domain: domain ?? "",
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

interface SmtpResult {
  canConnect: boolean;
  isDeliverable: boolean;
  hasFullInbox: boolean;
  isCatchAll: boolean;
  isDisabled: boolean;
}

/**
 * Run a full SMTP conversation against mxHost:25.
 *
 * The conversation checks the real email AND a randomly-generated address at
 * the same domain.  If the server accepts both, the domain is catch-all.
 *
 * Steps:
 *   220 → EHLO
 *   250 (final) → MAIL FROM
 *   250 → RCPT TO: <real email>   ← is_deliverable
 *   250 → RCPT TO: <random@domain> ← if 250 again: is_catch_all
 *   → QUIT
 */
async function checkSmtp(mxHost: string, email: string, domain: string): Promise<SmtpResult> {
  const fromEmail = "check@reacher.email";
  // Random mailbox that almost certainly does not exist
  const fakeEmail = `x${randomBytes(8).toString("hex")}@${domain}`;

  return new Promise((resolve) => {
    const TIMEOUT_MS = 12000;
    let resolved = false;

    let canConnect = false;
    let isDeliverable = false;
    let hasFullInbox = false;
    let isCatchAll = false;
    let isDisabled = false;

    // Stages:
    //  0 = waiting for 220
    //  1 = sent EHLO, waiting for final 250
    //  2 = sent MAIL FROM, waiting for 250
    //  3 = sent RCPT TO (real), waiting for response
    //  4 = sent RCPT TO (fake), waiting for response
    //  5 = done
    let stage = 0;
    let buffer = "";

    const finish = () => {
      if (!resolved) {
        resolved = true;
        socket.destroy();
        resolve({ canConnect, isDeliverable, hasFullInbox, isCatchAll, isDisabled });
      }
    };

    const socket = net.createConnection({ host: mxHost, port: 25 });
    socket.setTimeout(TIMEOUT_MS);

    const send = (cmd: string) => socket.write(cmd + "\r\n");

    socket.on("connect", () => { canConnect = true; });

    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line) continue;
        const code = parseInt(line.substring(0, 3), 10);
        const isFinal = line[3] === " "; // '250 ' vs '250-'

        switch (stage) {
          case 0:
            if (code === 220) {
              send("EHLO reacher.email");
              stage = 1;
            } else if (code >= 400) {
              finish();
            }
            break;

          case 1:
            // Wait for the LAST line of EHLO response (the one with a space separator)
            if (isFinal) {
              if (code === 250) {
                send(`MAIL FROM:<${fromEmail}>`);
                stage = 2;
              } else {
                finish();
              }
            }
            break;

          case 2:
            if (code === 250) {
              send(`RCPT TO:<${email}>`);
              stage = 3;
            } else {
              finish();
            }
            break;

          case 3:
            if (code === 250) {
              isDeliverable = true;
              // Now test the random fake address to detect catch-all
              send(`RCPT TO:<${fakeEmail}>`);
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
              // Any other 4xx/5xx = not deliverable
              send("QUIT");
              stage = 5;
            }
            break;

          case 4:
            // Catch-all check: if fake address also accepted → catch-all
            if (code === 250) {
              isCatchAll = true;
            }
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

    socket.on("timeout", finish);
    socket.on("error", finish);
    socket.on("close", finish);
  });
}

export async function checkEmail(email: string): Promise<EmailCheckResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const syntax = isValidEmailSyntax(normalizedEmail);

  if (!syntax.valid) {
    return {
      email: normalizedEmail,
      is_reachable: "invalid",
      misc: { is_disposable: false, is_role_account: false },
      mx: { accepts_mail: false, records: [] },
      smtp: {
        can_connect_smtp: false,
        has_full_inbox: false,
        is_catch_all: false,
        is_deliverable: false,
        is_disabled: false,
      },
      syntax: { is_valid_syntax: false, domain: syntax.domain, username: syntax.username },
    };
  }

  const isDisposable = DISPOSABLE_DOMAINS.has(syntax.domain);
  const isRoleAccount = ROLE_PREFIXES.has(syntax.username.toLowerCase());
  const isKnownAcceptAll = ACCEPT_ALL_PROVIDERS.has(syntax.domain);

  const mxRecords = await getMxRecords(syntax.domain);
  const acceptsMail = mxRecords.length > 0;

  let smtpResult: SmtpResult = {
    canConnect: false,
    isDeliverable: false,
    hasFullInbox: false,
    isCatchAll: isKnownAcceptAll, // pre-mark known providers as catch-all
    isDisabled: false,
  };

  if (acceptsMail && mxRecords[0]) {
    try {
      const raw = await checkSmtp(mxRecords[0], normalizedEmail, syntax.domain);
      smtpResult = {
        ...raw,
        // If domain is a known accept-all provider, override isCatchAll regardless of SMTP result
        isCatchAll: raw.isCatchAll || isKnownAcceptAll,
      };
    } catch {
      smtpResult.isCatchAll = isKnownAcceptAll;
    }
  }

  // ─── Determine reachability ────────────────────────────────────────────────
  //
  // Rules (in priority order):
  //  1. Invalid syntax or no MX → invalid
  //  2. Disabled mailbox         → invalid
  //  3. Catch-all domain         → risky  (can't confirm the mailbox exists)
  //  4. Disposable address       → risky
  //  5. Full inbox               → risky
  //  6. Role account + deliverable → risky
  //  7. Deliverable + SMTP connected + no flags → safe
  //  8. MX exists but no SMTP result → unknown
  //
  let is_reachable: EmailCheckResult["is_reachable"] = "unknown";

  if (!syntax.valid || !acceptsMail) {
    is_reachable = "invalid";
  } else if (smtpResult.isDisabled) {
    is_reachable = "invalid";
  } else if (smtpResult.isCatchAll) {
    // Catch-all: deliverable flag is meaningless — could be any address
    is_reachable = "risky";
  } else if (isDisposable) {
    is_reachable = "risky";
  } else if (smtpResult.hasFullInbox) {
    is_reachable = "risky";
  } else if (smtpResult.isDeliverable && smtpResult.canConnect) {
    is_reachable = isRoleAccount ? "risky" : "safe";
  } else if (acceptsMail) {
    is_reachable = "unknown";
  }

  return {
    email: normalizedEmail,
    is_reachable,
    misc: { is_disposable: isDisposable, is_role_account: isRoleAccount },
    mx: { accepts_mail: acceptsMail, records: mxRecords },
    smtp: {
      can_connect_smtp: smtpResult.canConnect,
      has_full_inbox: smtpResult.hasFullInbox,
      is_catch_all: smtpResult.isCatchAll,
      is_deliverable: smtpResult.isDeliverable,
      is_disabled: smtpResult.isDisabled,
    },
    syntax: {
      is_valid_syntax: syntax.valid,
      domain: syntax.domain,
      username: syntax.username,
    },
  };
}
