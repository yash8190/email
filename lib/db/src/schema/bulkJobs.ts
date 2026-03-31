import { pgTable, text, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const bulkJobsTable = pgTable("bulk_jobs", {
  id: text("id").primaryKey(),
  name: text("name"),
  status: text("status").notNull().default("pending"),
  total: integer("total").notNull().default(0),
  processed: integer("processed").notNull().default(0),
  emails_json: text("emails_json").notNull().default("[]"),
  created_at: timestamp("created_at").notNull().defaultNow(),
  updated_at: timestamp("updated_at").notNull().defaultNow(),
});

export const insertBulkJobSchema = createInsertSchema(bulkJobsTable).omit({ created_at: true, updated_at: true });
export type InsertBulkJob = z.infer<typeof insertBulkJobSchema>;
export type BulkJob = typeof bulkJobsTable.$inferSelect;
