import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { monthOf } from "@/lib/core/dates";
import { createAccount } from "@/lib/modules/accounts/service";
import { createCategory } from "@/lib/modules/categories/service";
import { deleteAllData, getProfile } from "@/lib/modules/profiles/service";
import { createTransaction } from "@/lib/modules/transactions/service";
import { getCategoryTrend, getFlowTotals } from "./service";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.APP_DATABASE_URL);

describe("category trend against Postgres", { skip: !hasDb && "no DATABASE_URL" }, () => {
  const me = `test_trend_${Date.now()}`;
  const other = `test_trend_other_${Date.now()}`;

  before(async () => {
    await getProfile(me);
    await getProfile(other);
    const account = (await createAccount(me, { name: "Everyday", kind: "checking", openingBalance: "0" })).id;
    const cat = async (name: string) => (await createCategory(me, { name, kind: "expense" })).id;
    const [rent, food, fun, gifts] = [await cat("Zz Rent"), await cat("Zz Food"), await cat("Zz Fun"), await cat("Zz Gifts")];
    const spend = (categoryId: string, amount: string, occurredOn: string, excludeFromBudgets = false) =>
      createTransaction(me, { accountId: account, categoryId, direction: "out", amount, occurredOn, description: "x", note: null, excludeFromBudgets });
    await spend(rent, "1000.00", "2026-10-03");
    await spend(rent, "1000.00", "2026-11-03");
    await spend(food, "200.10", "2026-10-05");
    await spend(food, "300.20", "2026-11-05");
    await spend(fun, "50.05", "2026-11-09");
    await spend(gifts, "25.10", "2026-11-10");
    // A transfer left out of budgets is not spending.
    await spend(food, "999.00", "2026-11-11", true);
    await createTransaction(me, { accountId: account, categoryId: null, direction: "in", amount: "3000.00", occurredOn: "2026-11-01", description: "pay", note: null });
    // Someone else's spending never shows.
    const theirs = (await createAccount(other, { name: "Theirs", kind: "checking", openingBalance: "0" })).id;
    await createTransaction(other, { accountId: theirs, categoryId: null, direction: "out", amount: "5000.00", occurredOn: "2026-11-02", description: "x", note: null });
  });

  after(async () => {
    await deleteAllData(me);
    await deleteAllData(other);
  });

  test("months, totals and change per category, the tail summed as Other", async () => {
    const { months, categories } = await getCategoryTrend(me, monthOf("2026-11"), 2, 3);
    assert.deepEqual(months, ["2026-10", "2026-11"]);
    assert.deepEqual(
      categories.map((c) => [c.name, c.thisMonth, c.lastMonth, c.total, c.change]),
      [
        ["Zz Rent", "1000.00", "1000.00", "2000.00", 0],
        ["Zz Food", "300.20", "200.10", "500.30", 0.5],
        // Fun and Gifts, rolled up to the cent.
        ["Other", "75.15", "0.00", "75.15", null],
      ],
    );
    assert.deepEqual(categories[1].byMonth, [200.1, 300.2]);
  });

  test("money in and out over a range counts what the cash flow counts", async () => {
    assert.deepEqual(await getFlowTotals(me, { start: "2026-11-01", end: "2026-12-01" }), { moneyIn: "3000.00", moneyOut: "1375.35" });
  });
});
