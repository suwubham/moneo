"use client";

import { dayLabel } from "@/lib/core/dates";
import { formatMoney, toNumber } from "@/lib/core/money";
import { isOwed, kindLabels } from "@/lib/modules/accounts/constants";
import { type AccountView, type ChangeView, type ScheduleView, type TransferView, type TxView, isScheduleView, isTransferView } from "@/lib/modules/assistant/change-view";
import type { ChangesData } from "@/lib/modules/assistant/ui/catalog";
import { badge, btn } from "../../_components/styles";

const verbs: Record<ChangeView["kind"], string> = {
  add_transaction: "add",
  edit_transaction: "change",
  delete_transaction: "delete",
  add_transfer: "transfer",
  add_schedule: "schedule",
  add_account: "new account",
  edit_account: "change account",
  delete_account: "delete account",
};

const saveAllBtn =
  "inline-flex h-9 shrink-0 items-center justify-center rounded-full bg-ink px-4 text-[.85rem] font-semibold text-night transition-[translate,scale,opacity] duration-300 ease-soft hover:-translate-y-0.5 active:scale-[.97] active:duration-100 disabled:pointer-events-none disabled:opacity-50";

// Suggested changes under an assistant reply, drawn from the "changes" A2UI surface. Nothing is written until the
// person taps Save: the buttons only report it (as A2UI actions), and the chat calls the server and updates the data.
// `state` is live while the reply streams, ready once it is stored, and lost if it stopped before the suggestions were stored.
export function ChangeCard({
  data: { changes, state, busy, errors },
  currency,
  today,
  onSave,
  onSkip,
}: {
  data: ChangesData;
  currency: string;
  today: string;
  onSave: (ids: string[]) => void;
  onSkip: (id: string) => void;
}) {
  const ready = state === "ready";
  const lost = state === "lost";
  const pending = changes.filter((c) => c.status === "pending");

  return (
    <section aria-label="Suggested changes" className="rounded-[1.1rem] border border-line bg-night-2 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="label">{lost ? "not kept · ask again to get these back" : pending.length ? "suggested · nothing is saved until you tap save" : "suggested changes"}</p>
        {ready && pending.length > 1 && (
          <button type="button" className={saveAllBtn} disabled={busy.length > 0} onClick={() => onSave(pending.map((c) => c.id))}>
            Save all {pending.length}
          </button>
        )}
      </div>
      <ul className="mt-2 flex flex-col">
        {changes.map((c) => {
          const working = busy.includes(c.id);
          return (
            <li key={c.id} className={`drop-in flex flex-col gap-2 border-t border-line py-3 first:border-0 ${c.status === "skipped" ? "opacity-50" : ""}`}>
              <Row change={c} currency={currency} today={today} />
              {c.warning && c.status === "pending" && <p className="text-[.85rem] text-accent">{c.warning}</p>}
              {errors[c.id] && <p className="text-[.85rem] text-accent">{errors[c.id]}</p>}
              <div className="flex items-center justify-end gap-2">
                {c.status === "pending" ? (
                  ready ? (
                    <>
                      <button type="button" className={btn} disabled={working} onClick={() => onSkip(c.id)}>
                        skip
                      </button>
                      <button type="button" className={btn} disabled={working} onClick={() => onSave([c.id])}>
                        {working ? "saving…" : c.kind.startsWith("delete") ? "delete" : "save"}
                      </button>
                    </>
                  ) : null
                ) : (
                  <span className={badge}>{c.status}</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Row({ change, currency, today }: { change: ChangeView; currency: string; today: string }) {
  const now = (change.after ?? change.before)!;
  const was = change.after && change.before ? change.before : null;
  return (
    <div className="flex items-start gap-3">
      <span className={`${badge} mt-0.5`}>{verbs[change.kind]}</span>
      {isScheduleView(now) ? (
        <ScheduleLine s={now} currency={currency} today={today} />
      ) : isTransferView(now) ? (
        <TransferLine t={now} currency={currency} today={today} />
      ) : "description" in now ? (
        <TxLine tx={now} was={was as TxView | null} currency={currency} today={today} gone={!change.after} />
      ) : (
        <AccountLine a={now} was={was as AccountView | null} currency={currency} gone={!change.after} />
      )}
    </div>
  );
}

function TxLine({ tx, was, currency, today, gone }: { tx: TxView; was: TxView | null; currency: string; today: string; gone: boolean }) {
  const n = toNumber(tx.amount);
  const diff: string[] = [];
  if (was) {
    if (was.description !== tx.description) diff.push(was.description);
    if (was.amount !== tx.amount) diff.push(formatMoney(toNumber(was.amount), currency, { sign: toNumber(was.amount) > 0 }));
    if (was.date !== tx.date) diff.push(dayLabel(was.date, today));
    if (was.account !== tx.account) diff.push(was.account);
    if (was.category !== tx.category) diff.push(was.category ?? "no category");
    if ((was.budget ?? null) !== (tx.budget ?? null)) diff.push(was.budget ? `budget ${was.budget}` : "no budget");
    if (was.note !== tx.note) diff.push(was.note ? `note “${was.note}”` : "no note");
  }
  return (
    <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
      <div className="min-w-0">
        <p className={`truncate font-semibold ${gone ? "line-through decoration-ash" : ""}`}>{tx.description}</p>
        <p className="label mt-0.5">
          {[dayLabel(tx.date, today), tx.account, tx.transfer ? "transfer" : (tx.category ?? "no category"), tx.budget ? `budget ${tx.budget}` : null]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {tx.note && <p className="mt-0.5 truncate text-[.85rem] text-ink-soft">{tx.note}</p>}
        {diff.length > 0 && <p className="mt-0.5 text-[.85rem] text-ink-soft">was {diff.join(" · ")}</p>}
      </div>
      <span className={`shrink-0 font-semibold tabular-nums ${n > 0 ? "text-steel" : ""}`}>{formatMoney(n, currency, { sign: n > 0 })}</span>
    </div>
  );
}

// No sign on the amount: it leaves one of their accounts and lands in another, so their total does not change.
function TransferLine({ t, currency, today }: { t: TransferView; currency: string; today: string }) {
  return (
    <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="truncate font-semibold">{t.description}</p>
        <p className="label mt-0.5">
          {dayLabel(t.date, today)} · {t.from} → {t.to}
        </p>
        {t.note && <p className="mt-0.5 truncate text-[.85rem] text-ink-soft">{t.note}</p>}
      </div>
      <span className="shrink-0 font-semibold tabular-nums">{formatMoney(toNumber(t.amount), currency)}</span>
    </div>
  );
}

// Repeats from its first date. Nothing is added until each payment is due and the person taps add.
function ScheduleLine({ s, currency, today }: { s: ScheduleView; currency: string; today: string }) {
  const n = toNumber(s.amount);
  const where = s.kind === "transfer" ? `${s.account} → ${s.to ?? "?"}` : [s.account, s.category ?? "no category"].join(" · ");
  return (
    <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="truncate font-semibold">{s.description}</p>
        <p className="label mt-0.5">{[s.repeat, `from ${dayLabel(s.next, today).toLowerCase()}`, s.ends, where].filter(Boolean).join(" · ")}</p>
      </div>
      <span className={`shrink-0 font-semibold tabular-nums ${s.kind === "in" ? "text-steel" : ""}`}>
        {formatMoney(s.kind === "out" ? -n : n, currency, { sign: s.kind === "in" })}
      </span>
    </div>
  );
}

function opening(a: AccountView, currency: string) {
  const n = toNumber(a.openingBalance);
  return isOwed(a.kind) ? `started owing ${formatMoney(Math.abs(n), currency)}` : `started at ${formatMoney(n, currency)}`;
}

function AccountLine({ a, was, currency, gone }: { a: AccountView; was: AccountView | null; currency: string; gone: boolean }) {
  const diff: string[] = [];
  if (was) {
    if (was.name !== a.name) diff.push(was.name);
    if (was.kind !== a.kind) diff.push(kindLabels[was.kind]);
    if (was.openingBalance !== a.openingBalance) diff.push(opening(was, currency));
  }
  return (
    <div className="min-w-0 flex-1">
      <p className={`truncate font-semibold ${gone ? "line-through decoration-ash" : ""}`}>{a.name}</p>
      <p className="label mt-0.5">
        {[kindLabels[a.kind], opening(a, currency), a.transactions != null ? `${a.transactions} transactions` : null].filter(Boolean).join(" · ")}
      </p>
      {diff.length > 0 && <p className="mt-0.5 text-[.85rem] text-ink-soft">was {diff.join(" · ")}</p>}
    </div>
  );
}
