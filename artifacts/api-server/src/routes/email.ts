import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { bulkJobsTable, emailResultsTable } from "@workspace/db/schema";
import { eq, and, inArray, sql } from "drizzle-orm";
import { randomUUID } from "crypto";
import { checkEmail } from "../lib/emailVerifier.js";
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

  const validEmails = emails.map((e) => e.trim()).filter((e) => e.length > 0);
  if (validEmails.length === 0) {
    res.status(400).json({ error: "No valid emails provided" });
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

    processJobInBackground(jobId, validEmails, logger);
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

// Resume a stuck/failed job — re-processes only unfinished emails
router.post("/v1/bulk/:jobId/resume", async (req, res) => {
  try {
    const job = (await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!)))[0];
    if (!job) { res.status(404).json({ error: "Job not found" }); return; }
    if (job.status === "running") { res.status(400).json({ error: "Job is already running" }); return; }

    const allEmails: string[] = JSON.parse(job.emails_json || "[]");
    if (allEmails.length === 0) {
      res.status(400).json({ error: "No email list stored for this job — cannot resume. Please re-upload." });
      return;
    }

    // Find which emails are already done
    const done = await db
      .select({ email: emailResultsTable.email })
      .from(emailResultsTable)
      .where(eq(emailResultsTable.job_id, job.id));
    const doneSet = new Set(done.map((r) => r.email));
    const remaining = allEmails.filter((e) => !doneSet.has(e));

    if (remaining.length === 0) {
      await db.update(bulkJobsTable)
        .set({ status: "completed", processed: allEmails.length, updated_at: new Date() })
        .where(eq(bulkJobsTable.id, job.id));
      res.json({ message: "All emails already processed — marked as completed." });
      return;
    }

    // Reset processed count to actual DB count
    await db.update(bulkJobsTable)
      .set({ status: "running", processed: doneSet.size, total: allEmails.length, updated_at: new Date() })
      .where(eq(bulkJobsTable.id, job.id));

    res.json({ message: `Resuming: ${remaining.length} emails remaining.` });

    processJobInBackground(job.id, remaining, logger, doneSet.size);
  } catch (err) {
    req.log.error({ err }, "Failed to resume bulk job");
    res.status(500).json({ error: "Internal server error" });
  }
});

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
 * Called once on server start. Finds any jobs that were left in "running" or
 * "pending" state (e.g. from a previous crash/restart) and resumes them.
 */
export async function recoverStuckJobs() {
  try {
    const stuckJobs = await db
      .select()
      .from(bulkJobsTable)
      .where(sql`${bulkJobsTable.status} IN ('running', 'pending')`);

    if (stuckJobs.length === 0) return;

    logger.info({ count: stuckJobs.length }, "Found stuck jobs, recovering...");

    for (const job of stuckJobs) {
      const allEmails: string[] = JSON.parse(job.emails_json || "[]");

      if (allEmails.length === 0) {
        // Old job with no stored email list — cannot resume, mark failed
        logger.warn({ jobId: job.id }, "Cannot resume job: no email list stored. Marking as failed.");
        await db.update(bulkJobsTable)
          .set({ status: "failed", updated_at: new Date() })
          .where(eq(bulkJobsTable.id, job.id));
        continue;
      }

      // Find already-completed emails
      const done = await db
        .select({ email: emailResultsTable.email })
        .from(emailResultsTable)
        .where(eq(emailResultsTable.job_id, job.id));
      const doneSet = new Set(done.map((r) => r.email));
      const remaining = allEmails.filter((e) => !doneSet.has(e));

      if (remaining.length === 0) {
        logger.info({ jobId: job.id }, "Job already fully processed, marking completed.");
        await db.update(bulkJobsTable)
          .set({ status: "completed", processed: allEmails.length, updated_at: new Date() })
          .where(eq(bulkJobsTable.id, job.id));
        continue;
      }

      logger.info({ jobId: job.id, remaining: remaining.length }, "Resuming stuck job");
      await db.update(bulkJobsTable)
        .set({ status: "running", processed: doneSet.size, total: allEmails.length, updated_at: new Date() })
        .where(eq(bulkJobsTable.id, job.id));

      processJobInBackground(job.id, remaining, logger, doneSet.size);
    }
  } catch (err) {
    logger.error({ err }, "Failed to recover stuck jobs");
  }
}

// ─── Background processor ────────────────────────────────────────────────────

async function processJobInBackground(
  jobId: string,
  emails: string[],
  log: any,
  alreadyProcessed = 0,
) {
  const CONCURRENCY = 10;
  let processed = alreadyProcessed;

  try {
    await db.update(bulkJobsTable)
      .set({ status: "running", updated_at: new Date() })
      .where(eq(bulkJobsTable.id, jobId));

    const chunks: string[][] = [];
    for (let i = 0; i < emails.length; i += CONCURRENCY) {
      chunks.push(emails.slice(i, i + CONCURRENCY));
    }

    for (const chunk of chunks) {
      // Process chunk concurrently
      const chunkResults = await Promise.allSettled(
        chunk.map(async (email) => {
          const result = await checkEmail(email);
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
          return email;
        })
      );

      // Count how many actually succeeded this chunk
      const succeeded = chunkResults.filter((r) => r.status === "fulfilled").length;
      processed += chunk.length; // count all attempted (even failures get recorded as unknown)

      // One atomic DB write per chunk — eliminates the race condition
      await db.update(bulkJobsTable)
        .set({ processed, updated_at: new Date() })
        .where(eq(bulkJobsTable.id, jobId));

      // Log any failures
      chunkResults.forEach((r, i) => {
        if (r.status === "rejected") {
          log.error({ err: r.reason, email: chunk[i] }, "Email check failed in chunk");
        }
      });
    }

    await db.update(bulkJobsTable)
      .set({ status: "completed", updated_at: new Date() })
      .where(eq(bulkJobsTable.id, jobId));

    log.info({ jobId, processed }, "Bulk job completed");
  } catch (err) {
    log.error({ err, jobId }, "Bulk job processing crashed");
    await db.update(bulkJobsTable)
      .set({ status: "failed", updated_at: new Date() })
      .where(eq(bulkJobsTable.id, jobId));
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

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
