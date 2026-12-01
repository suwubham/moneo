// What a suggested-change card shows. Shared by the server and the chat, so no server code here.
import type { AccountKind } from "@/lib/modules/accounts/constants";
import type { ScheduleKind } from "@/lib/modules/schedules/schema";
import type { ChangeKind, ChangeStatus } from "./schema";

export type TxView = {
  description: string;
  // Signed: negative is money out.
  amount: string;
  date: string;
  account: string;
  category: string | null;
  // A picked budget it counts towards. Category and total budgets count by category on their own.
  budget?: string | null;
  note: string | null;
  transfer?: boolean;
};

// Money moved between two of their own accounts. The amount is positive: it leaves `from` and arrives in `to`.
export type TransferView = { description: string; amount: string; date: string; from: string; to: string; note: string | null };

// A payment that repeats. The amount is positive; the kind says which way it goes. `next` is its first date.
export type ScheduleView = {
  description: string;
  kind: ScheduleKind;
  amount: string;
  account: string;
  to: string | null;
  category: string | null;
  repeat: string;
  next: string;
  ends: string | null;
};

export type AccountView = { name: string; kind: AccountKind; openingBalance: string; transactions?: number };

type AnyView = TxView | TransferView | ScheduleView | AccountView;

// An add has only `after`, a delete only `before`, an edit both.
export type ChangeView = {
  id: string;
  kind: ChangeKind;
  status: ChangeStatus;
  before?: AnyView;
  after?: AnyView;
  warning?: string;
};

export const isTransferView = (v: AnyView): v is TransferView => "from" in v;
export const isScheduleView = (v: AnyView): v is ScheduleView => "repeat" in v;
export const isAccountChange = (kind: ChangeKind) => kind.endsWith("_account");
