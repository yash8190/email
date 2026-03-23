import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { bulkJobsTable, emailResultsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { checkEmail } from "../lib/emailVerifier.js";

const router: IRouter = Router();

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

router.get("/v1/bulk", async (req, res) => {
  try {
    const jobs = await db.select().from(bulkJobsTable).orderBy(bulkJobsTable.created_at);
    const formatted = jobs.map((j) => ({
      id: j.id,
      status: j.status,
      total: j.total,
      processed: j.processed,
      created_at: j.created_at.toISOString(),
      updated_at: j.updated_at.toISOString(),
    }));
    res.json(formatted.reverse());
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
    });

    const job = await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, jobId)).then((r) => r[0]);

    res.json({
      id: job!.id,
      status: job!.status,
      total: job!.total,
      processed: job!.processed,
      created_at: job!.created_at.toISOString(),
      updated_at: job!.updated_at.toISOString(),
    });

    processJobInBackground(jobId, validEmails, req.log);
  } catch (err) {
    req.log.error({ err }, "Failed to create bulk job");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/v1/bulk/:jobId", async (req, res) => {
  try {
    const job = await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!)).then((r) => r[0]);
    if (!job) {
      res.status(404).json({ error: "Job not found" });
      return;
    }
    res.json({
      id: job.id,
      status: job.status,
      total: job.total,
      processed: job.processed,
      created_at: job.created_at.toISOString(),
      updated_at: job.updated_at.toISOString(),
    });
  } catch (err) {
    req.log.error({ err }, "Failed to get bulk job");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/v1/bulk/:jobId", async (req, res) => {
  try {
    const job = await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!)).then((r) => r[0]);
    if (!job) {
      res.status(404).json({ error: "Job not found" });
      return;
    }
    await db.delete(emailResultsTable).where(eq(emailResultsTable.job_id, req.params.jobId!));
    await db.delete(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!));
    res.json({ success: true });
  } catch (err) {
    req.log.error({ err }, "Failed to delete bulk job");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/v1/bulk/:jobId/results", async (req, res) => {
  try {
    const job = await db.select().from(bulkJobsTable).where(eq(bulkJobsTable.id, req.params.jobId!)).then((r) => r[0]);
    if (!job) {
      res.status(404).json({ error: "Job not found" });
      return;
    }

    const statusFilter = req.query.status as string | undefined;
    const page = Math.max(1, parseInt(req.query.page as string ?? "1", 10));
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit as string ?? "100", 10)));
    const offset = (page - 1) * limit;

    const conditions = [eq(emailResultsTable.job_id, req.params.jobId!)];
    if (statusFilter && ["safe", "invalid", "risky", "unknown"].includes(statusFilter)) {
      conditions.push(eq(emailResultsTable.is_reachable, statusFilter));
    }

    const { and } = await import("drizzle-orm");
    const results = await db
      .select()
      .from(emailResultsTable)
      .where(and(...conditions))
      .limit(limit)
      .offset(offset);

    const formatted = results.map((r) => ({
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
      syntax: {
        is_valid_syntax: r.is_valid_syntax,
        domain: r.domain,
        username: r.username,
      },
    }));
    res.json(formatted);
  } catch (err) {
    req.log.error({ err }, "Failed to get bulk job results");
    res.status(500).json({ error: "Internal server error" });
  }
});

async function processJobInBackground(jobId: string, emails: string[], log: any) {
  try {
    await db.update(bulkJobsTable).set({ status: "running", updated_at: new Date() }).where(eq(bulkJobsTable.id, jobId));

    const CONCURRENCY = 10;
    let processed = 0;

    const chunks: string[][] = [];
    for (let i = 0; i < emails.length; i += CONCURRENCY) {
      chunks.push(emails.slice(i, i + CONCURRENCY));
    }

    for (const chunk of chunks) {
      await Promise.all(
        chunk.map(async (email) => {
          try {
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
          } catch (err) {
            log.error({ err, email }, "Failed to check email in bulk job");
          }
          processed++;
          await db
            .update(bulkJobsTable)
            .set({ processed, updated_at: new Date() })
            .where(eq(bulkJobsTable.id, jobId));
        })
      );
    }

    await db.update(bulkJobsTable).set({ status: "completed", updated_at: new Date() }).where(eq(bulkJobsTable.id, jobId));
  } catch (err) {
    log.error({ err }, "Bulk job processing failed");
    await db.update(bulkJobsTable).set({ status: "failed", updated_at: new Date() }).where(eq(bulkJobsTable.id, jobId));
  }
}

export default router;
