import "server-only";
import { type Month, daysInMonth, shiftDays, shiftMonth } from "@/lib/core/dates";
import { toNumber } from "@/lib/core/money";
import { getDb } from "@/lib/db";
import { balanceSplit } from "@/lib/modules/accounts/constants";
import { getAccounts } from "@/lib/modules/accounts/service";
import { balancesBefore, dailyNet, dailySpend, flowTotals, monthlyFlow, monthlySpendByCategory, spendingByCategory } from "./repository";

export function getSpendingByCategory(userId: string, range: { start: string; end: string }, limit?: number) {
  return spendingByCategory(getDb(), userId, range, limit);
}

export function getFlowTotals(userId: string, range: { start: string; end: string }) {
  return flowTotals(getDb(), userId, range);
}

// Amounts arrive as numeric(14,2) strings, so whole cents add up exactly.
const cents = (v: string) => Math.round(Number(v) * 100);
const fromCents = (c: number) => (c / 100).toFixed(2);

// Each category's spending month by month, biggest over the whole span first, the tail summed as "Other".
// The last month may still be running; `change` compares it with the month before, as a ratio (0.25 is 25% more).
export async function getCategoryTrend(userId: string, month: Month, months = 6, top = 8) {
  const first = shiftMonth(month.key, -(months - 1));
  const keys = Array.from({ length: months }, (_, i) => shiftMonth(first.key, i).key);
  const rows = await monthlySpendByCategory(getDb(), userId, { start: first.start, end: month.end });
  const byCategory = new Map<string, { name: string; byMonth: number[] }>();
  for (const r of rows) {
    const id = r.categoryId ?? "none";
    const entry = byCategory.get(id) ?? { name: r.name, byMonth: keys.map(() => 0) };
    const i = keys.indexOf(r.month);
    if (i >= 0) entry.byMonth[i] += cents(r.spent);
    byCategory.set(id, entry);
  }
  const ranked = [...byCategory.values()]
    .map((c) => ({ ...c, total: c.byMonth.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total);
  const tail = ranked.slice(top - 1);
  const shown =
    ranked.length > top
      ? [
          ...ranked.slice(0, top - 1),
          { name: "Other", byMonth: keys.map((_, i) => tail.reduce((a, c) => a + c.byMonth[i], 0)), total: tail.reduce((a, c) => a + c.total, 0) },
        ]
      : ranked;
  return {
    months: keys,
    categories: shown.map((c) => {
      const now = c.byMonth[months - 1];
      const before = months > 1 ? c.byMonth[months - 2] : 0;
      return {
        name: c.name,
        total: fromCents(c.total),
        average: fromCents(Math.round(c.total / months)),
        thisMonth: fromCents(now),
        lastMonth: fromCents(before),
        change: before ? Math.round(((now - before) / before) * 1000) / 1000 : null,
        // For sparklines, oldest first.
        byMonth: c.byMonth.map((x) => x / 100),
      };
    }),
  };
}

export async function getMonthlyFlow(userId: string, month: Month, months = 6) {
  const first = shiftMonth(month.key, -(months - 1));
  const rows = await monthlyFlow(getDb(), userId, { start: first.start, end: month.end });
  const byKey = new Map(rows.map((r) => [r.month, r]));
  return Array.from({ length: months }, (_, i) => {
    const key = shiftMonth(first.key, i).key;
    const r = byKey.get(key);
    return { month: key, moneyIn: toNumber(r?.moneyIn), moneyOut: toNumber(r?.moneyOut) };
  });
}

export async function getNetWorth(userId: string) {
  const accounts = await getAccounts(userId);
  const live = accounts.filter((a) => !a.archivedAt);
  const split = balanceSplit(live);
  return { total: split.net, have: split.have, owed: split.owed, accounts: live.length };
}

// Average monthly spend per category over the last full months, for budget suggestions.
export async function getAverageSpend(userId: string, month: Month, months = 3) {
  const start = shiftMonth(month.key, -months).start;
  const rows = await spendingByCategory(getDb(), userId, { start, end: month.start }, 50);
  return rows
    .filter((r) => r.categoryId)
    .map((r) => ({ categoryId: r.categoryId!, name: r.name, average: Math.round((toNumber(r.spent) / months) * 100) / 100 }));
}

// Running spend by day of month, this month against the one before. Future days stay empty.
export async function getSpendingPace(userId: string, month: Month, today: string) {
  const prev = shiftMonth(month.key, -1);
  const rows = await dailySpend(getDb(), userId, { start: prev.start, end: month.end });
  const byDay = new Map(rows.map((r) => [r.day, toNumber(r.spent)]));
  const days = Math.max(daysInMonth(month.key), daysInMonth(prev.key));
  const run = { now: 0, before: 0 };
  return Array.from({ length: days }, (_, i) => {
    const d = String(i + 1).padStart(2, "0");
    const nowDay = `${month.key}-${d}`;
    const beforeDay = `${prev.key}-${d}`;
    const inNow = i < daysInMonth(month.key) && nowDay <= today;
    const inBefore = i < daysInMonth(prev.key);
    if (inNow) run.now += byDay.get(nowDay) ?? 0;
    if (inBefore) run.before += byDay.get(beforeDay) ?? 0;
    return { day: i + 1, now: inNow ? Math.round(run.now * 100) / 100 : null, before: inBefore ? Math.round(run.before * 100) / 100 : null };
  });
}

// Daily closing balance per account over the last `days` days.
export async function getBalanceHistory(userId: string, accountIds: string[], today: string, days = 90) {
  const from = shiftDays(today, -(days - 1));
  if (accountIds.length === 0) return new Map<string, { date: string; balance: number }[]>();
  const [start, nets] = await Promise.all([balancesBefore(getDb(), userId, from), dailyNet(getDb(), userId, accountIds, from)]);
  const startOf = new Map(start.map((r) => [r.accountId, toNumber(r.balance)]));
  const netOf = new Map(nets.map((r) => [`${r.accountId}|${r.day}`, toNumber(r.net)]));
  const out = new Map<string, { date: string; balance: number }[]>();
  for (const id of accountIds) {
    let bal = startOf.get(id) ?? 0;
    const series = [];
    for (let i = 0; i < days; i++) {
      const date = shiftDays(from, i);
      bal += netOf.get(`${id}|${date}`) ?? 0;
      series.push({ date, balance: Math.round(bal * 100) / 100 });
    }
    out.set(id, series);
  }
  return out;
}


