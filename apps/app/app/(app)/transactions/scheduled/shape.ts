import type { ScheduleRow } from "@/lib/modules/schedules/repository";
import type { DueSchedule } from "@/lib/modules/schedules/service";
import type { DueItem, ScheduleValues } from "./schedule-ui";

// Plain functions, not in the "use client" file: the server page calls them while it renders.

// "Bank → Visa" for a transfer, "Bank · Rent" otherwise.
export function where(item: Pick<DueItem, "kind" | "account" | "to" | "category">) {
  return item.kind === "transfer" ? `${item.account} → ${item.to ?? "?"}` : [item.account, item.category ?? "no category"].join(" · ");
}

// What the due list and the rows need from a schedule, without ids of other people's things or timestamps.
export function toDueItem(s: ScheduleRow | DueSchedule): DueItem {
  return {
    id: s.id,
    kind: s.kind,
    description: s.description,
    amount: s.amount,
    nextOn: s.nextOn ?? "",
    account: s.accountName,
    to: s.toAccountName,
    category: s.categoryName,
    maybeSaved: "maybeSaved" in s ? s.maybeSaved : null,
  };
}

// The edit form's starting values. An ended schedule starts again from today, with no end, if the person saves it.
export function toValues(s: ScheduleRow, today: string): ScheduleValues {
  return {
    id: s.id,
    kind: s.kind,
    accountId: s.accountId,
    toAccountId: s.toAccountId,
    categoryId: s.categoryId,
    amount: s.amount.replace(/\.00$/, ""),
    description: s.description,
    note: s.note,
    every: s.every,
    unit: s.unit,
    nextOn: s.nextOn ?? today,
    endOn: s.nextOn ? s.endOn : null,
    remaining: s.nextOn ? s.remaining : null,
  };
}
