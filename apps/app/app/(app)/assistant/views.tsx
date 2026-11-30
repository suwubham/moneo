"use client";

// How each A2UI component in the assistant's catalogs looks. The model picks components and binds them to data;
// what they look like, and how figures are written, is decided here.
import { createComponentImplementation } from "@a2ui/react";
import type { ComponentContext } from "@a2ui/web_core";
import { Catalog } from "@a2ui/web_core/catalog";
import { type CSSProperties, type ReactNode, createContext, useContext } from "react";
import { dayLabel, isMonthKey, monthLabel } from "@/lib/core/dates";
import { formatMoney, toNumber } from "@/lib/core/money";
import {
  CHANGES_CATALOG,
  type ChangesData,
  type Format,
  type FrameKind,
  VIEW_CATALOG,
  changeApis,
  frameApi,
  viewApis,
} from "@/lib/modules/assistant/ui/catalog";
import { ViewColumns, type ViewSeries } from "../../_components/charts";
import { ChangeCard } from "./change-card";

export const ViewEnv = createContext({ currency: "USD", today: "" });
// Whether this reply is still streaming. Frames show only while it is: once it stops, a part never written leaves no gap.
export const ReplyLive = createContext(false);

type Row = Record<string, unknown>;
type ViewProps<P> = {
  props: P;
  buildChild: (child: unknown) => ReactNode;
  context: ComponentContext;
};

const MAX = 8;
// Columns get crowded past two years of months.
const MAX_COLUMNS = 24;
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((r): r is Row => Boolean(r) && typeof r === "object") : []);
const count = new Intl.NumberFormat("en");

// Money is whole units without a sign unless asked: "NPR 45,000", the way the assistant writes it.
export function show(v: unknown, format: Format | undefined, currency: string) {
  switch (format ?? "money") {
    case "money":
      return formatMoney(Math.round(Math.abs(toNumber(v as string))), currency);
    case "signed":
      return formatMoney(Math.round(toNumber(v as string)), currency, {
        sign: true,
      });
    case "count":
      return count.format(toNumber(v as string));
    case "percent":
      return typeof v === "string" && v.endsWith("%") ? v : `${(toNumber(v as string) * 100).toFixed(1).replace(/\.0$/, "")}%`;
    default:
      return v == null ? "" : String(v);
  }
}

const isNumeric = (f: Format | undefined) => f !== "text";

// Keeps the first `max` rows and sums the rest into one "Other" row, when the figures can be added.
function topRows(rows: Row[], label: string, value: string, max: number, format?: Format) {
  if (rows.length <= max || !isNumeric(format) || format === "percent") return rows.slice(0, max);
  // Summed in whole cents, so the float error of adding many amounts never shows.
  const cents = rows.slice(max - 1).reduce((n, r) => n + Math.round(toNumber(r[value] as string) * 100), 0);
  return [...rows.slice(0, max - 1), { [label]: "Other", [value]: (cents / 100).toFixed(2) }];
}

const toneFill = { in: "bg-chart-in", out: "bg-chart-out", neutral: "bg-steel" } as const;
type Tone = keyof typeof toneFill;

// Spending reads in the app's money-out colour, income in money-in, anything else neutral.
// The model names the tone; for an older view that did not, it is guessed from the field.
function tone(rows: Row[], value: string, named?: Tone) {
  if (named) return toneFill[named];
  if (/out|spent|spend|expense/i.test(value) || rows.every((r) => toNumber(r[value] as string) <= 0)) return "bg-chart-out";
  if (/(^|_)in$|income|received|moneyIn/i.test(value)) return "bg-chart-in";
  return "bg-steel";
}

// How tall each kind of part usually is, so its frame already takes the room the part will.
const frameHeight: Record<FrameKind, string> = {
  view: "h-40",
  title: "h-8",
  note: "h-5",
  stat: "h-[6.75rem]",
  chart: "h-[19rem]",
  list: "h-48",
};

// A part the model has named but not written yet: a quiet pulse where it will appear.
function Frame({ props }: ViewProps<{ of?: FrameKind }>) {
  if (!useContext(ReplyLive)) return null;
  return <div aria-hidden className={`${frameHeight[props.of ?? "list"]} animate-pulse rounded-[1.1rem] border border-dashed border-line bg-night-2/60`} />;
}

// A figure whose characters rise into place one after another. Screen readers get it whole.
function PopNumber({ text }: { text: string }) {
  return (
    <>
      <span className="sr-only">{text}</span>
      <span aria-hidden className="pop-digits">
        {[...text].map((ch, i) => (
          <span key={i} style={{ "--i": i } as CSSProperties}>
            {ch}
          </span>
        ))}
      </span>
    </>
  );
}

function Stack({ props, buildChild }: ViewProps<{ children?: unknown[] }>) {
  return (
    <div className="flex flex-col gap-3">
      {(props.children ?? []).map((c, i) => (
        <div key={i} className="rise-1 min-w-0">
          {buildChild(c)}
        </div>
      ))}
    </div>
  );
}

function Grid({ props, buildChild }: ViewProps<{ children?: unknown[] }>) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-3">
      {(props.children ?? []).map((c, i) => (
        <div key={i} className="rise-1 min-w-0" style={{ animationDelay: `${i * 60}ms` }}>
          {buildChild(c)}
        </div>
      ))}
    </div>
  );
}

function Title({ props }: ViewProps<{ text?: string; accent?: string }>) {
  const text = props.text ?? "";
  const at = props.accent ? text.indexOf(props.accent) : -1;
  return (
    <p className="fill-in text-[1.3rem] leading-tight font-semibold">
      {at < 0 ? (
        text
      ) : (
        <>
          {text.slice(0, at)}
          <em className="font-fancy font-normal italic">{props.accent}</em>
          {text.slice(at + props.accent!.length)}
        </>
      )}
    </p>
  );
}

function Note({ props }: ViewProps<{ text?: string; tone?: "soft" | "label" }>) {
  return <p className={`fill-in ${props.tone === "label" ? "label" : "text-[.92rem] text-ink-soft"}`}>{props.text}</p>;
}

function Stat({
  props,
}: ViewProps<{
  label?: string;
  value?: unknown;
  format?: Format;
  note?: string;
  trend?: "good" | "watch";
}>) {
  const { currency } = useContext(ViewEnv);
  return (
    <div className="fill-in h-full rounded-[1.1rem] bg-night-2 p-4">
      <p className="label">{props.label}</p>
      <p className="mt-1 text-[1.9rem] leading-tight font-semibold tabular-nums">
        <PopNumber text={show(props.value, props.format, currency)} />
      </p>
      {props.note && (
        <p className={`mt-1 text-[.88rem] ${props.trend === "good" ? "text-good" : props.trend === "watch" ? "text-amber" : "text-ink-soft"}`}>{props.note}</p>
      )}
    </div>
  );
}

function BarList({
  props,
}: ViewProps<{
  rows?: unknown;
  label: string;
  value: string;
  hint?: string;
  tone?: Tone;
  format?: Format;
  max?: number;
}>) {
  const { currency } = useContext(ViewEnv);
  const rows = topRows(rowsOf(props.rows), props.label, props.value, props.max ?? MAX, props.format);
  const top = Math.max(1e-9, ...rows.map((r) => Math.abs(toNumber(r[props.value] as string))));
  const fill = tone(rows, props.value, props.tone);
  return (
    <ul className="fill-in flex flex-col gap-3 rounded-[1.1rem] bg-night-2 p-4">
      {rows.map((r, i) => (
        <li key={i} className="rise-1" style={{ animationDelay: `${i * 50}ms` }}>
          <span className="flex items-baseline justify-between gap-3 text-[.95rem]">
            <span className="min-w-0 truncate">
              {String(r[props.label] ?? "")}
              {props.hint && r[props.hint] != null && <span className="label ml-2">{String(r[props.hint])}</span>}
            </span>
            <span className="shrink-0 font-semibold tabular-nums">{show(r[props.value], props.format, currency)}</span>
          </span>
          <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-night">
            <span
              className={`grow-x block h-full origin-left rounded-full ${fill}`}
              style={{
                transform: `scaleX(${Math.abs(toNumber(r[props.value] as string)) / top})`,
                animationDelay: `${i * 50}ms`,
              }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

const seriesColour = {
  in: "var(--chart-in)",
  out: "var(--chart-out)",
  neutral: "var(--steel)",
} as const;

function Columns({
  props,
}: ViewProps<{
  rows?: unknown;
  label: string;
  series: { field: string; name: string; tone: keyof typeof seriesColour }[];
  format?: Format;
}>) {
  const { currency } = useContext(ViewEnv);
  const series: ViewSeries[] = props.series.map((s) => ({
    key: s.field,
    label: s.name,
    color: seriesColour[s.tone],
  }));
  // Bars grow from zero, so money out is drawn by its size; the format decides how it reads.
  const signed = props.format === "signed";
  const data = rowsOf(props.rows).slice(-MAX_COLUMNS).map((r) => ({
    // Month keys read the way the overview writes them: "jun", not "2026-06".
    label: isMonthKey(r[props.label]) ? monthLabel(r[props.label] as string).slice(0, 3).toLowerCase() : String(r[props.label] ?? ""),
    ...Object.fromEntries(series.map((s) => [s.key, signed ? toNumber(r[s.key] as string) : Math.abs(toNumber(r[s.key] as string))])),
  }));
  return (
    <div className="fill-in rounded-[1.1rem] bg-night-2 p-4">
      <ViewColumns data={data} series={series} fmt={(v) => show(v, props.format, currency)} caption={series.map((s) => s.label).join(" and ")} />
    </div>
  );
}

const meterFill = (ratio: number) => (ratio > 1 ? "bg-accent" : ratio >= 0.85 ? "bg-amber" : "bg-steel");

function Meters({
  props,
}: ViewProps<{
  rows?: unknown;
  label: string;
  value: string;
  limit: string;
  format?: Format;
}>) {
  const { currency } = useContext(ViewEnv);
  return (
    <ul className="fill-in flex flex-col gap-3 rounded-[1.1rem] bg-night-2 p-4">
      {rowsOf(props.rows)
        .slice(0, MAX)
        .map((r, i) => {
          const used = Math.abs(toNumber(r[props.value] as string));
          const limit = Math.abs(toNumber(r[props.limit] as string));
          const ratio = limit ? used / limit : 0;
          return (
            <li key={i} className="rise-1" style={{ animationDelay: `${i * 50}ms` }}>
              <span className="flex items-baseline justify-between gap-3 text-[.95rem]">
                <span className="min-w-0 truncate">{String(r[props.label] ?? "")}</span>
                <span className="shrink-0 tabular-nums">
                  <span className="font-semibold">{show(used, props.format, currency)}</span>
                  <span className="text-ink-soft"> of {show(limit, props.format, currency)}</span>
                </span>
              </span>
              <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-night">
                <span className={`grow-x block h-full origin-left rounded-full ${meterFill(ratio)}`} style={{ transform: `scaleX(${Math.min(ratio, 1)})` }} />
              </span>
            </li>
          );
        })}
    </ul>
  );
}

function Table({
  props,
}: ViewProps<{
  rows?: unknown;
  columns: { field: string; title: string; format?: Format }[];
  max?: number;
}>) {
  const { currency } = useContext(ViewEnv);
  const rows = rowsOf(props.rows).slice(0, props.max ?? MAX);
  return (
    <div className="fill-in overflow-hidden rounded-[1.1rem] bg-night-2">
      <table className="w-full text-left text-[.92rem]">
        <thead>
          <tr>
            {props.columns.map((c, i) => (
              <th key={i} className={`label px-4 pt-3 pb-1.5 font-normal ${c.format && c.format !== "text" ? "text-right" : ""}`}>
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="rise-1 border-t border-line" style={{ animationDelay: `${i * 40}ms` }}>
              {props.columns.map((c, j) => {
                const f = c.format ?? "text";
                return (
                  <td key={j} className={`px-4 py-2 ${f !== "text" ? "text-right font-semibold tabular-nums" : ""}`}>
                    {show(r[c.field], f, currency)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Transactions({ props }: ViewProps<{ rows?: unknown; max?: number }>) {
  const { currency, today } = useContext(ViewEnv);
  const rows = rowsOf(props.rows).slice(0, props.max ?? MAX);
  return (
    <ul className="fill-in flex flex-col rounded-[1.1rem] bg-night-2 px-4 py-1">
      {rows.map((t, i) => {
        const n = toNumber(t.amount as string);
        return (
          <li
            key={i}
            className="rise-1 flex items-start justify-between gap-3 border-t border-line py-2.5 first:border-0"
            style={{ animationDelay: `${i * 40}ms` }}
          >
            <span className="min-w-0">
              <span className="block truncate font-semibold">{String(t.description ?? "")}</span>
              <span className="label mt-0.5 block">
                {[typeof t.date === "string" ? dayLabel(t.date, today) : null, t.category, t.account].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className={`shrink-0 font-semibold tabular-nums ${n > 0 ? "text-steel" : ""}`}>{formatMoney(Math.round(n), currency, { sign: n > 0 })}</span>
          </li>
        );
      })}
    </ul>
  );
}

// Save and Skip leave the card as A2UI actions; the chat handles them (surfaces.tsx).
function Changes({ props, context }: ViewProps<Partial<ChangesData>>) {
  const { currency, today } = useContext(ViewEnv);
  const data: ChangesData = {
    changes: props.changes ?? [],
    state: props.state ?? "live",
    busy: props.busy ?? [],
    errors: props.errors ?? {},
  };
  return (
    <ChangeCard
      data={data}
      currency={currency}
      today={today}
      onSave={(ids) =>
        void context.dispatchAction({
          event: { name: "save_changes", context: { ids } },
        })
      }
      onSkip={(id) =>
        void context.dispatchAction({
          event: { name: "skip_change", context: { id } },
        })
      }
    />
  );
}

const viewImpls: Record<(typeof viewApis)[number]["name"] | typeof frameApi.name, (p: never) => ReactNode> = {
  Frame,
  Stack,
  Grid,
  Title,
  Note,
  Stat,
  BarList,
  Columns,
  Meters,
  Table,
  Transactions,
};

// A2UI's types are written against its own copy of zod, so the casts here only bridge the two copies' types.
const impl = (api: (typeof viewApis)[number] | typeof frameApi | (typeof changeApis)[number], view: (p: never) => ReactNode) =>
  createComponentImplementation(api as never, view as never);

export const viewCatalog = new Catalog(
  VIEW_CATALOG,
  "1.0",
  // The chat also draws frames, which the server sends while the model writes; the model never sees them.
  [...viewApis, frameApi].map((api) => impl(api, viewImpls[api.name])),
);
export const changesCatalog = new Catalog(
  CHANGES_CATALOG,
  "1.0",
  changeApis.map((api) => impl(api, Changes)),
);
