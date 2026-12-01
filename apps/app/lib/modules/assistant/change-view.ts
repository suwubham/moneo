// What a suggested-change card shows. Shared by the server and the chat, so no server code here.
import type { AccountKind } from "@/lib/modules/accounts/constants";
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

export type AccountView = { name: string; kind: AccountKind; openingBalance: string; transactions?: number };

// An add has only `after`, a delete only `before`, an edit both.
export type ChangeView = {
  id: string;
  kind: ChangeKind;
  status: ChangeStatus;
  before?: TxView | TransferView | AccountView;
  after?: TxView | TransferView | AccountView;
  warning?: string;
};

export const isTransferView = (v: TxView | TransferView | AccountView): v is TransferView => "from" in v;
export const isAccountChange = (kind: ChangeKind) => kind.endsWith("_account");
