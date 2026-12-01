import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createAccount } from "@/lib/modules/accounts/service";
import { getCategories } from "@/lib/modules/categories/service";
import { deleteAllData, getProfile } from "@/lib/modules/profiles/service";
import { createTransaction, getTransactions } from "@/lib/modules/transactions/service";
import { dueLabel, nextDate, occurrence, repeatLabel } from "./repeat";
import { createSchedule, deleteSchedule, getDueSchedules, getMonthlyPlan, getSchedules, paySchedule, scheduleInput, skipSchedule, updateSchedule } from "./service";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.APP_DATABASE_URL);

test("monthly on the 31st falls back to the month's end, then comes back to the 31st", () => {
  const dates = [0, 1, 2, 3].map((n) => occurrence("2026-01-31", 1, "month", n));
  assert.deepEqual(dates, ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  assert.equal(occurrence("2028-02-29", 1, "year", 1), "2029-02-28");
  assert.equal(occurrence("2026-12-15", 2, "month", 1), "2027-02-15");
  assert.equal(occurrence("2026-12-29", 2, "week", 1), "2027-01-12");
  assert.equal(occurrence("2026-12-31", 3, "day", 1), "2027-01-03");
});

test("a schedule ends after its last date or its last payment", () => {
  const t = { anchorOn: "2026-01-10", every: 1, unit: "month" as const, endOn: "2026-03-10", remaining: null };
  assert.equal(nextDate(t, 2), "2026-03-10");
  assert.equal(nextDate(t, 3), null);
  assert.equal(nextDate({ ...t, endOn: null, remaining: 0 }, 1), null);
  assert.equal(repeatLabel(1, "month"), "every month");
  assert.equal(repeatLabel(2, "week"), "every 2 weeks");
  assert.equal(dueLabel("2026-01-07", "2026-01-10"), "3 days late");
  assert.equal(dueLabel("2026-01-11", "2026-01-10"), "due tomorrow");
});

test("the form's input is checked", () => {
  const base = { kind: "out", accountId: crypto.randomUUID(), amount: "1,200", description: "Rent", every: "1", unit: "month", nextOn: "2026-01-01" };
  const ok = scheduleInput.safeParse({ ...base, toAccountId: crypto.randomUUID(), endOn: "", remaining: "" });
  assert.ok(ok.success);
  assert.equal(ok.data.amount, "1200");
  assert.equal(ok.data.toAccountId, null, "money out has no second account");
  assert.ok(!scheduleInput.safeParse({ ...base, kind: "transfer" }).success, "a transfer needs its other account");
  assert.ok(!scheduleInput.safeParse({ ...base, kind: "transfer", toAccountId: base.accountId }).success);
  assert.ok(!scheduleInput.safeParse({ ...base, endOn: "2025-12-01" }).success, "ends before it starts");
  assert.ok(!scheduleInput.safeParse({ ...base, every: "0" }).success);
});

describe("schedules against Postgres", { skip: !hasDb && "no DATABASE_URL" }, () => {
  const me = `test_schedules_${Date.now()}`;
  const other = `test_schedules_other_${Date.now()}`;
  let bank = "";
  let card = "";
  let theirs = "";

  const input = (patch: Record<string, unknown>) =>
    scheduleInput.parse({ kind: "out", accountId: bank, amount: "1200", description: "Rent", every: "1", unit: "month", nextOn: "2026-01-31", ...patch });

  before(async () => {
    await getProfile(me);
    await getProfile(other);
    bank = (await createAccount(me, { name: "Bank", kind: "checking", openingBalance: "0" })).id;
    card = (await createAccount(me, { name: "Visa", kind: "credit", openingBalance: "0" })).id;
    theirs = (await createAccount(other, { name: "Theirs", kind: "checking", openingBalance: "0" })).id;
  });

  after(async () => {
    await deleteAllData(me);
    await deleteAllData(other);
  });

  test("only my own accounts and a category of the right kind", async () => {
    await assert.rejects(createSchedule(me, input({ accountId: theirs })), { code: "not_found" });
    const salary = (await getCategories(me)).find((c) => c.kind === "income")!;
    await assert.rejects(createSchedule(me, input({ categoryId: salary.id })), { code: "validation_error" });
  });

  test("adding a due payment writes it once and moves to the next date", async () => {
    const rent = await createSchedule(me, input({ remaining: "2" }));
    assert.equal(rent.nextOn, "2026-01-31");
    assert.equal((await getDueSchedules(me, "2026-01-20")).length, 0, "not due within a week yet");
    assert.equal((await getDueSchedules(me, "2026-01-25")).length, 1);

    await paySchedule(me, rent.id, "2026-01-31", { amount: "1250" });
    await assert.rejects(paySchedule(me, rent.id, "2026-01-31"), { code: "schedule_moved" }, "a second tap writes nothing");
    const [row] = await getTransactions(me, { q: "Rent" });
    assert.equal(row.amount, "-1250.00");
    assert.equal(row.occurredOn, "2026-01-31");

    let [s] = (await getSchedules(me)).filter((x) => x.id === rent.id);
    assert.equal(s.nextOn, "2026-02-28");
    await skipSchedule(me, rent.id, "2026-02-28");
    [s] = (await getSchedules(me)).filter((x) => x.id === rent.id);
    assert.equal(s.nextOn, null, "two payments, then it ends");
    assert.equal(s.remaining, 0);
    assert.equal((await getTransactions(me, { q: "Rent" })).length, 1, "a skip writes nothing");
  });

  test("a transfer schedule adds both sides", async () => {
    const pay = await createSchedule(me, input({ kind: "transfer", toAccountId: card, description: "Visa payment", nextOn: "2026-03-05", amount: "500" }));
    await paySchedule(me, pay.id, "2026-03-05", { date: "2026-03-06" });
    const legs = await getTransactions(me, { q: "Visa payment" });
    assert.equal(legs.length, 2);
    assert.ok(legs.every((l) => l.transferId && l.occurredOn === "2026-03-06"));
  });

  test("a payment already in the account shows as maybe saved", async () => {
    const gym = await createSchedule(me, input({ description: "Gym", amount: "40", nextOn: "2026-04-10" }));
    await createTransaction(me, { accountId: bank, categoryId: null, direction: "out", amount: "40", occurredOn: "2026-04-09", description: "GYM CLUB", note: null });
    const due = (await getDueSchedules(me, "2026-04-10")).find((d) => d.id === gym.id)!;
    assert.deepEqual(due.maybeSaved, { description: "GYM CLUB", date: "2026-04-09" });
  });

  test("editing the amount keeps the count; a new date starts it again", async () => {
    const s = await createSchedule(me, input({ description: "Rent 31", nextOn: "2026-01-31" }));
    await skipSchedule(me, s.id, "2026-01-31");
    const kept = await updateSchedule(me, s.id, input({ description: "Rent 31", nextOn: "2026-02-28", amount: "1300" }));
    assert.equal(kept?.anchorOn, "2026-01-31");
    await skipSchedule(me, s.id, "2026-02-28");
    assert.equal((await getSchedules(me)).find((x) => x.id === s.id)?.nextOn, "2026-03-31", "back on the 31st");

    const moved = await updateSchedule(me, s.id, input({ description: "Rent 31", nextOn: "2026-04-05" }));
    assert.equal(moved?.anchorOn, "2026-04-05");
    assert.equal(moved?.done, 0);
  });

  test("a month's plan averages weekly and yearly payments and leaves transfers and ended ones out", async () => {
    const solo = `test_schedules_plan_${Date.now()}`;
    await getProfile(solo);
    const a = (await createAccount(solo, { name: "A", kind: "checking", openingBalance: "0" })).id;
    const b = (await createAccount(solo, { name: "B", kind: "savings", openingBalance: "0" })).id;
    const make = (patch: Record<string, unknown>) =>
      createSchedule(solo, scheduleInput.parse({ kind: "out", accountId: a, amount: "100", description: "x", every: "1", unit: "month", nextOn: "2026-01-01", ...patch }));
    try {
      await make({ kind: "in", amount: "50000", description: "Salary" });
      await make({ amount: "100", unit: "week", description: "Groceries" });
      await make({ amount: "1200", unit: "year", description: "Insurance" });
      await make({ kind: "transfer", toAccountId: b, amount: "5000", description: "Savings" });
      const ended = await make({ amount: "999", description: "Old gym", remaining: "1" });
      await skipSchedule(solo, ended.id, "2026-01-01");

      const plan = await getMonthlyPlan(solo);
      assert.deepEqual(plan.totals, { moneyIn: "50000.00", moneyOut: "533.33", transfers: "5000.00", left: "49466.67" });
      assert.deepEqual(plan.moneyOut.map((r) => [r.description, r.perMonth]), [["Groceries", "433.33"], ["Insurance", "100.00"]]);
      assert.equal(plan.transfers.length, 1);
      assert.equal(plan.moneyIn.length, 1);
    } finally {
      await deleteAllData(solo);
    }
  });

    test("someone else cannot touch my schedule", async () => {
    const [mine] = await getSchedules(me);
    await assert.rejects(skipSchedule(other, mine.id, mine.nextOn ?? ""), { code: "not_found" });
    await assert.rejects(deleteSchedule(other, mine.id), { code: "not_found" });
    assert.equal((await getSchedules(other)).length, 0);
    await deleteSchedule(me, mine.id);
  });
});
