import "server-only";
import { z } from "zod";
import { shiftDays } from "@/lib/core/dates";
import { AppError, notFound, validationError } from "@/lib/core/errors";
import { amountInput, withSign } from "@/lib/core/money";
import { type Tx, getDb, inUnit, unitOfWork } from "@/lib/db";
import { assertAccount } from "@/lib/modules/accounts/service";
import { assertCategory } from "@/lib/modules/categories/service";
import { listForMatching } from "@/lib/modules/transactions/repository";
import { createTransaction, createTransfer } from "@/lib/modules/transactions/service";
import { type Timing, nextDate } from "./repeat";
import { type ScheduleRow, dueTotals, findSchedule, insertSchedule, listSchedules, lockSchedule, monthlyTotals, patchSchedule, removeSchedule } from "./repository";
import { type Schedule, repeatUnits, scheduleKinds } from "./schema";

const blank = (v: unknown) => v === "" || v == null;
const optionalId = z.preprocess((v) => (blank(v) ? null : v), z.uuid().nullable());
const optionalNote = z.preprocess((v) => (v == null || (typeof v === "string" && v.trim() === "") ? null : v), z.string().trim().max(500).nullable());
const optionalDate = z.preprocess((v) => (blank(v) ? null : v), z.iso.date("Pick a date.").nullable());
const optionalCount = z.preprocess((v) => (blank(v) ? null : v), z.coerce.number().int("Use a whole number.").min(1, "At least one.").max(1000).nullable());

export const scheduleInput = z
  .object({
    kind: z.enum(scheduleKinds),
    accountId: z.uuid("Pick an account."),
    toAccountId: optionalId,
    categoryId: optionalId,
    amount: amountInput,
    description: z.string().trim().min(1, "Say what it is.").max(140),
    note: optionalNote,
    every: z.coerce.number().int("Use a whole number.").min(1, "At least 1.").max(366, "At most 366."),
    unit: z.enum(repeatUnits),
    // The next payment. A new schedule counts its repeats from here.
    nextOn: z.iso.date("Pick the next date."),
    endOn: optionalDate,
    remaining: optionalCount,
  })
  .superRefine((v, ctx) => {
    if (v.kind === "transfer" && !v.toAccountId) ctx.addIssue({ code: "custom", path: ["toAccountId"], message: "Pick the account it goes to." });
    if (v.kind === "transfer" && v.toAccountId === v.accountId) ctx.addIssue({ code: "custom", path: ["toAccountId"], message: "Pick two different accounts." });
    if (v.endOn && v.endOn < v.nextOn) ctx.addIssue({ code: "custom", path: ["endOn"], message: "The end comes before the next payment." });
  })
  .transform((v) => (v.kind === "transfer" ? { ...v, categoryId: null } : { ...v, toAccountId: null }));

export type ScheduleInput = z.infer<typeof scheduleInput>;

// Checked here rather than with parseInput, which pulls in Next and cannot load in tests.
function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const res = schema.safeParse(input);
  if (!res.success) throw validationError(res.error.issues);
  return res.data;
}

const timingOf = (s: Pick<Schedule, "anchorOn" | "every" | "unit" | "endOn" | "remaining">): Timing => ({
  anchorOn: s.anchorOn,
  every: s.every,
  unit: s.unit,
  endOn: s.endOn,
  remaining: s.remaining,
});

async function check(userId: string, input: ScheduleInput, tx: Tx) {
  await assertAccount(userId, input.accountId, tx);
  if (input.toAccountId) await assertAccount(userId, input.toAccountId, tx);
  const category = await assertCategory(userId, input.categoryId, tx);
  if (category && category.kind !== (input.kind === "out" ? "expense" : "income")) {
    throw validationError([{ path: ["categoryId"], message: input.kind === "out" ? "Pick a spending category." : "Pick an income category." }]);
  }
}

function fields(input: ScheduleInput) {
  const { nextOn, ...rest } = input;
  void nextOn;
  return rest;
}

export function getSchedules(userId: string) {
  return listSchedules(getDb(), userId);
}

// A typical month of the schedules still running: totals worked out in SQL, and money in, money out and transfers
// kept apart, so nothing ever adds a salary to a bill.
export async function getMonthlyPlan(userId: string) {
  const [rows, totals] = await Promise.all([listSchedules(getDb(), userId), monthlyTotals(getDb(), userId)]);
  const live = rows.filter((r) => r.nextOn).sort((a, b) => Number(b.perMonth) - Number(a.perMonth));
  return { totals, moneyIn: live.filter((r) => r.kind === "in"), moneyOut: live.filter((r) => r.kind === "out"), transfers: live.filter((r) => r.kind === "transfer") };
}

export async function createSchedule(userId: string, input: ScheduleInput, outer?: Tx) {
  return inUnit(outer, async (tx) => {
    await check(userId, input, tx);
    const timing = { anchorOn: input.nextOn, every: input.every, unit: input.unit, endOn: input.endOn, remaining: input.remaining };
    return insertSchedule(tx, { userId, ...fields(input), anchorOn: input.nextOn, done: 0, nextOn: nextDate(timing, 0) });
  });
}

// A new date or repeat restarts the count; anything else keeps it, so a schedule on the 31st stays on the 31st.
export async function updateSchedule(userId: string, id: string, input: ScheduleInput) {
  return unitOfWork(async (tx) => {
    const row = await lockSchedule(tx, userId, id);
    if (!row) throw notFound("schedule");
    await check(userId, input, tx);
    const restart = input.nextOn !== row.nextOn || input.every !== row.every || input.unit !== row.unit;
    const anchorOn = restart ? input.nextOn : row.anchorOn;
    const done = restart ? 0 : row.done;
    const timing = { anchorOn, every: input.every, unit: input.unit, endOn: input.endOn, remaining: input.remaining };
    return patchSchedule(tx, userId, id, { ...fields(input), anchorOn, done, nextOn: nextDate(timing, done) });
  });
}

export async function deleteSchedule(userId: string, id: string) {
  await unitOfWork(async (tx) => {
    if (!(await removeSchedule(tx, userId, id))) throw notFound("schedule");
  });
}

async function advance(tx: Tx, userId: string, row: Schedule) {
  const done = row.done + 1;
  const remaining = row.remaining === null ? null : Math.max(0, row.remaining - 1);
  return patchSchedule(tx, userId, row.id, { done, remaining, nextOn: nextDate({ ...timingOf(row), remaining }, done) });
}

// Both taps carry the date they saw. If the schedule moved on since (another tab, a double tap), nothing is written.
async function lockDue(tx: Tx, userId: string, id: string, on: string) {
  const row = await lockSchedule(tx, userId, id);
  if (!row) throw notFound("schedule");
  if (row.nextOn !== on) throw new AppError(409, "schedule_moved", "That payment was already added or skipped.");
  return row;
}

const payInput = z.object({ amount: amountInput.optional(), date: z.iso.date("Pick a date.").optional() });

export async function paySchedule(userId: string, id: string, on: string, change: { amount?: string; date?: string } = {}) {
  const { amount, date } = parse(payInput, change);
  await unitOfWork(async (tx) => {
    const row = await lockDue(tx, userId, id, on);
    const base = { amount: amount ?? row.amount, occurredOn: date ?? on, description: row.description, note: null };
    if (row.kind === "transfer") {
      await createTransfer(userId, { ...base, fromAccountId: row.accountId, toAccountId: row.toAccountId! }, tx);
    } else {
      await createTransaction(userId, { ...base, accountId: row.accountId, categoryId: row.categoryId, direction: row.kind }, tx);
    }
    await advance(tx, userId, row);
  });
}

export async function skipSchedule(userId: string, id: string, on: string) {
  await unitOfWork(async (tx) => {
    const row = await lockDue(tx, userId, id, on);
    await advance(tx, userId, row);
  });
}

export type DueSchedule = ScheduleRow & { nextOn: string; maybeSaved: { description: string; date: string } | null };

// About how many days apart its payments are, so the duplicate check never reaches the one before.
const spacing = (r: Pick<ScheduleRow, "every" | "unit">) => r.every * { day: 1, week: 7, month: 28, year: 365 }[r.unit];

// Overdue ones included. Each says whether matching money is already in the account near its date (say from a
// forwarded bank email), so the person can skip it.
export async function getDueSchedules(userId: string, today: string, days = 7): Promise<DueSchedule[]> {
  const rows = (await listSchedules(getDb(), userId, { dueBy: shiftDays(today, days) })) as (ScheduleRow & { nextOn: string })[];
  if (!rows.length) return [];
  const dates = rows.map((r) => r.nextOn).sort();
  const saved = await listForMatching(getDb(), userId, [...new Set(rows.map((r) => r.accountId))], { from: shiftDays(dates[0], -3), to: shiftDays(dates.at(-1)!, 3) });
  return rows.map((r) => {
    const window = Math.min(3, Math.floor(spacing(r) / 2));
    const signed = withSign(r.amount, r.kind === "in" ? "in" : "out");
    const hit = saved.find(
      (s) => s.accountId === r.accountId && Number(s.amount) === Number(signed) && Math.abs(Date.parse(s.occurredOn) - Date.parse(r.nextOn)) <= window * 86_400_000,
    );
    return { ...r, maybeSaved: hit ? { description: hit.description, date: hit.occurredOn } : null };
  });
}

export async function assertSchedule(userId: string, id: string) {
  const row = await findSchedule(getDb(), userId, id);
  if (!row) throw notFound("schedule");
  return row;
}

export function getDueTotals(userId: string, today: string, days = 7) {
  return dueTotals(getDb(), userId, shiftDays(today, days));
}
