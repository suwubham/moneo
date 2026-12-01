// Date maths for schedules. No server code here: the forms use it too.
import { shiftDays } from "@/lib/core/dates";
import type { RepeatUnit } from "./schema";

const pad = (n: number) => String(n).padStart(2, "0");

// `months` after a day, kept on the same day of the month, or on the last day when the month is shorter.
function shiftMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(d, last))}`;
}

// The payment after `n` others, counted from the anchor. Always from the anchor, never from the last payment,
// so a monthly schedule on the 31st comes back to the 31st after February.
export function occurrence(anchor: string, every: number, unit: RepeatUnit, n: number): string {
  switch (unit) {
    case "day":
      return shiftDays(anchor, every * n);
    case "week":
      return shiftDays(anchor, 7 * every * n);
    case "month":
      return shiftMonths(anchor, every * n);
    case "year":
      return shiftMonths(anchor, 12 * every * n);
  }
}

export type Timing = { anchorOn: string; every: number; unit: RepeatUnit; endOn: string | null; remaining: number | null };

// The next payment once `done` of them are added or skipped, or null when the schedule has ended.
export function nextDate(t: Timing, done: number): string | null {
  if (t.remaining !== null && t.remaining <= 0) return null;
  const next = occurrence(t.anchorOn, t.every, t.unit, done);
  return t.endOn && next > t.endOn ? null : next;
}

const unitWords: Record<RepeatUnit, [string, string]> = {
  day: ["day", "days"],
  week: ["week", "weeks"],
  month: ["month", "months"],
  year: ["year", "years"],
};

// "every month", "every 2 weeks", "daily" reads oddly next to amounts, so it stays "every day".
export function repeatLabel(every: number, unit: RepeatUnit): string {
  return every === 1 ? `every ${unitWords[unit][0]}` : `every ${every} ${unitWords[unit][1]}`;
}

// Whole days from a to b (b later is positive).
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

// "due today", "3 days late", "in 5 days", for the due list.
export function dueLabel(on: string, today: string): string {
  const d = daysBetween(today, on);
  if (d === 0) return "due today";
  if (d === 1) return "due tomorrow";
  if (d === -1) return "a day late";
  return d < 0 ? `${-d} days late` : `in ${d} days`;
}
