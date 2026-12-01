"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Sankey,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatMoney } from "@/lib/core/money";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const tick = { fill: "var(--ink-soft)", fontSize: 11, fontFamily: "var(--font-jetbrains), monospace" };
const axis = { axisLine: false, tickLine: false, tick } as const;
const grid = <CartesianGrid vertical={false} stroke="var(--line)" />;

type Series = { key: string; label: string; color: string };

type TipProps = {
  active?: boolean;
  payload?: readonly { dataKey?: unknown; value?: unknown; payload?: unknown }[];
  label?: unknown;
  currency: string;
  series: Series[];
  fmt?: (v: number) => string;
};

function Tip({ active, payload, label, currency, series, fmt }: TipProps) {
  if (!active || !payload?.length) return null;
  const title = (payload[0].payload as { label?: string }).label ?? String(label ?? "");
  return (
    <div className="rounded-xl border border-line bg-night-2 px-3.5 py-2.5 shadow-[0_18px_40px_-20px_rgba(0,0,0,.6)]">
      <p className="label mb-1.5">{title}</p>
      {series.map((s) => {
        const v = payload.find((p) => p.dataKey === s.key)?.value;
        if (v == null) return null;
        return (
          <p key={s.key} className="flex items-center gap-2 text-[.9rem]">
            <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: s.color }} />
            <span className="font-semibold tabular-nums">{fmt ? fmt(Number(v)) : formatMoney(Number(v), currency)}</span>
            <span className="text-ink-soft">{s.label}</span>
          </p>
        );
      })}
    </div>
  );
}

function Legend({ series, line = false }: { series: Series[]; line?: boolean }) {
  return (
    <ul className="label flex flex-wrap gap-4">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span aria-hidden className={line ? "h-0.5 w-3.5 rounded-full" : "size-2.5 rounded-[3px]"} style={{ background: s.color }} />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

// The same numbers as a table, for screen readers.
function TableTwin({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  return (
    // The wrapper hides it: a table will not shrink to sr-only's 1px and would widen the page.
    <div className="sr-only">
      <table>
      <caption>{caption}</caption>
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

// The flow chart's y-axis width; clicks are mapped to months across the rest.
const Y_AXIS = 44;

export type FlowPoint = { key: string; label: string; moneyIn: number; moneyOut: number; href: string };

const flowSeries: Series[] = [
  { key: "moneyIn", label: "in", color: "var(--chart-in)" },
  { key: "moneyOut", label: "out", color: "var(--chart-out)" },
];

export function FlowChart({ data, currency, active }: { data: FlowPoint[]; currency: string; active: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // The clicked month lights up at once, before its data arrives.
  const [picked, setPicked] = useState<string | null>(null);
  const shown = pending && picked ? picked : active;
  // Set the moment a click is taken, before React re-renders, so a second handler for the same click is ignored.
  const busy = useRef(false);

  // Clicks map to months by position: a phone tap has no hover. A double click, or one while loading, is ignored:
  // the second click would land on the new chart and open whatever moved under it.
  const open = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const plotLeft = box.left + Y_AXIS;
    const index = Math.floor(((e.clientX - plotLeft) / (box.width - Y_AXIS)) * data.length);
    const point = data[index];
    if (!point || e.detail > 1 || busy.current || point.key === active) return;
    busy.current = true;
    setPicked(point.key);
    start(async () => {
      router.push(point.href, { scroll: false });
    });
    setTimeout(() => (busy.current = false), 600);
  };

  return (
    <div className="flex flex-1 flex-col gap-3">
      <Legend series={flowSeries} />
      <div onClick={open} className={`chart h-52 min-h-52 flex-1 cursor-pointer transition-opacity duration-300 ease-soft ${pending ? "opacity-70" : ""}`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} barGap={2} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
            {grid}
            <XAxis dataKey="label" {...axis} />
            <YAxis {...axis} width={Y_AXIS} tickFormatter={(v: number) => compact.format(v)} />
            <Tooltip cursor={{ fill: "color-mix(in srgb, var(--ink) 6%, transparent)" }} content={(p) => <Tip active={p.active} payload={p.payload} label={p.label} currency={currency} series={flowSeries} />} />
            {flowSeries.map((s) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                fill={s.color}
                radius={[4, 4, 0, 0]}
                maxBarSize={22}
                animationDuration={600}
                animationEasing="ease-out"
              >
                {data.map((d) => (
                  <Cell key={d.key} fillOpacity={d.key === shown ? 1 : 0.55} className="transition-[fill-opacity] duration-300" />
                ))}
              </Bar>
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <TableTwin
        caption="Money in and out per month"
        head={["Month", "In", "Out"]}
        rows={data.map((d) => [d.label, formatMoney(d.moneyIn, currency), formatMoney(d.moneyOut, currency)])}
      />
    </div>
  );
}

export type PacePoint = { day: number; now: number | null; before: number | null };

export function PaceChart({ data, currency, labels }: { data: PacePoint[]; currency: string; labels: { now: string; before: string } }) {
  const series: Series[] = [
    { key: "now", label: labels.now, color: "var(--chart-out)" },
    { key: "before", label: labels.before, color: "var(--ash)" },
  ];
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Legend series={series} line />
      <div className="chart h-52 min-h-52 flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data.map((d) => ({ ...d, label: `day ${d.day}` }))} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            {grid}
            <XAxis dataKey="day" {...axis} interval="preserveStartEnd" minTickGap={24} />
            <YAxis {...axis} width={44} tickFormatter={(v: number) => compact.format(v)} />
            <Tooltip cursor={{ stroke: "var(--ash)", strokeWidth: 1 }} content={(p) => <Tip active={p.active} payload={p.payload} label={p.label} currency={currency} series={series} />} />
            <Line dataKey="before" stroke="var(--ash)" strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
            <Line
              dataKey="now"
              stroke="var(--chart-out)"
              strokeWidth={2}
              strokeLinecap="round"
              dot={false}
              activeDot={{ r: 4, stroke: "var(--night-2)", strokeWidth: 2 }}
              animationDuration={900}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <TableTwin
        caption="Spending so far, by day of the month"
        head={["Day", labels.now, labels.before]}
        rows={data.map((d) => [d.day, d.now == null ? "" : formatMoney(d.now, currency), d.before == null ? "" : formatMoney(d.before, currency)])}
      />
    </div>
  );
}

export type BalancePoint = { date: string; label: string; balance: number };

export function BalanceChart({ data, currency }: { data: BalancePoint[]; currency: string }) {
  const series: Series[] = [{ key: "balance", label: "balance", color: "var(--chart-in)" }];
  return (
    <div className="chart h-56">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="bal" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-in)" stopOpacity={0.22} />
              <stop offset="100%" stopColor="var(--chart-in)" stopOpacity={0} />
            </linearGradient>
          </defs>
          {grid}
          <XAxis dataKey="label" {...axis} interval="preserveStartEnd" minTickGap={40} />
          <YAxis {...axis} width={48} tickFormatter={(v: number) => compact.format(v)} domain={["auto", "auto"]} />
          <Tooltip cursor={{ stroke: "var(--ash)", strokeWidth: 1 }} content={(p) => <Tip active={p.active} payload={p.payload} label={p.label} currency={currency} series={series} />} />
          <Area dataKey="balance" stroke="var(--chart-in)" strokeWidth={2} fill="url(#bal)" activeDot={{ r: 4, stroke: "var(--night-2)", strokeWidth: 2 }} animationDuration={900} />
        </AreaChart>
      </ResponsiveContainer>
      <TableTwin caption="Balance over time" head={["Date", "Balance"]} rows={data.map((d) => [d.label, formatMoney(d.balance, currency)])} />
    </div>
  );
}

export type HistoryPoint = { key: string; label: string; spent: number; limit: number };

// The limit is a step line, so a raised or lowered limit shows from the month it changed.
export function BudgetHistory({ data, currency }: { data: HistoryPoint[]; currency: string }) {
  const series: Series[] = [
    { key: "spent", label: "spent", color: "var(--chart-in)" },
    { key: "limit", label: "limit", color: "var(--ink-soft)" },
  ];
  return (
    <div className="flex flex-col gap-2">
      <p className="label flex gap-4">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px] bg-chart-in" /> spent
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-px w-3.5 bg-ink-soft" /> limit
        </span>
      </p>
      <div className="chart h-44">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 12, right: 0, left: 0, bottom: 0 }}>
            {grid}
            <XAxis dataKey="label" {...axis} />
            <YAxis {...axis} width={44} tickFormatter={(v: number) => compact.format(v)} domain={[0, (max: number) => max * 1.1]} />
            <Tooltip cursor={{ fill: "color-mix(in srgb, var(--ink) 6%, transparent)" }} content={(p) => <Tip active={p.active} payload={p.payload} label={p.label} currency={currency} series={series} />} />
            <Bar dataKey="spent" fill="var(--chart-in)" radius={[4, 4, 0, 0]} maxBarSize={24} />
            <Line dataKey="limit" type="stepAfter" stroke="var(--ink-soft)" strokeWidth={1} dot={false} activeDot={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <TableTwin
        caption="Spent per month against its limit"
        head={["Month", "Spent", "Limit"]}
        rows={data.map((d) => [d.label, formatMoney(d.spent, currency), formatMoney(d.limit, currency)])}
      />
    </div>
  );
}

export type MiniPoint = { key: string; label: string; value: number };

// Tiles are small, so their charts get a one-line pill that rides just above the chart instead of a card over it.
function MiniTip({ active, payload, currency }: Pick<TipProps, "active" | "payload" | "currency">) {
  if (!active || !payload?.length) return null;
  const point = payload[0].payload as MiniPoint;
  return (
    <p className="rounded-full border border-line bg-night-2 px-2.5 py-1 font-mono text-[.7rem] whitespace-nowrap shadow-[0_10px_24px_-14px_rgba(0,0,0,.6)]">
      <span className="text-ink-soft">{point.label}</span> <span className="font-semibold text-ink tabular-nums">{formatMoney(point.value, currency, { compact: true })}</span>
    </p>
  );
}

// Pinned above the plot and following the pointer sideways; it may rise past the chart but never below it.
const miniTip = { position: { y: -28 }, allowEscapeViewBox: { x: false, y: true }, isAnimationActive: false, wrapperStyle: { zIndex: 20, pointerEvents: "none" } } as const;

export function MiniColumns({
  data,
  active,
  color,
  name,
  currency,
  limit,
  height = 72,
}: {
  data: MiniPoint[];
  active: string;
  color: string;
  name: string;
  currency: string;
  limit?: number;
  height?: number;
}) {
  const top = Math.max(limit ?? 0, ...data.map((d) => d.value), 1);
  return (
    <div style={{ height }} className="chart w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 4, right: 0, left: 0, bottom: 0 }} barCategoryGap="22%" accessibilityLayer={false}>
          <XAxis dataKey="label" {...axis} tick={{ ...tick, fontSize: 10 }} interval={0} height={16} />
          <YAxis hide domain={[0, top * 1.05]} />
          <Tooltip
            {...miniTip}
            cursor={{ fill: "color-mix(in srgb, var(--ink) 6%, transparent)" }}
            content={(p) => <MiniTip active={p.active} payload={p.payload} currency={currency} />}
          />
          {limit != null && <ReferenceLine y={limit} stroke="var(--ink-soft)" strokeWidth={1} />}
          <Bar dataKey="value" fill={color} radius={[3, 3, 0, 0]} maxBarSize={16} animationDuration={500} animationEasing="ease-out">
            {data.map((d) => (
              <Cell key={d.key} fillOpacity={d.key === active ? 1 : 0.5} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <TableTwin caption={name} head={["Month", name]} rows={data.map((d) => [d.label, formatMoney(d.value, currency)])} />
    </div>
  );
}

export function MiniTrend({
  data,
  name,
  currency,
  height = 64,
  color = "var(--chart-in)",
}: {
  data: MiniPoint[];
  name: string;
  currency: string;
  height?: number;
  color?: string;
}) {
  if (data.length < 2) return null;
  const gid = `mt-${name.replace(/\W/g, "")}`;
  return (
    <div className="w-full">
      <div style={{ height }} className="chart">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 4, right: 2, left: 2, bottom: 0 }} accessibilityLayer={false}>
            <defs>
              <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.22} />
                <stop offset="100%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            </defs>
            <YAxis hide domain={["dataMin", "dataMax"]} />
            <XAxis dataKey="label" hide />
            <Tooltip
              {...miniTip}
              cursor={{ stroke: "var(--ash)", strokeWidth: 1 }}
              content={(p) => <MiniTip active={p.active} payload={p.payload} currency={currency} />}
            />
            <Area
              dataKey="value"
              stroke={color}
              strokeWidth={2}
              fill={`url(#${gid})`}
              activeDot={{ r: 4, stroke: "var(--night-2)", strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <p className="label mt-1 flex justify-between text-[.7rem]">
        <span>{data[0].label}</span>
        <span>{data.at(-1)!.label}</span>
      </p>
      <TableTwin caption={name} head={["Date", name]} rows={data.map((d) => [d.label, formatMoney(d.value, currency)])} />
    </div>
  );
}

export type ViewSeries = Series;

export function ViewColumns({
  data,
  series,
  fmt,
  caption,
}: {
  data: ({ label: string } & Record<string, string | number>)[];
  series: Series[];
  fmt: (v: number) => string;
  caption: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      {series.length > 1 && <Legend series={series} />}
      <div className="chart h-52 sm:h-64">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} barGap={2} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
            {grid}
            <XAxis dataKey="label" {...axis} />
            <YAxis {...axis} width={Y_AXIS} tickFormatter={(v: number) => compact.format(v)} />
            <Tooltip
              cursor={{
                fill: "color-mix(in srgb, var(--ink) 6%, transparent)",
              }}
              content={(p) => <Tip active={p.active} payload={p.payload} label={p.label} currency="" series={series} fmt={fmt} />}
            />
            {series.map((s) => (
              <Bar key={s.key} dataKey={s.key} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={36} animationDuration={700} animationEasing="ease-out" />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <TableTwin caption={caption} head={["", ...series.map((s) => s.label)]} rows={data.map((d) => [d.label, ...series.map((s) => fmt(Number(d[s.key])))])} />
    </div>
  );
}


// The app's category colours, in the order assistant views hand them out.
export const CATEGORY_COLOURS = [
  "var(--cat-blue)",
  "var(--cat-orange)",
  "var(--cat-green)",
  "var(--cat-yellow)",
  "var(--cat-magenta)",
  "var(--cat-aqua)",
  "var(--cat-violet)",
  "var(--cat-red)",
];

export function Spark({
  values,
  color,
  className = "h-8 w-full",
  labels,
  fmt,
}: {
  values: number[];
  color: string;
  className?: string;
  labels?: string[];
  // With it, pointing anywhere along the line shows that point's figure.
  fmt?: (v: number) => string;
}) {
  const [at, setAt] = useState<number | null>(null);
  if (values.length < 2) return null;
  const w = 100;
  const h = 30;
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 2 - ((v - min) / span) * (h - 4)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join("");
  const dot = at ?? pts.length - 1;
  const pick = (e: React.PointerEvent<HTMLSpanElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(Math.min(values.length - 1, Math.max(0, Math.round(((e.clientX - r.left) / r.width) * (values.length - 1)))));
  };
  // Opens towards the middle: a sparkline often sits at a table's edge, inside a box that scrolls and so clips.
  const edge = at != null && pts[at][0] > w / 2 ? "-translate-x-full" : "translate-x-0";
  // The dot sits outside the stretched SVG so it stays round; it marks the latest point until one is pointed at.
  return (
    <span
      className={`relative block ${className} ${fmt ? "cursor-crosshair touch-none" : ""}`}
      aria-hidden
      onPointerMove={fmt ? pick : undefined}
      onPointerDown={fmt ? pick : undefined}
      onPointerLeave={fmt ? () => setAt(null) : undefined}
    >
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        <path d={`${line}L${w},${h}L0,${h}Z`} fill={color} fillOpacity={0.12} stroke="none" />
        <path d={line} fill="none" stroke={color} strokeWidth={1.75} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <span
        className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full ${at != null ? "size-2 ring-2 ring-night-2" : "size-1.5"}`}
        style={{ left: `${pts[dot][0]}%`, top: `${(pts[dot][1] / h) * 100}%`, background: color }}
      />
      {fmt && at != null && (
        <span
          className={`pointer-events-none absolute bottom-full z-10 mb-1.5 ${edge} rounded-lg border border-line bg-night-2 px-2 py-1 text-[.78rem] whitespace-nowrap shadow-[0_12px_30px_-16px_rgba(0,0,0,.6)]`}
          style={{ left: `${pts[at][0]}%` }}
        >
          {labels?.[at] && <span className="label mr-1.5">{labels[at]}</span>}
          <span className="font-semibold tabular-nums">{fmt(values[at])}</span>
        </span>
      )}
    </span>
  );
}

export function ViewTrend({
  data,
  series,
  fmt,
  caption,
  area = false,
}: {
  data: ({ label: string } & Record<string, string | number>)[];
  series: Series[];
  fmt: (v: number) => string;
  caption: string;
  area?: boolean;
}) {
  const tip = (p: { active?: boolean; payload?: TipProps["payload"]; label?: unknown }) => (
    <Tip active={p.active} payload={p.payload} label={p.label} currency="" series={series} fmt={fmt} />
  );
  const filled = area && series.length === 1;
  return (
    <div className="flex flex-col gap-3">
      {series.length > 1 && <Legend series={series} line />}
      <div className="chart h-52 sm:h-64">
        <ResponsiveContainer width="100%" height="100%">
          {filled ? (
            <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="view-trend" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={series[0].color} stopOpacity={0.22} />
                  <stop offset="100%" stopColor={series[0].color} stopOpacity={0} />
                </linearGradient>
              </defs>
              {grid}
              <XAxis dataKey="label" {...axis} interval="preserveStartEnd" minTickGap={24} />
              <YAxis {...axis} width={Y_AXIS} tickFormatter={(v: number) => compact.format(v)} domain={["auto", "auto"]} />
              <Tooltip cursor={{ stroke: "var(--ash)", strokeWidth: 1 }} content={tip} />
              <Area dataKey={series[0].key} stroke={series[0].color} strokeWidth={2} fill="url(#view-trend)" activeDot={{ r: 4, stroke: "var(--night-2)", strokeWidth: 2 }} animationDuration={800} />
            </AreaChart>
          ) : (
            <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              {grid}
              <XAxis dataKey="label" {...axis} interval="preserveStartEnd" minTickGap={24} />
              <YAxis {...axis} width={Y_AXIS} tickFormatter={(v: number) => compact.format(v)} />
              <Tooltip cursor={{ stroke: "var(--ash)", strokeWidth: 1 }} content={tip} />
              {series.map((s) => (
                <Line key={s.key} dataKey={s.key} stroke={s.color} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: "var(--night-2)", strokeWidth: 2 }} animationDuration={800} />
              ))}
            </LineChart>
          )}
        </ResponsiveContainer>
      </div>
      <TableTwin caption={caption} head={["", ...series.map((s) => s.label)]} rows={data.map((d) => [d.label, ...series.map((s) => fmt(Number(d[s.key])))])} />
    </div>
  );
}

export type Slice = { label: string; value: number };

export function ViewDonut({ slices, fmt, centre }: { slices: Slice[]; fmt: (v: number) => string; centre?: string }) {
  const [active, setActive] = useState<number | null>(null);
  const total = slices.reduce((a, s) => a + s.value, 0);
  const share = (v: number) => (total ? `${((v / total) * 100).toFixed(v / total < 0.1 ? 1 : 0)}%` : "");
  return (
    <div className="grid items-center gap-5 sm:grid-cols-[13rem_minmax(0,1fr)]">
      <div className="relative mx-auto aspect-square w-full max-w-52">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart accessibilityLayer={false}>
            <Pie
              data={slices}
              dataKey="value"
              nameKey="label"
              innerRadius="66%"
              outerRadius="100%"
              paddingAngle={1.5}
              cornerRadius={4}
              stroke="none"
              startAngle={90}
              endAngle={-270}
              animationDuration={800}
              onMouseEnter={(_, i) => setActive(i)}
              onMouseLeave={() => setActive(null)}
              onClick={(_, i) => setActive((a) => (a === i ? null : i))}
            >
              {slices.map((s, i) => (
                <Cell key={s.label} fill={CATEGORY_COLOURS[i % CATEGORY_COLOURS.length]} fillOpacity={active == null || active === i ? 1 : 0.35} className="cursor-pointer transition-[fill-opacity] duration-200" />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
          {active == null ? (
            <>
              <span className={`${fmt(total).length > 9 ? "text-[.95rem]" : "text-[1.25rem]"} leading-tight font-semibold tabular-nums`}>{fmt(total)}</span>
              {centre && <span className="label mx-auto mt-0.5 max-w-[7.5rem] leading-tight">{centre}</span>}
            </>
          ) : (
            <>
              <span className="label mx-auto max-w-[7.5rem] truncate">{slices[active].label}</span>
              <span className={`${fmt(slices[active].value).length > 9 ? "text-[.95rem]" : "text-[1.25rem]"} leading-tight font-semibold tabular-nums`}>{fmt(slices[active].value)}</span>
              <span className="label mt-0.5">{share(slices[active].value)}</span>
            </>
          )}
        </div>
      </div>
      <ul className="flex min-w-0 flex-col gap-2">
        {slices.map((s, i) => (
          <li
            key={s.label}
            onPointerEnter={() => setActive(i)}
            onPointerLeave={() => setActive(null)}
            className={`flex items-baseline gap-2.5 rounded-md text-[.95rem] transition-opacity duration-200 ${active != null && active !== i ? "opacity-50" : ""}`}
          >
            <span aria-hidden className="size-2.5 shrink-0 translate-y-[-1px] rounded-[3px]" style={{ background: CATEGORY_COLOURS[i % CATEGORY_COLOURS.length] }} />
            <span className="min-w-0 flex-1 truncate">{s.label}</span>
            <span className="label shrink-0">{share(s.value)}</span>
            <span className="w-28 shrink-0 text-right font-semibold tabular-nums">{fmt(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ViewFlow({ from, over, parts, fmt }: { from: string; over?: string; parts: (Slice & { color: string })[]; fmt: (v: number) => string }) {
  const [hover, setHover] = useState<{ i: number; x: number; y: number; w: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const total = parts.reduce((a, p) => a + p.value, 0);
  // Hover on a mouse; a tap pins it on a phone, where there is no hover.
  const point = (i: number) => (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (r) setHover({ i, x: e.clientX - r.left, y: e.clientY - r.top, w: r.width });
  };
  const leave = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") setHover(null);
  };
  const tipped = hover ? parts[hover.i] : undefined;
  const data = {
    nodes: [{ name: from }, ...parts.map((p) => ({ name: p.label }))],
    links: parts.map((p, i) => ({ source: 0, target: i + 1, value: p.value })),
  };
  const height = Math.max(200, parts.length * 38);
  return (
    <div className="flex flex-col gap-3">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="label">{from}</span>
        <span className="text-[1.25rem] font-semibold tabular-nums">{fmt(total)}</span>
        {over && <span className="text-[.9rem] text-accent">{over}</span>}
      </p>
      <div ref={box} className="chart relative" style={{ height }} onPointerLeave={leave}>
        <ResponsiveContainer width="100%" height="100%">
          <Sankey
            data={data}
            nodeWidth={10}
            nodePadding={20}
            iterations={0}
            sort={false}
            margin={{ top: 4, right: 170, bottom: 4, left: 0 }}
            link={(l) => {
              const color = parts[l.index]?.color ?? "var(--ash)";
              const lit = hover == null || hover.i === l.index;
              return (
                <path
                  d={`M${l.sourceX},${l.sourceY}C${l.sourceControlX},${l.sourceY} ${l.targetControlX},${l.targetY} ${l.targetX},${l.targetY}`}
                  fill="none"
                  stroke={color}
                  strokeOpacity={lit ? (hover ? 0.6 : 0.38) : 0.14}
                  strokeWidth={Math.max(1, l.linkWidth)}
                  className="cursor-pointer transition-[stroke-opacity] duration-200"
                  onPointerMove={point(l.index)}
                  onPointerDown={point(l.index)}
                />
              );
            }}
            node={(n) => {
              const part = n.index > 0 ? parts[n.index - 1] : undefined;
              return (
                <g className={part ? "cursor-pointer" : undefined} onPointerMove={part ? point(n.index - 1) : undefined} onPointerDown={part ? point(n.index - 1) : undefined}>
                  <rect x={n.x} y={n.y} width={n.width} height={Math.max(2, n.height)} rx={3} fill={part?.color ?? "var(--chart-in)"} />
                  {/* One line per part, so even a thin band's label keeps clear of its neighbours. */}
                  {part && (
                    <text x={n.x + n.width + 8} y={n.y + n.height / 2} fontSize={13} fill="var(--ink)" dominantBaseline="central">
                      {part.label}
                      <tspan dx={6} fontSize={11} fill="var(--ink-soft)" fontFamily="var(--font-jetbrains), monospace">
                        {fmt(part.value)}
                      </tspan>
                    </text>
                  )}
                </g>
              );
            }}
          >
            <Tooltip content={() => null} />
          </Sankey>
        </ResponsiveContainer>
        {tipped && hover && (
          <div
            className="pointer-events-none absolute z-10 rounded-xl border border-line bg-night-2 px-3.5 py-2.5 whitespace-nowrap shadow-[0_18px_40px_-20px_rgba(0,0,0,.6)]"
            style={{ left: Math.max(0, Math.min(hover.x + 14, hover.w - 200)), top: Math.max(0, hover.y - 64) }}
          >
            <p className="label mb-1 flex items-center gap-2">
              <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: tipped.color }} />
              {tipped.label}
            </p>
            <p className="text-[.95rem] font-semibold tabular-nums">{fmt(tipped.value)}</p>
            {total > 0 && <p className="label mt-0.5">{`${((tipped.value / total) * 100).toFixed(tipped.value / total < 0.1 ? 1 : 0)}% of ${from}`}</p>}
          </div>
        )}
      </div>
      <TableTwin caption={`Where ${from} went`} head={["", "amount"]} rows={parts.map((p) => [p.label, fmt(p.value)])} />
    </div>
  );
}
