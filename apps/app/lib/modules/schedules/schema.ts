import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { id, money, timestamps } from "../../db/columns";
import { accounts } from "../accounts/schema";
import { categories } from "../categories/schema";
import { profiles } from "../profiles/schema";

export const scheduleKinds = ["out", "in", "transfer"] as const;
export type ScheduleKind = (typeof scheduleKinds)[number];

export const repeatUnits = ["day", "week", "month", "year"] as const;
export type RepeatUnit = (typeof repeatUnits)[number];

// Nothing is written by itself: when a payment is due the person taps to add or skip it.
// Payment n is anchorOn + n × every × unit; counting from a fixed day keeps "monthly on the 31st" on the 31st.
export const schedules = pgTable(
  "schedules",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: scheduleKinds }).notNull(),
    // The account the money leaves (out, transfer) or arrives in (in).
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    toAccountId: uuid("to_account_id").references(() => accounts.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    // Positive; the kind says which way it goes.
    amount: money("amount").notNull(),
    description: text("description").notNull(),
    note: text("note"),
    every: integer("every").notNull().default(1),
    unit: text("unit", { enum: repeatUnits }).notNull(),
    anchorOn: date("anchor_on").notNull(),
    // Payments added or skipped since anchorOn.
    done: integer("done").notNull().default(0),
    // The next payment, or null once the schedule has ended.
    nextOn: date("next_on"),
    // Ends after this day, or after this many more payments. Null for either means no limit.
    endOn: date("end_on"),
    remaining: integer("remaining"),
    ...timestamps(),
  },
  (t) => [
    index("ix_schedules_user_next").on(t.userId, t.nextOn),
    index("ix_schedules_account").on(t.accountId),
    index("ix_schedules_to_account").on(t.toAccountId),
    index("ix_schedules_category").on(t.categoryId),
    check("ck_schedules_amount", sql`${t.amount} > 0`),
    check("ck_schedules_every", sql`${t.every} between 1 and 366`),
    check("ck_schedules_remaining", sql`${t.remaining} is null or ${t.remaining} >= 0`),
    check(
      "ck_schedules_shape",
      sql`(${t.kind} = 'transfer') = (${t.toAccountId} is not null) and ${t.toAccountId} is distinct from ${t.accountId} and (${t.kind} <> 'transfer' or ${t.categoryId} is null)`,
    ),
  ],
);

export type Schedule = typeof schedules.$inferSelect;
