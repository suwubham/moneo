"use client";

// The model only picks components and binds data; how figures are written is decided here.
import { createComponentImplementation } from "@a2ui/react";
import type { ComponentContext } from "@a2ui/web_core";
import { Catalog } from "@a2ui/web_core/catalog";
import { type CSSProperties, type ReactNode, createContext, useContext } from "react";
import { dayLabel, isMonthKey, monthLabel } from "@/lib/core/dates";
import { formatMoney, toNumber } from "@/lib/core/money";
import {
  CHANGES_CATALOG,
  type ChangesData,
  type ColumnFormat,
  type Format,
  type FrameKind,
  VIEW_CATALOG,
  changeApis,
  frameApi,
  viewApis,
} from "@/lib/modules/assistant/ui/catalog";
import { CATEGORY_COLOURS, Spark, ViewColumns, ViewDonut, ViewFlow, type ViewSeries, ViewTrend } from "../../_components/charts";
import { ChangeCard } from "./change-card";

export const ViewEnv = createContext({ currency: "USD", today: "" });
// Frames show only while streaming: once it stops, a part never written leaves no gap.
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

function topRows(rows: Row[], label: string, value: string, max: number, format?: Format) {
  if (rows.length <= max || !isNumeric(format) || format === "percent") return rows.slice(0, max);
  // Summed in whole cents, so the float error of adding many amounts never shows.
  const cents = rows.slice(max - 1).reduce((n, r) => n + Math.round(toNumber(r[value] as string) * 100), 0);
  return [...rows.slice(0, max - 1), { [label]: "Other", [value]: (cents / 100).toFixed(2) }];
}

function rollUp(rows: Row[], label: string, value: string, max: number) {
  const parts = rows.map((r) => ({ label: String(r[label] ?? ""), value: Math.abs(toNumber(r[value] as string)) })).filter((p) => p.value > 0);
  if (parts.length <= max) return parts;
  const rest = parts.slice(max - 1).reduce((n, p) => n + Math.round(p.value * 100), 0);
  return [...parts.slice(0, max - 1), { label: "Other", value: rest / 100 }];
}

// Month keys read the way the overview writes them: "jun", not "2026-06".
const axisLabel = (v: unknown) => (isMonthKey(v) ? monthLabel(v as string).slice(0, 3).toLowerCase() : String(v ?? ""));

function sparkColour(field?: string) {
  if (field && /out|spent|spend|expense/i.test(field)) return "var(--chart-out)";
  if (field && /(^|_)in$|income|received|moneyIn/i.test(field)) return "var(--chart-in)";
  return "var(--steel)";
}

// A history is a list of numbers, or of rows ({ month, value } or a field named by the view).
const numbersOf = (v: unknown, field?: string) =>
  Array.isArray(v)
    ? v.map((x) => Math.abs(toNumber((x && typeof x === "object" ? (x as Row)[field ?? "value"] : x) as string)))
    : [];

// "oct" for a point at 2026-10, when the history's rows say which month they are.
const labelsOf = (v: unknown) =>
  Array.isArray(v) && v.every((x) => x && typeof x === "object" && isMonthKey((x as Row).month))
    ? v.map((x) => monthLabel((x as Row).month as string).slice(0, 3).toLowerCase())
    : undefined;

const toneFill = { in: "bg-chart-in", out: "bg-chart-out", neutral: "bg-steel" } as const;
type Tone = keyof typeof toneFill;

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

function Frame({ props }: ViewProps<{ of?: FrameKind }>) {
  if (!useContext(ReplyLive)) return null;
  return <div aria-hidden className={`${frameHeight[props.of ?? "list"]} animate-pulse rounded-[1.1rem] border border-dashed border-line bg-night-2/60`} />;
}

// Screen readers get the figure whole.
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
  spark?: unknown;
  sparkField?: string;
}>) {
  const { currency } = useContext(ViewEnv);
  const history = numbersOf(props.spark, props.sparkField);
  return (
    <div className="fill-in flex h-full flex-col rounded-[1.1rem] bg-night-2 p-4">
      <p className="label">{props.label}</p>
      {/* Scales down in a narrow card rather than breaking a figure over two lines. */}
      <p className="mt-1 text-[clamp(1.3rem,4.8vw,1.9rem)] leading-tight font-semibold whitespace-nowrap tabular-nums">
        <PopNumber text={show(props.value, props.format, currency)} />
      </p>
      {props.note && (
        <p className={`mt-1 text-[.88rem] ${props.trend === "good" ? "text-good" : props.trend === "watch" ? "text-amber" : "text-ink-soft"}`}>{props.note}</p>
      )}
      {history.length > 1 && (
        <Spark
          values={history}
          labels={labelsOf(props.spark)}
          fmt={(v) => show(v, props.format === "count" ? "count" : "money", currency)}
          color={sparkColour(props.sparkField)}
          className="mt-auto h-9 w-full pt-2"
        />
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

const isMoney = (f: ColumnFormat) => f === "money" || f === "signed" || f === "bar";
const isFigure = (f: ColumnFormat) => f !== "text";

// A change as a ratio (0.12 is 12% more), signed, coloured by whether that way is welcome.
function Delta({ value, good = "down" }: { value: unknown; good?: "up" | "down" }) {
  if (value == null || value === "") return <span className="text-ink-soft">—</span>;
  const n = toNumber(value as string);
  const pct = Math.round(n * 1000) / 10;
  if (pct === 0) return <span className="text-ink-soft">0%</span>;
  const welcome = (pct > 0) === (good === "up");
  return (
    <span className={welcome ? "text-good" : "text-amber"}>
      {pct > 0 ? "+" : "−"}
      {Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0).replace(/\.0$/, "")}%
    </span>
  );
}

function Table({
  props,
}: ViewProps<{
  rows?: unknown;
  columns: { field: string; title: string; format?: ColumnFormat; good?: "up" | "down" }[];
  total?: boolean;
  max?: number;
}>) {
  const { currency } = useContext(ViewEnv);
  const rows = rowsOf(props.rows).slice(0, props.max ?? MAX);
  const top = (field: string) => Math.max(1e-9, ...rows.map((r) => Math.abs(toNumber(r[field] as string))));
  const sum = (field: string) => rows.reduce((n, r) => n + Math.round(toNumber(r[field] as string) * 100), 0) / 100;
  // A phone fits about three figure columns; past that, sparklines and plain money columns wait for a wider screen.
  const crowded = props.columns.filter((c) => c.format !== "spark").length > 3;
  const phoneHidden = (f: ColumnFormat) => (f === "spark" || (crowded && (f === "money" || f === "signed")) ? "hidden sm:table-cell" : "");
  const cell = (r: Row, c: (typeof props.columns)[number]) => {
    const f = c.format ?? "text";
    if (f === "delta") return <Delta value={r[c.field]} good={c.good} />;
    if (f === "spark")
      return <Spark values={numbersOf(r[c.field])} labels={labelsOf(r[c.field])} fmt={(v) => show(v, "money", currency)} color="var(--chart-out)" className="ml-auto h-7 w-24" />;
    if (f === "bar") {
      const v = Math.abs(toNumber(r[c.field] as string));
      return (
        <span className="flex flex-col items-end gap-1">
          {show(r[c.field], "money", currency)}
          <span className="block h-1 w-20 overflow-hidden rounded-full bg-night">
            <span className="grow-x block h-full origin-left rounded-full bg-chart-out" style={{ transform: `scaleX(${v / top(c.field)})` }} />
          </span>
        </span>
      );
    }
    return show(r[c.field], f, currency);
  };
  return (
    <div className="fill-in overflow-x-auto rounded-[1.1rem] bg-night-2">
      <table className="w-full text-left text-[.86rem] sm:min-w-[28rem] sm:text-[.92rem]">
        <thead>
          <tr>
            {props.columns.map((c, i) => (
              <th key={i} className={`label px-2.5 pt-3 pb-1.5 font-normal whitespace-nowrap first:pl-4 last:pr-4 sm:px-4 ${isFigure(c.format ?? "text") ? "text-right" : ""} ${phoneHidden(c.format ?? "text")}`}>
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
                  <td key={j} className={`px-2.5 py-2 first:pl-4 last:pr-4 sm:px-4 ${isFigure(f) ? "text-right font-semibold whitespace-nowrap tabular-nums" : "max-w-28 truncate sm:max-w-48"} ${phoneHidden(f)}`}>
                    {cell(r, c)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        {props.total && rows.length > 1 && (
          <tfoot>
            <tr className="border-t-2 border-line">
              {props.columns.map((c, j) => {
                const f = c.format ?? "text";
                return (
                  <td key={j} className={`px-2.5 pt-2 pb-3 first:pl-4 last:pr-4 sm:px-4 ${isFigure(f) ? "text-right font-semibold tabular-nums" : "label"} ${phoneHidden(f)}`}>
                    {isMoney(f) ? show(sum(c.field), f === "bar" ? "money" : f, currency) : j === 0 ? "total" : ""}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function Trend({
  props,
}: ViewProps<{
  rows?: unknown;
  label: string;
  series: { field: string; name: string; tone: keyof typeof seriesColour }[];
  area?: boolean;
  format?: Format;
}>) {
  const { currency } = useContext(ViewEnv);
  const series: ViewSeries[] = props.series.map((s) => ({ key: s.field, label: s.name, color: seriesColour[s.tone] }));
  const signed = props.format === "signed";
  const data = rowsOf(props.rows)
    .slice(-36)
    .map((r) => ({
      label: axisLabel(r[props.label]),
      ...Object.fromEntries(series.map((s) => [s.key, signed ? toNumber(r[s.key] as string) : Math.abs(toNumber(r[s.key] as string))])),
    }));
  return (
    <div className="fill-in rounded-[1.1rem] bg-night-2 p-4">
      <ViewTrend data={data} series={series} area={props.area} fmt={(v) => show(v, props.format, currency)} caption={series.map((s) => s.label).join(" and ")} />
    </div>
  );
}

function Donut({ props }: ViewProps<{ rows?: unknown; label: string; value: string; centre?: string; max?: number; format?: Format }>) {
  const { currency } = useContext(ViewEnv);
  const slices = rollUp(rowsOf(props.rows), props.label, props.value, props.max ?? 6);
  return (
    <div className="fill-in rounded-[1.1rem] bg-night-2 p-4">
      <ViewDonut slices={slices} centre={props.centre} fmt={(v) => show(v, props.format === "signed" ? "money" : props.format, currency)} />
    </div>
  );
}

function Flow({ props }: ViewProps<{ from: string; total?: unknown; rows?: unknown; label: string; value: string; max?: number }>) {
  const { currency } = useContext(ViewEnv);
  const spent = rollUp(rowsOf(props.rows), props.label, props.value, props.max ?? 7);
  const parts = spent.map((p, i) => ({ ...p, color: p.label === "Other" ? "var(--ash)" : CATEGORY_COLOURS[i % CATEGORY_COLOURS.length] }));
  // What came in but was not spent, in whole cents.
  const left = (Math.round(Math.abs(toNumber(props.total as string)) * 100) - spent.reduce((n, p) => n + Math.round(p.value * 100), 0)) / 100;
  if (props.total != null && left > 0) parts.push({ label: "left over", value: left, color: "var(--good)" });
  // Spent more than came in: the source can't be what came in, so it says spent and names the gap.
  const over = props.total != null && left < 0 ? -left : 0;
  return (
    <div className="fill-in rounded-[1.1rem] bg-night-2 p-4">
      <ViewFlow from={over ? "spent" : props.from} over={over ? `${show(over, "money", currency)} more than ${props.from}` : undefined} parts={parts} fmt={(v) => show(v, "money", currency)} />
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
  Trend,
  Donut,
  Flow,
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
