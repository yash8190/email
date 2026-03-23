import dns from "dns/promises";
import net from "net";

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "tempmail.com", "throwaway.email",
  "yopmail.com", "sharklasers.com", "guerrillamailblock.com", "grr.la",
  "guerrillamail.info", "guerrillamail.biz", "guerrillamail.de",
  "guerrillamail.net", "guerrillamail.org", "spam4.me", "trashmail.com",
  "trashmail.me", "trashmail.at", "trashmail.io", "dispostable.com",
  "mailnull.com", "maildrop.cc", "spamgourmet.com", "spamgourmet.net",
  "spamgourmet.org", "spam.la", "getairmail.com", "fakeinbox.com",
  "10minutemail.com", "10minutemail.net", "10minutemail.org", "10minutemail.de",
  "minutemail.com", "mailnesia.com", "mailnull.com", "spam.su",
  "binkmail.com", "spamherr.com", "trashcanmail.com", "throwam.com",
]);

const ROLE_PREFIXES = new Set([
  "admin", "info", "support", "help", "contact", "noreply", "no-reply",
  "webmaster", "postmaster", "hostmaster", "abuse", "sales", "marketing",
  "billing", "office", "hr", "jobs", "careers", "team", "staff",
  "hello", "mail", "email", "newsletter", "notifications", "alerts",
  "security", "privacy", "legal", "press", "media",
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

async function checkSmtp(
  mxHost: string,
  email: string,
  fromEmail = "check@reacher.email"
): Promise<{ canConnect: boolean; isDeliverable: boolean; hasFullInbox: boolean; isCatchAll: boolean; isDisabled: boolean }> {
  return new Promise((resolve) => {
    const timeout = 8000;
    let resolved = false;
    let canConnect = false;
    let isDeliverable = false;
    let hasFullInbox = false;
    let isCatchAll = false;
    let isDisabled = false;

    const done = (result: typeof isDeliverable extends boolean ? object : never) => {
      if (!resolved) {
        resolved = true;
        socket.destroy();
        resolve({ canConnect, isDeliverable, hasFullInbox, isCatchAll, isDisabled });
      }
    };

    const socket = net.createConnection(25, mxHost);
    socket.setTimeout(timeout);

    let step = 0;
    let buffer = "";

    socket.on("connect", () => {
      canConnect = true;
    });

    socket.on("data", (data) => {
      buffer += data.toString();
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const code = parseInt(line.substring(0, 3), 10);

        if (step === 0 && code === 220) {
          socket.write(`EHLO reacher.email\r\n`);
          step = 1;
        } else if (step === 1 && (code === 250 || code === 220)) {
          if (line.startsWith("250 ") || line.startsWith("220 ")) {
            socket.write(`MAIL FROM:<${fromEmail}>\r\n`);
            step = 2;
          }
        } else if (step === 2 && code === 250) {
          socket.write(`RCPT TO:<${email}>\r\n`);
          step = 3;
        } else if (step === 3) {
          if (code === 250) {
            isDeliverable = true;
            socket.write(`QUIT\r\n`);
            done({});
          } else if (code === 452 || code === 421) {
            hasFullInbox = true;
            socket.write(`QUIT\r\n`);
            done({});
          } else if (code === 550 || code === 551 || code === 553 || code === 554) {
            isDisabled = true;
            socket.write(`QUIT\r\n`);
            done({});
          } else {
            socket.write(`QUIT\r\n`);
            done({});
          }
        } else if (code === 221) {
          done({});
        }
      }
    });

    socket.on("timeout", () => {
      done({});
    });

    socket.on("error", () => {
      done({});
    });

    socket.on("close", () => {
      done({});
    });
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

  const mxRecords = await getMxRecords(syntax.domain);
  const acceptsMail = mxRecords.length > 0;

  let smtpResult = {
    can_connect_smtp: false,
    has_full_inbox: false,
    is_catch_all: false,
    is_deliverable: false,
    is_disabled: false,
  };

  if (acceptsMail && mxRecords[0]) {
    try {
      const result = await checkSmtp(mxRecords[0], normalizedEmail);
      smtpResult = {
        can_connect_smtp: result.canConnect,
        has_full_inbox: result.hasFullInbox,
        is_catch_all: result.isCatchAll,
        is_deliverable: result.isDeliverable,
        is_disabled: result.isDisabled,
      };
    } catch {
      // SMTP check failed, leave defaults
    }
  }

  let is_reachable: EmailCheckResult["is_reachable"] = "unknown";
  if (!syntax.valid || !acceptsMail) {
    is_reachable = "invalid";
  } else if (smtpResult.is_deliverable && !isDisposable && !smtpResult.has_full_inbox) {
    is_reachable = isRoleAccount ? "risky" : "safe";
  } else if (smtpResult.is_disabled || smtpResult.has_full_inbox) {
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
    smtp: smtpResult,
    syntax: {
      is_valid_syntax: syntax.valid,
      domain: syntax.domain,
      username: syntax.username,
    },
  };
}
