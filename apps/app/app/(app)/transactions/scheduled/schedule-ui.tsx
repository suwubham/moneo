"use client";

import { useOffline } from "next/offline";
import { useActionState, useCallback, useEffect, useState, useTransition } from "react";
import type { ActionState } from "@/lib/core/action-state";
import { dayLabel } from "@/lib/core/dates";
import { formatMoney, toNumber } from "@/lib/core/money";
import { dueLabel } from "@/lib/modules/schedules/repeat";
import type { RepeatUnit, ScheduleKind } from "@/lib/modules/schedules/schema";
import { AmountInput } from "../../../_components/amount-input";
import { DateField } from "../../../_components/date-field";
import { Drawer, DrawerButton } from "../../../_components/drawer";
import { Field, FormError, Submit } from "../../../_components/form";
import { Segmented, segItem } from "../../../_components/segmented";
import { btn, btnDanger, btnPrimary, control, input, textarea } from "../../../_components/styles";
import type { CategoryOption, Option } from "../transaction-form";
import { deleteScheduleAction, payScheduleAction, saveScheduleAction, skipScheduleAction } from "./actions";
import { where } from "./shape";

export type ScheduleValues = {
  id?: string;
  kind: ScheduleKind;
  accountId: string | null;
  toAccountId: string | null;
  categoryId: string | null;
  amount: string;
  description: string;
  note: string | null;
  every: number;
  unit: RepeatUnit;
  nextOn: string;
  endOn: string | null;
  remaining: number | null;
};

// A due payment as the list shows it. `amount` is positive; the kind says which way it goes.
export type DueItem = {
  id: string;
  kind: ScheduleKind;
  description: string;
  amount: string;
  nextOn: string;
  account: string;
  to: string | null;
  category: string | null;
  maybeSaved: { description: string; date: string } | null;
};

// Adding a payment writes on the server (a transfer writes two rows), so it needs a connection; the outbox only holds single rows.
const needsConnection = (): ActionState => ({
  ok: false,
  error: { code: "offline", message: "Scheduled payments need a connection. Try again when you are back online." },
  at: Date.now(),
});

const isOffline = (offline: boolean) => offline || !navigator.onLine;

const kindLabels: Record<ScheduleKind, string> = { out: "money out", in: "money in", transfer: "move money" };
const units: RepeatUnit[] = ["day", "week", "month", "year"];
type Ends = "never" | "on" | "after";

export function blankSchedule(today: string, accountId: string | null): ScheduleValues {
  return { kind: "out", accountId, toAccountId: null, categoryId: null, amount: "", description: "", note: null, every: 1, unit: "month", nextOn: today, endOn: null, remaining: null };
}

function ScheduleForm({ values, accounts, categories, onDone }: { values: ScheduleValues; accounts: Option[]; categories: CategoryOption[]; onDone: () => void }) {
  const [saved, action] = useActionState(saveScheduleAction, null);
  const [local, setLocal] = useState<ActionState>(null);
  const state = local ?? saved;
  const offline = useOffline();
  const [del, setDel] = useState<ActionState>(null);
  const [busy, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [kind, setKind] = useState(values.kind);
  const [ends, setEnds] = useState<Ends>(values.endOn ? "on" : values.remaining != null ? "after" : "never");
  const [every, setEvery] = useState(values.every);
  const shown = categories.filter((c) => c.kind === (kind === "in" ? "income" : "expense"));

  useEffect(() => {
    if (state?.ok || del?.ok) onDone();
  }, [state, del, onDone]);

  const account = (name: "accountId" | "toAccountId", label: string, value: string | null) => (
    <Field label={label} name={name} state={state}>
      <select id={name} name={name} required defaultValue={value ?? ""} className={input}>
        <option value="" disabled>
          Pick one
        </option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </Field>
  );

  return (
    <form
      action={(form) => {
        if (isOffline(offline)) return setLocal(needsConnection());
        setLocal(null);
        return action(form);
      }}
      className="flex flex-col gap-5"
    >
      {values.id && <input type="hidden" name="id" value={values.id} />}
      <fieldset>
        <legend className="sr-only">Kind</legend>
        <Segmented count={3} index={(["out", "in", "transfer"] as const).indexOf(kind)} className="bg-night">
          {(["out", "in", "transfer"] as const).map((k) => (
            <label key={k} className={`${segItem(kind === k)} cursor-pointer py-2`}>
              <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
              {kindLabels[k]}
            </label>
          ))}
        </Segmented>
      </fieldset>
      <div className="grid grid-cols-[1fr_auto] gap-3">
        <Field label="what is it" name="description" state={state}>
          <input
            id="description"
            name="description"
            required
            maxLength={140}
            defaultValue={values.description}
            placeholder={kind === "in" ? "Salary" : kind === "transfer" ? "Card payment" : "Rent"}
            className={input}
            autoComplete="off"
          />
        </Field>
        <Field label="amount" name="amount" state={state}>
          <AmountInput defaultValue={values.amount} />
        </Field>
      </div>
      {kind === "transfer" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {account("accountId", "from", values.accountId)}
          {account("toAccountId", "to", values.toAccountId)}
        </div>
      ) : (
        account("accountId", kind === "in" ? "into" : "from", values.accountId)
      )}
      {kind !== "transfer" && (
        <Field label="category" name="categoryId" state={state}>
          <select key={kind} id="categoryId" name="categoryId" defaultValue={shown.some((c) => c.id === values.categoryId) ? (values.categoryId ?? "") : ""} className={input}>
            <option value="">None</option>
            {shown.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="next payment" name="nextOn" state={state}>
        <DateField name="nextOn" defaultValue={values.nextOn} />
      </Field>
      <div>
        <p className="label mb-1.5">repeats</p>
        <div className="flex items-center gap-2.5">
          <span className="text-ink-soft">every</span>
          <input
            name="every"
            aria-label="every how many"
            type="number"
            min={1}
            max={366}
            required
            value={every}
            onChange={(e) => setEvery(Number(e.target.value))}
            className={`${control} w-20 text-right tabular-nums`}
          />
          <select name="unit" aria-label="unit" defaultValue={values.unit} className={`${control} flex-1`}>
            {units.map((u) => (
              <option key={u} value={u}>
                {every === 1 ? u : `${u}s`}
              </option>
            ))}
          </select>
        </div>
        <FieldErrorFor state={state} name="every" />
      </div>
      <div>
        <label htmlFor="ends" className="label mb-1.5 block">
          ends
        </label>
        <select id="ends" value={ends} onChange={(e) => setEnds(e.target.value as Ends)} className={input}>
          <option value="never">Never</option>
          <option value="on">On a date</option>
          <option value="after">After a number of payments</option>
        </select>
      </div>
      {ends === "on" && (
        <Field label="last payment on or before" name="endOn" state={state}>
          <DateField name="endOn" defaultValue={values.endOn ?? values.nextOn} />
        </Field>
      )}
      {ends === "after" && (
        <Field label="payments left" name="remaining" state={state} hint="Counting the next one.">
          <input id="remaining" name="remaining" type="number" min={1} max={1000} required defaultValue={values.remaining ?? 12} className={`${input} tabular-nums`} />
        </Field>
      )}
      <Field label="note" name="note" state={state}>
        <textarea id="note" name="note" rows={2} maxLength={500} defaultValue={values.note ?? ""} className={textarea} />
      </Field>
      <p className="text-[.88rem] text-ink-soft">Nothing is added by itself. When a payment is due it shows on your overview, and you tap to add it or skip it.</p>
      <FormError state={state} />
      <FormError state={del} />
      <div className="flex flex-wrap items-center gap-2.5 pt-1">
        <Submit className={btnPrimary}>{values.id ? "Save changes" : "Add schedule"}</Submit>
        {values.id &&
          (confirming ? (
            <button
              type="button"
              disabled={busy}
              className={btnDanger}
              onClick={() => start(async () => setDel(isOffline(offline) ? needsConnection() : await deleteScheduleAction(values.id!)))}
            >
              yes, delete the schedule
            </button>
          ) : (
            <button type="button" className={btn} onClick={() => setConfirming(true)}>
              delete…
            </button>
          ))}
      </div>
    </form>
  );
}

// The repeat row is two inputs under one label, so its error is shown by hand.
function FieldErrorFor({ state, name }: { state: ActionState; name: string }) {
  if (!state || state.ok) return null;
  const issues = state.error.details?.issues as { loc: string[]; msg: string }[] | undefined;
  const msg = issues?.find((i) => i.loc[0] === name || (name === "every" && i.loc[0] === "unit"))?.msg;
  return msg ? <p className="drop-in mt-1.5 text-[.85rem] text-accent">{msg}</p> : null;
}

export function NewScheduleButton({
  accounts,
  categories,
  today,
  className,
  label = "Add schedule",
}: {
  accounts: Option[];
  categories: CategoryOption[];
  today: string;
  className: string;
  label?: string;
}) {
  return (
    <DrawerButton label={label} title="New scheduled payment" className={className}>
      {(close) => <ScheduleForm values={blankSchedule(today, accounts[0]?.id ?? null)} accounts={accounts} categories={categories} onDone={close} />}
    </DrawerButton>
  );
}

export function EditSchedule({
  values,
  accounts,
  categories,
  className,
  children,
}: {
  values: ScheduleValues;
  accounts: Option[];
  categories: CategoryOption[];
  className: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {children}
      </button>
      <Drawer open={open} onClose={close} title={values.description}>
        <ScheduleForm values={values} accounts={accounts} categories={categories} onDone={close} />
      </Drawer>
    </>
  );
}

const signed = (item: Pick<DueItem, "kind" | "amount">) => (item.kind === "out" ? -toNumber(item.amount) : toNumber(item.amount));

export function ScheduleAmount({ item, currency }: { item: Pick<DueItem, "kind" | "amount">; currency: string }) {
  const n = signed(item);
  // A transfer stays among their own accounts, so it carries no sign.
  return (
    <span className={`shrink-0 font-semibold tabular-nums ${item.kind === "in" ? "text-steel" : ""}`}>
      {formatMoney(item.kind === "transfer" ? Math.abs(n) : n, currency, { sign: item.kind === "in" })}
    </span>
  );
}

// Payments due now and soon. Add writes the transaction (or both sides of a transfer) with the scheduled amount and
// date; "change" opens the same with the amount and date to edit first; skip moves on without writing anything.
export function DueList({ items, currency, today }: { items: DueItem[]; currency: string; today: string }) {
  return (
    <ul className="flex flex-col">
      {items.map((item) => (
        <DueRow key={`${item.id}-${item.nextOn}`} item={item} currency={currency} today={today} />
      ))}
    </ul>
  );
}

function DueRow({ item, currency, today }: { item: DueItem; currency: string; today: string }) {
  const offline = useOffline();
  const [state, setState] = useState<ActionState>(null);
  const [busy, start] = useTransition();
  const [changing, setChanging] = useState(false);
  const late = item.nextOn < today;
  const soon = item.nextOn > today;
  const run = (fn: () => Promise<ActionState>) => start(async () => setState(isOffline(offline) ? needsConnection() : await fn()));

  return (
    // On a wide screen the buttons sit on the payment's line; on a phone they drop below it.
    <li className="drop-in flex flex-col gap-2 border-t border-line py-3 first:border-0 first:pt-0 sm:flex-row sm:items-center sm:gap-5">
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">{item.description}</p>
            <p className="label mt-0.5 truncate">
              <span className={late ? "text-accent" : soon ? "" : "text-ink"}>{dueLabel(item.nextOn, today)}</span> · {where(item)}
            </p>
          </div>
          <ScheduleAmount item={item} currency={currency} />
        </div>
        {item.maybeSaved && (
          <p className="mt-2 text-[.85rem] text-amber">
            Maybe already in: {item.maybeSaved.description}, {dayLabel(item.maybeSaved.date, today).toLowerCase()}. Skip it if that&apos;s this one.
          </p>
        )}
        {state && !state.ok && (
          <p role="alert" className="mt-2 text-[.85rem] text-accent">
            {state.error.message}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2">
        <button type="button" className={btn} disabled={busy} onClick={() => run(() => skipScheduleAction(item.id, item.nextOn))}>
          skip
        </button>
        <button type="button" className={btn} disabled={busy} onClick={() => setChanging(true)}>
          change…
        </button>
        <button type="button" className={btn} disabled={busy} onClick={() => run(() => payScheduleAction(item.id, item.nextOn))}>
          {busy ? "adding…" : "add"}
        </button>
      </div>
      <Drawer open={changing} onClose={() => setChanging(false)} title={item.description}>
        <PayForm item={item} currency={currency} today={today} onDone={() => setChanging(false)} />
      </Drawer>
    </li>
  );
}

// Add a due payment with a different amount or date: a bill that came in higher, a salary that landed a day late.
function PayForm({ item, currency, today, onDone }: { item: DueItem; currency: string; today: string; onDone: () => void }) {
  const offline = useOffline();
  const [state, setState] = useState<ActionState>(null);

  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  return (
    <form
      action={async (form) => {
        if (isOffline(offline)) return setState(needsConnection());
        setState(await payScheduleAction(item.id, item.nextOn, { amount: String(form.get("amount") ?? ""), date: String(form.get("occurredOn") ?? "") }));
      }}
      className="flex flex-col gap-5"
    >
      <p className="text-ink-soft">
        {where(item)} · scheduled {dayLabel(item.nextOn, today).toLowerCase()} for {formatMoney(item.amount, currency)}
      </p>
      <Field label="amount" name="amount" state={state}>
        <AmountInput defaultValue={item.amount.replace(/\.00$/, "")} />
      </Field>
      <Field label="date" name="date" state={state}>
        <DateField name="occurredOn" defaultValue={item.nextOn} />
      </Field>
      <FormError state={state} />
      <div className="flex flex-wrap gap-2.5">
        <Submit className={btnPrimary}>{item.kind === "transfer" ? "Move money" : "Add transaction"}</Submit>
      </div>
    </form>
  );
}
