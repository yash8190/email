import { pgTable, text, boolean, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const emailResultsTable = pgTable("email_results", {
  id: text("id").primaryKey(),
  job_id: text("job_id").notNull(),
  email: text("email").notNull(),
  is_reachable: text("is_reachable").notNull().default("unknown"),
  is_valid_syntax: boolean("is_valid_syntax").notNull().default(false),
  domain: text("domain").notNull().default(""),
  username: text("username").notNull().default(""),
  accepts_mail: boolean("accepts_mail").notNull().default(false),
  mx_records: text("mx_records").notNull().default(""),
  can_connect_smtp: boolean("can_connect_smtp").notNull().default(false),
  has_full_inbox: boolean("has_full_inbox").notNull().default(false),
  is_catch_all: boolean("is_catch_all").notNull().default(false),
  is_deliverable: boolean("is_deliverable").notNull().default(false),
  is_disabled: boolean("is_disabled").notNull().default(false),
  is_disposable: boolean("is_disposable").notNull().default(false),
  is_role_account: boolean("is_role_account").notNull().default(false),
  created_at: timestamp("created_at").notNull().defaultNow(),
});

export const insertEmailResultSchema = createInsertSchema(emailResultsTable).omit({ created_at: true });
export type InsertEmailResult = z.infer<typeof insertEmailResultSchema>;
export type EmailResult = typeof emailResultsTable.$inferSelect;
