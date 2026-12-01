import { and, asc, eq, isNotNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Conn } from "@/lib/db";
import { accounts } from "@/lib/modules/accounts/schema";
import { categories } from "@/lib/modules/categories/schema";
import { schedules } from "./schema";

export type NewScheduleRow = typeof schedules.$inferInsert;

const toAccount = alias(accounts, "to_account");

// Weekly and yearly payments as an average month (52 weeks or 365 days over 12), so a plan can add them up.
const perMonth = sql<string>`round(${schedules.amount} * (case ${schedules.unit} when 'day' then 365.0 / 12 when 'week' then 52.0 / 12 when 'month' then 1 else 1.0 / 12 end) / ${schedules.every}, 2)::numeric(14,2)`;

// Ended ones (no next date) come last.
export function listSchedules(c: Conn, userId: string, opts: { dueBy?: string } = {}) {
  return c
    .select({
      id: schedules.id,
      kind: schedules.kind,
      accountId: schedules.accountId,
      accountName: accounts.name,
      toAccountId: schedules.toAccountId,
      toAccountName: toAccount.name,
      categoryId: schedules.categoryId,
      categoryName: categories.name,
      categoryIcon: categories.icon,
      categoryColor: categories.color,
      amount: schedules.amount,
      description: schedules.description,
      note: schedules.note,
      every: schedules.every,
      unit: schedules.unit,
      anchorOn: schedules.anchorOn,
      done: schedules.done,
      nextOn: schedules.nextOn,
      endOn: schedules.endOn,
      remaining: schedules.remaining,
      perMonth,
      updatedAt: schedules.updatedAt,
    })
    .from(schedules)
    .innerJoin(accounts, eq(accounts.id, schedules.accountId))
    .leftJoin(toAccount, eq(toAccount.id, schedules.toAccountId))
    .leftJoin(categories, eq(categories.id, schedules.categoryId))
    .where(and(eq(schedules.userId, userId), opts.dueBy ? and(isNotNull(schedules.nextOn), lte(schedules.nextOn, opts.dueBy)) : undefined))
    .orderBy(sql`${schedules.nextOn} is null`, asc(schedules.nextOn), sql`lower(${schedules.description})`);
}

export type ScheduleRow = Awaited<ReturnType<typeof listSchedules>>[number];

export async function findSchedule(c: Conn, userId: string, id: string) {
  const [row] = await c
    .select()
    .from(schedules)
    .where(and(eq(schedules.userId, userId), eq(schedules.id, id)))
    .limit(1);
  return row ?? null;
}

// Held until the transaction ends, so two taps on "add" never write the same payment twice.
export async function lockSchedule(c: Conn, userId: string, id: string) {
  const [row] = await c
    .select()
    .from(schedules)
    .where(and(eq(schedules.userId, userId), eq(schedules.id, id)))
    .limit(1)
    .for("update");
  return row ?? null;
}

export async function insertSchedule(c: Conn, row: NewScheduleRow) {
  const [created] = await c.insert(schedules).values(row).returning();
  return created;
}

export async function patchSchedule(c: Conn, userId: string, id: string, patch: Partial<NewScheduleRow>) {
  const [row] = await c
    .update(schedules)
    .set(patch)
    .where(and(eq(schedules.userId, userId), eq(schedules.id, id)))
    .returning();
  return row ?? null;
}

export async function removeSchedule(c: Conn, userId: string, id: string) {
  const rows = await c
    .delete(schedules)
    .where(and(eq(schedules.userId, userId), eq(schedules.id, id)))
    .returning({ id: schedules.id });
  return rows.length > 0;
}

export async function monthlyTotals(c: Conn, userId: string) {
  const [row] = await c
    .select({
      moneyIn: sql<string>`coalesce(sum(${perMonth}) filter (where ${schedules.kind} = 'in'), 0)::numeric(14,2)`,
      moneyOut: sql<string>`coalesce(sum(${perMonth}) filter (where ${schedules.kind} = 'out'), 0)::numeric(14,2)`,
      transfers: sql<string>`coalesce(sum(${perMonth}) filter (where ${schedules.kind} = 'transfer'), 0)::numeric(14,2)`,
      left: sql<string>`coalesce(sum(case ${schedules.kind} when 'in' then ${perMonth} when 'out' then -${perMonth} else 0 end), 0)::numeric(14,2)`,
    })
    .from(schedules)
    .where(and(eq(schedules.userId, userId), isNotNull(schedules.nextOn)));
  return row;
}

export async function dueTotals(c: Conn, userId: string, dueBy: string) {
  const [row] = await c
    .select({
      moneyIn: sql<string>`coalesce(sum(${schedules.amount}) filter (where ${schedules.kind} = 'in'), 0)::numeric(14,2)`,
      moneyOut: sql<string>`coalesce(sum(${schedules.amount}) filter (where ${schedules.kind} = 'out'), 0)::numeric(14,2)`,
      transfers: sql<string>`coalesce(sum(${schedules.amount}) filter (where ${schedules.kind} = 'transfer'), 0)::numeric(14,2)`,
    })
    .from(schedules)
    .where(and(eq(schedules.userId, userId), isNotNull(schedules.nextOn), lte(schedules.nextOn, dueBy)));
  return row;
}
