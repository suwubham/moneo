import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { getDb } from "@/lib/db";
import { createAccount, getAccounts } from "@/lib/modules/accounts/service";
import { listBudgets } from "@/lib/modules/budgets/repository";
import { getPickedBudgets, saveBudget } from "@/lib/modules/budgets/service";
import { getCategories } from "@/lib/modules/categories/service";
import { deleteAllData, getProfile } from "@/lib/modules/profiles/service";
import { getTransactions } from "@/lib/modules/transactions/service";
import { insertConversation, insertMessage, insertChanges, listChanges } from "./repository";
import {
  TurnChanges,
  changeRows,
  plainDecimal,
  saveChange,
  saveChanges,
  skipChange,
  suggestAccount,
  suggestAccountDelete,
  suggestNewTransactions,
  suggestSchedules,
  suggestTransactionDeletes,
  suggestTransactionEdits,
  suggestTransfers,
} from "./changes";
import { getSchedules } from "@/lib/modules/schedules/service";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.APP_DATABASE_URL);

test("amounts compare by value, not by spelling", () => {
  assert.equal(plainDecimal("-1200.00"), "-1200");
  assert.equal(plainDecimal("12.50"), "12.5");
  assert.equal(plainDecimal("0.00"), "0");
  assert.equal(plainDecimal("-0"), "0");
  assert.equal(plainDecimal("007.10"), "7.1");
});

describe("suggested changes against Postgres", { skip: !hasDb && "no DATABASE_URL" }, () => {
  const me = `test_changes_${Date.now()}`;
  const other = `test_changes_other_${Date.now()}`;
  let account = "";
  let otherAccount = "";

  // Stores a turn's suggestions the way finishTurn does, and returns their ids.
  async function store(userId: string, turn: TurnChanges) {
    const db = getDb();
    const chat = await insertConversation(db, userId, "test");
    const msg = await insertMessage(db, { conversationId: chat.id, userId, role: "assistant", content: "x" });
    await insertChanges(db, changeRows(userId, msg.id, turn));
    return turn.items.map((i) => i.id);
  }

  before(async () => {
    await getProfile(me);
    await getProfile(other);
    account = (await createAccount(me, { name: "Everyday", kind: "checking", openingBalance: "1000" })).id;
    otherAccount = (await createAccount(other, { name: "Theirs", kind: "checking", openingBalance: "0" })).id;
  });

  after(async () => {
    await deleteAllData(me);
    await deleteAllData(other);
  });

  test("new transactions are checked, and nothing is written until saved", async () => {
    const [food] = (await getCategories(me)).filter((c) => c.kind === "expense");
    const turn = new TurnChanges();
    const res = await suggestNewTransactions(me, turn, [
      { account_id: account, direction: "out", amount: "1,250.50", date: "2026-10-02", description: "Grocer", category_id: food.id },
      { account_id: otherAccount, direction: "out", amount: "10", date: "2026-10-02", description: "Not mine" },
      { account_id: account, direction: "out", amount: "abc", date: "2026-10-02", description: "Bad amount" },
      { account_id: account, direction: "in", amount: "500", date: "2026-10-03", description: "Refund", category_id: "made-up" },
    ]);
    assert.equal(res.suggested, 1);
    assert.deepEqual(res.problems.map((p) => p.item), [1, 2, 3]);
    assert.equal(turn.items[0].view.after && "amount" in turn.items[0].view.after && turn.items[0].view.after.amount, "-1250.5");
    assert.equal((await getTransactions(me, {})).length, 0);

    const [id] = await store(me, turn);
    await saveChange(me, id);
    const rows = await getTransactions(me, {});
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amount, "-1250.50");
    await assert.rejects(saveChange(me, id), { code: "change_done" });
  });

  test("a row already saved nearby is flagged as a maybe-duplicate", async () => {
    const turn = new TurnChanges();
    const res = await suggestNewTransactions(me, turn, [
      { account_id: account, direction: "out", amount: "1250.5", date: "2026-10-04", description: "Grocery store" },
    ]);
    assert.equal(res.maybe_already_saved.length, 1);
    assert.match(turn.items[0].view.warning ?? "", /already/);
  });

  test("someone else cannot save or skip my suggestion", async () => {
    const turn = new TurnChanges();
    await suggestNewTransactions(me, turn, [{ account_id: account, direction: "in", amount: "5", date: "2026-10-05", description: "Tip" }]);
    const [id] = await store(me, turn);
    await assert.rejects(saveChange(other, id), { code: "not_found" });
    await assert.rejects(skipChange(other, id), { code: "not_found" });
    await skipChange(me, id);
    await assert.rejects(saveChange(me, id), { code: "change_done" });
  });

  test("edits and deletes need my own transaction, and an edit stops if it changed since", async () => {
    const [row] = await getTransactions(me, {});
    const turn = new TurnChanges();
    const bad = await suggestTransactionEdits(other, new TurnChanges(), [{ id: row.id, amount: "1" }]);
    assert.equal(bad.suggested, 0);

    const same = await suggestTransactionEdits(me, turn, [{ id: row.id, amount: "1250.50" }]);
    assert.equal(same.suggested, 0);
    await suggestTransactionEdits(me, turn, [{ id: row.id, amount: "1300", description: "Big grocer" }]);
    const [first] = await store(me, turn);

    // A second edit saved first makes the first one stale.
    const turn2 = new TurnChanges();
    await suggestTransactionEdits(me, turn2, [{ id: row.id, note: "checked" }]);
    const [second] = await store(me, turn2);
    await saveChange(me, second);
    await assert.rejects(saveChange(me, first), { code: "changed_since" });

    const del = new TurnChanges();
    await suggestTransactionDeletes(me, del, [row.id, "00000000-0000-4000-8000-000000000000"]);
    assert.equal(del.items.length, 1);
    const [delId] = await store(me, del);
    const results = await saveChanges(me, [delId]);
    assert.deepEqual(results, [{ id: delId, ok: true }]);
    assert.equal((await getTransactions(me, {})).length, 0);
  });

  test("a transaction can go into a picked budget, and only a picked one", async () => {
    await saveBudget(me, { kind: "picked", name: "Trip", amount: "50000" });
    const [food] = (await getCategories(me)).filter((c) => c.kind === "expense");
    await saveBudget(me, { kind: "category", categoryId: food.id, amount: "9000" });
    const [trip] = await getPickedBudgets(me);
    const categoryBudget = (await listBudgets(getDb(), me)).find((b) => b.kind === "category")!;
    await saveBudget(other, { kind: "picked", name: "Theirs", amount: "1" });
    const [theirs] = await getPickedBudgets(other);

    const turn = new TurnChanges();
    const res = await suggestNewTransactions(me, turn, [
      { account_id: account, direction: "out", amount: "3000", date: "2026-10-10", description: "Hotel", budget_id: trip.id },
      { account_id: account, direction: "out", amount: "20", date: "2026-10-10", description: "Snack", budget_id: categoryBudget.id },
      { account_id: account, direction: "out", amount: "30", date: "2026-10-10", description: "Taxi", budget_id: theirs.id },
    ]);
    assert.equal(res.suggested, 1);
    assert.deepEqual(res.problems.map((p) => p.item), [1, 2]);
    assert.equal(turn.items[0].view.after && "budget" in turn.items[0].view.after && turn.items[0].view.after.budget, "Trip");
    const [id] = await store(me, turn);
    await saveChange(me, id);
    const [hotel] = await getTransactions(me, { q: "Hotel" });
    assert.equal(hotel.budgetId, trip.id);

    const out = new TurnChanges();
    await suggestTransactionEdits(me, out, [{ id: hotel.id, budget_id: "none" }]);
    const [outId] = await store(me, out);
    await saveChange(me, outId);
    assert.equal((await getTransactions(me, { q: "Hotel" }))[0].budgetId, null);
  });

  test("a transfer needs two of my own accounts, and saves as two linked rows", async () => {
    const savings = (await createAccount(me, { name: "Savings", kind: "savings", openingBalance: "0" })).id;
    const turn = new TurnChanges();
    const res = await suggestTransfers(me, turn, [
      { from_account_id: account, to_account_id: savings, amount: "2,000", date: "2026-10-20", description: "To savings" },
      { from_account_id: account, to_account_id: otherAccount, amount: "5", date: "2026-10-20", description: "Not mine" },
      { from_account_id: account, to_account_id: account, amount: "5", date: "2026-10-20", description: "Same one" },
    ]);
    assert.equal(res.suggested, 1);
    assert.deepEqual(res.problems.map((p) => p.item), [1, 2]);
    const repeat = await suggestTransfers(me, turn, [{ from_account_id: account, to_account_id: savings, amount: "2000", date: "2026-10-20", description: "To savings" }]);
    assert.equal(repeat.suggested, 0);
    assert.deepEqual(turn.items[0].view.after, { description: "To savings", amount: "2000", date: "2026-10-20", from: "Everyday", to: "Savings", note: null });
    assert.equal((await getTransactions(me, { q: "To savings" })).length, 0);

    const [id] = await store(me, turn);
    await saveChange(me, id);
    const legs = await getTransactions(me, { q: "To savings" });
    assert.equal(legs.length, 2);
    assert.ok(legs[0].transferId && legs[0].transferId === legs[1].transferId);
    assert.deepEqual(legs.map((l) => l.amount).sort(), ["-2000.00", "2000.00"]);

    const again = new TurnChanges();
    const dup = await suggestTransfers(me, again, [{ from_account_id: account, to_account_id: savings, amount: "2000", date: "2026-10-21", description: "Savings" }]);
    assert.equal(dup.maybe_already_saved.length, 1);
    assert.match(again.items[0].view.warning ?? "", /already/);
  });

    test("a schedule is checked, shown as a card, and saved without adding any transaction", async () => {
    const salary = (await getCategories(me)).find((c) => c.kind === "income")!;
    const rent = (await getCategories(me)).find((c) => c.kind === "expense")!;
    const before = (await getTransactions(me, {})).length;
    const turn = new TurnChanges();
    const res = await suggestSchedules(me, turn, [
      { kind: "in", account_id: account, category_id: salary.id, amount: "80,000", description: "Salary", every: 1, unit: "month", next_date: "2026-11-30" },
      { kind: "out", account_id: account, category_id: salary.id, amount: "20", description: "Wrong kind", every: 1, unit: "month", next_date: "2026-11-30" },
      { kind: "transfer", account_id: account, amount: "20", description: "No other side", every: 1, unit: "month", next_date: "2026-11-30" },
      { kind: "out", account_id: otherAccount, category_id: rent.id, amount: "20", description: "Not mine", every: 1, unit: "month", next_date: "2026-11-30" },
    ]);
    assert.equal(res.suggested, 1);
    assert.deepEqual(res.problems.map((p) => p.item), [1, 2, 3]);
    assert.deepEqual(turn.items[0].view.after, {
      description: "Salary",
      kind: "in",
      amount: "80000",
      account: "Everyday",
      to: null,
      category: salary.name,
      repeat: "every month",
      next: "2026-11-30",
      ends: null,
    });
    const [id] = await store(me, turn);
    await saveChange(me, id);
    const [saved] = (await getSchedules(me)).filter((s) => s.description === "Salary");
    assert.equal(saved.nextOn, "2026-11-30");
    assert.equal((await getTransactions(me, {})).length, before);

    const again = new TurnChanges();
    await suggestSchedules(me, again, [{ kind: "in", account_id: account, amount: "80000", description: "salary", every: 1, unit: "month", next_date: "2026-12-30" }]);
    assert.match(again.items[0].view.warning ?? "", /already have this scheduled/);
  });

    test("accounts can be added, changed and deleted, and the list is checked", async () => {
    const turn = new TurnChanges();
    await suggestAccount(me, turn, { name: "Visa", kind: "credit", opening_balance: "300" });
    assert.equal(turn.items[0].view.after && "openingBalance" in turn.items[0].view.after && turn.items[0].view.after.openingBalance, "-300");
    const missing = await suggestAccount(me, turn, { id: otherAccount, name: "Mine now" });
    assert.equal(missing.suggested, 0);
    const [addId] = await store(me, turn);
    await saveChange(me, addId);
    const visa = (await getAccounts(me)).find((a) => a.name === "Visa")!;
    assert.equal(visa.openingBalance, "-300.00");

    const edit = new TurnChanges();
    await suggestAccount(me, edit, { id: visa.id, name: "Visa Gold" });
    const del = new TurnChanges();
    await suggestAccountDelete(me, del, visa.id);
    const [editId] = await store(me, edit);
    const [delId] = await store(me, del);
    await saveChange(me, editId);
    assert.ok((await getAccounts(me)).some((a) => a.name === "Visa Gold"));
    await saveChange(me, delId);
    assert.ok(!(await getAccounts(me)).some((a) => a.id === visa.id));
    assert.equal((await listChanges(getDb(), me, [])).length, 0);
  });
});
