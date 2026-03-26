import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { bulkJobsTable, emailResultsTable } from "@workspace/db/schema";
import { eq, and, count, sql } from "drizzle-orm";
import { randomUUID } from "crypto";
import { checkEmail, type EmailCheckResult } from "../lib/emailVerifier.js";
import { logger } from "../lib/logger.js";

const router: IRouter = Router();

// ─── Single email check ──────────────────────────────────────────────────────

router.post("/v1/check-email", async (req, res) => {
  const { email } = req.body as { email?: string };
  if (!email || typeof email !== "string") {
    res.status(400).json({ error: "email is required" });
    return;
  }
  try {
    const result = await checkEmail(email);
    res.json(result);
  } catch (err) {
    req.log.error({ err }, "Failed to check email");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── Bulk jobs ───────────────────────────────────────────────────────────────

router.get("/v1/bulk", async (req, res) => {
  try {
    const jobs = await db.select().from(bulkJobsTable).orderBy(bulkJobsTable.created_at);
    res.json(jobs.reverse().map(formatJob));
  } catch (err) {
    req.log.error({ err }, "Failed to list bulk jobs");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/v1/bulk", async (req, res) => {
  const { emails } = req.body as { emails?: string[] };
  if (!emails || !Array.isArray(emails) || emails.length === 0) {
    res.status(400).json({ error: "emails array is required" });
    return;
  }

  const validEmails = [...new Set(emails.map((e) => e.trim()).filter((e) => e.length > 0))];
  if (validEmails.length === 0) {
    res.status(400).json({ error: "No valid emails provided" });
    return;
  }
  if (validEmails.length > 10_000) {
    res.status(400).json({ error: "Maximum 10,000 emails per job" });
    return;
  }

  const jobId = randomUUID();
  try {
    await db.insert(bulkJobsTable).values({
      id: jobId,
      status: "pending",
      total: validEmails.length,
      processed: 0,
      emails_json: JSON.stringify(validEmails),
    });

    const job = (await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, jobId)))[0]!;
    res.json(formatJob(job));

    // Fire-and-forget — runs completely independently of the HTTP response
    processJobInBackground(jobId, validEmails, 0).catch((err) =>
      logger.error({ err, jobId }, "Unhandled error in background job"),
    );
  } catch (err) {
    req.log.error({ err }, "Failed to create bulk job");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/v1/bulk/:jobId", async (req, res) => {
  try {
    const job = (await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!)))[0];
    if (!job) { res.status(404).json({ error: "Job not found" }); return; }
    res.json(formatJob(job));
  } catch (err) {
    req.log.error({ err }, "Failed to get bulk job");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/v1/bulk/:jobId", async (req, res) => {
  try {
    const job = (await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!)))[0];
    if (!job) { res.status(404).json({ error: "Job not found" }); return; }
    await db.delete(emailResultsTable).where(eq(emailResultsTable.job_id, req.params.jobId!));
    await db.delete(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!));
    res.json({ success: true });
  } catch (err) {
    req.log.error({ err }, "Failed to delete bulk job");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── Resume a stuck or failed job ────────────────────────────────────────────

router.post("/v1/bulk/:jobId/resume", async (req, res) => {
  try {
    const job = (await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!)))[0];
    if (!job) { res.status(404).json({ error: "Job not found" }); return; }
    if (job.status === "running") { res.status(400).json({ error: "Job is already running" }); return; }

    const allEmails: string[] = safeParseEmails(job.emails_json);
    if (allEmails.length === 0) {
      res.status(400).json({ error: "No email list stored for this job — cannot resume. Please re-upload." });
      return;
    }

    const remaining = await getRemainingEmails(job.id, allEmails);

    if (remaining.length === 0) {
      await dbUpdate(job.id, { status: "completed", processed: allEmails.length });
      res.json({ message: "All emails already processed — marked as completed." });
      return;
    }

    const doneCount = allEmails.length - remaining.length;
    await dbUpdate(job.id, { status: "running", processed: doneCount, total: allEmails.length });

    res.json({ message: `Resuming: ${remaining.length} emails remaining out of ${allEmails.length}.` });

    processJobInBackground(job.id, remaining, doneCount).catch((err) =>
      logger.error({ err, jobId: job.id }, "Unhandled error in resumed job"),
    );
  } catch (err) {
    req.log.error({ err }, "Failed to resume bulk job");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── Results ─────────────────────────────────────────────────────────────────

router.get("/v1/bulk/:jobId/results", async (req, res) => {
  try {
    const job = (await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!)))[0];
    if (!job) { res.status(404).json({ error: "Job not found" }); return; }

    const statusFilter = req.query.status as string | undefined;
    const page = Math.max(1, parseInt(req.query.page as string ?? "1", 10));
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit as string ?? "100", 10)));
    const offset = (page - 1) * limit;

    const conditions: any[] = [eq(emailResultsTable.job_id, req.params.jobId!)];
    if (statusFilter && ["safe", "invalid", "risky", "unknown"].includes(statusFilter)) {
      conditions.push(eq(emailResultsTable.is_reachable, statusFilter));
    }

    const results = await db
      .select()
      .from(emailResultsTable)
      .where(and(...conditions))
      .limit(limit)
      .offset(offset);

    res.json(results.map(formatResult));
  } catch (err) {
    req.log.error({ err }, "Failed to get bulk job results");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── Startup recovery ────────────────────────────────────────────────────────

/**
 * Called once on server start.  Finds jobs left in "running" or "pending"
 * state (from a crash / restart) and resumes them from where they left off.
 *
 * Recovery is safe to call even if no jobs are stuck.
 */
export async function recoverStuckJobs(): Promise<void> {
  try {
    const stuckJobs = await db
      .select()
      .from(bulkJobsTable)
      .where(sql`${bulkJobsTable.status} IN ('running', 'pending')`);

    if (stuckJobs.length === 0) return;
    logger.info({ count: stuckJobs.length }, "Recovering stuck jobs on startup…");

    for (const job of stuckJobs) {
      const allEmails = safeParseEmails(job.emails_json);

      if (allEmails.length === 0) {
        // Pre-dates the emails_json column — cannot resume
        logger.warn({ jobId: job.id }, "No stored email list — marking job as failed");
        await dbUpdate(job.id, { status: "failed" });
        continue;
      }

      const remaining = await getRemainingEmails(job.id, allEmails);

      if (remaining.length === 0) {
        logger.info({ jobId: job.id }, "All emails already done — marking completed");
        await dbUpdate(job.id, { status: "completed", processed: allEmails.length });
        continue;
      }

      const doneCount = allEmails.length - remaining.length;
      logger.info({ jobId: job.id, remaining: remaining.length, done: doneCount }, "Resuming stuck job");
      await dbUpdate(job.id, { status: "running", processed: doneCount, total: allEmails.length });

      processJobInBackground(job.id, remaining, doneCount).catch((err) =>
        logger.error({ err, jobId: job.id }, "Unhandled error recovering job"),
      );
    }
  } catch (err) {
    logger.error({ err }, "recoverStuckJobs failed");
  }
}

// ─── Core background processor ───────────────────────────────────────────────

/**
 * Processes `emails` in parallel batches of CONCURRENCY.
 * Every email is guaranteed to produce a result row in the database —
 * even if its SMTP check throws, we record it as "unknown".
 * Progress is updated in the DB after every batch.
 *
 * @param jobId          - UUID of the job
 * @param emails         - Remaining emails to process (may be a subset after recovery)
 * @param alreadyDone    - Number of emails already processed (from a prior run)
 */
async function processJobInBackground(
  jobId: string,
  emails: string[],
  alreadyDone: number,
): Promise<void> {
  // How many parallel SMTP connections to open at once.
  // 10 is a good balance: fast enough, but respectful to mail servers.
  const CONCURRENCY = 10;

  // How many emails to process before syncing the counter to the DB.
  // Keeping it equal to CONCURRENCY means one DB write per batch.
  const CHECKPOINT_EVERY = CONCURRENCY;

  logger.info({ jobId, total: emails.length + alreadyDone, remaining: emails.length }, "Job started");

  try {
    await dbUpdate(jobId, { status: "running" });

    let localDone = alreadyDone;

    // Slice emails into fixed-size chunks
    for (let i = 0; i < emails.length; i += CONCURRENCY) {
      const chunk = emails.slice(i, i + CONCURRENCY);

      // Verify all emails in the chunk concurrently
      await Promise.all(
        chunk.map(async (email) => {
          let result: EmailCheckResult;
          try {
            result = await checkEmail(email);
          } catch (err) {
            // checkEmail should never throw, but just in case:
            logger.warn({ err, email }, "checkEmail threw unexpectedly — recording as unknown");
            result = makeFallbackResult(email);
          }

          // Always write the result row, with retries on transient DB errors
          await saveResultWithRetry(jobId, result);
        }),
      );

      localDone += chunk.length;

      // Checkpoint: persist progress to DB after every batch
      if ((i / CONCURRENCY) % (CHECKPOINT_EVERY / CONCURRENCY) === 0 || i + CONCURRENCY >= emails.length) {
        await dbUpdate(jobId, { processed: localDone });
      }
    }

    // Final count from DB to be 100% accurate (in case any row was skipped somehow)
    const dbCount = await countResults(jobId);
    await dbUpdate(jobId, { status: "completed", processed: dbCount });
    logger.info({ jobId, processed: dbCount }, "Job completed");
  } catch (err) {
    logger.error({ err, jobId }, "processJobInBackground crashed");
    try {
      const dbCount = await countResults(jobId);
      await dbUpdate(jobId, { status: "failed", processed: dbCount });
    } catch { /* best-effort */ }
  }
}

// ─── Utilities ────────────────────────────────────────────────────────────────

/** Write a result row for a single email, retrying up to 3 times on DB errors. */
async function saveResultWithRetry(jobId: string, result: EmailCheckResult, attempts = 3): Promise<void> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await db.insert(emailResultsTable).values({
        id: randomUUID(),
        job_id: jobId,
        email: result.email,
        is_reachable: result.is_reachable,
        is_valid_syntax: result.syntax.is_valid_syntax,
        domain: result.syntax.domain,
        username: result.syntax.username,
        accepts_mail: result.mx.accepts_mail,
        mx_records: result.mx.records.join(","),
        can_connect_smtp: result.smtp.can_connect_smtp,
        has_full_inbox: result.smtp.has_full_inbox,
        is_catch_all: result.smtp.is_catch_all,
        is_deliverable: result.smtp.is_deliverable,
        is_disabled: result.smtp.is_disabled,
        is_disposable: result.misc.is_disposable,
        is_role_account: result.misc.is_role_account,
      });
      return; // success
    } catch (err) {
      if (attempt === attempts) {
        logger.error({ err, email: result.email, jobId }, "Failed to save result after retries");
      } else {
        // Brief back-off before retry
        await sleep(200 * attempt);
      }
    }
  }
}

/** Update fields on a job row. */
async function dbUpdate(
  jobId: string,
  fields: { status?: string; processed?: number; total?: number },
): Promise<void> {
  await db
    .update(bulkJobsTable)
    .set({ ...fields, updated_at: new Date() })
    .where(eq(bulkJobsTable.id, jobId));
}

/** Return emails from the list that do NOT yet have a result row in the DB. */
async function getRemainingEmails(jobId: string, allEmails: string[]): Promise<string[]> {
  const done = await db
    .select({ email: emailResultsTable.email })
    .from(emailResultsTable)
    .where(eq(emailResultsTable.job_id, jobId));
  const doneSet = new Set(done.map((r) => r.email));
  return allEmails.filter((e) => !doneSet.has(e));
}

/** Count result rows for a job. */
async function countResults(jobId: string): Promise<number> {
  const row = await db
    .select({ cnt: count() })
    .from(emailResultsTable)
    .where(eq(emailResultsTable.job_id, jobId));
  return row[0]?.cnt ?? 0;
}

/** Parse emails_json safely, returning [] on any error. */
function safeParseEmails(json: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(json ?? "[]");
    if (Array.isArray(parsed)) return parsed as string[];
    return [];
  } catch {
    return [];
  }
}

/** Build a minimal "unknown" result for an email that couldn't be checked. */
function makeFallbackResult(email: string): EmailCheckResult {
  const parts = email.split("@");
  return {
    email,
    is_reachable: "unknown",
    misc: { is_disposable: false, is_role_account: false },
    mx: { accepts_mail: false, records: [] },
    smtp: { can_connect_smtp: false, has_full_inbox: false, is_catch_all: false, is_deliverable: false, is_disabled: false },
    syntax: { is_valid_syntax: true, domain: parts[1] ?? "", username: parts[0] ?? "" },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─── Response formatters ─────────────────────────────────────────────────────

function formatJob(j: any) {
  return {
    id: j.id,
    status: j.status,
    total: j.total,
    processed: j.processed,
    created_at: j.created_at instanceof Date ? j.created_at.toISOString() : j.created_at,
    updated_at: j.updated_at instanceof Date ? j.updated_at.toISOString() : j.updated_at,
  };
}

function formatResult(r: any) {
  return {
    email: r.email,
    is_reachable: r.is_reachable,
    misc: { is_disposable: r.is_disposable, is_role_account: r.is_role_account },
    mx: { accepts_mail: r.accepts_mail, records: r.mx_records ? r.mx_records.split(",").filter(Boolean) : [] },
    smtp: {
      can_connect_smtp: r.can_connect_smtp,
      has_full_inbox: r.has_full_inbox,
      is_catch_all: r.is_catch_all,
      is_deliverable: r.is_deliverable,
      is_disabled: r.is_disabled,
    },
    syntax: { is_valid_syntax: r.is_valid_syntax, domain: r.domain, username: r.username },
  };
}

export default router;
