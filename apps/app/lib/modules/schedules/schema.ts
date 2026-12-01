import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { id, money, timestamps } from "../../db/columns";
import { accounts } from "../accounts/schema";
import { categories } from "../categories/schema";
import { profiles } from "../profiles/schema";

// Money out, money in, or a transfer between two of the person's own accounts.
export const scheduleKinds = ["out", "in", "transfer"] as const;
export type ScheduleKind = (typeof scheduleKinds)[number];

export const repeatUnits = ["day", "week", "month", "year"] as const;
export type RepeatUnit = (typeof repeatUnits)[number];

// A payment that comes back on a schedule, like rent, a salary or a monthly card payment. Nothing is written by itself:
// when one is due the person taps to add it (or skip it), and the schedule moves on to its next date.
//
// Dates are counted from `anchorOn`: the payment after `done` of them is anchorOn + done × every × unit. Counting from
// a fixed day keeps "monthly on the 31st" on the 31st, falling back to the month's last day only where it has to.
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
    // A transfer's other account.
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
