import "server-only";
import { A2uiGenerator, CatalogConfig, ExpressFormatFactory, RendererState } from "@a2ui/agent";
import { MessageProcessor } from "@a2ui/web_core";
import { Catalog } from "@a2ui/web_core/catalog";
import { AIMessage, type BaseMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";
import { log } from "@/lib/core/log";
import { chatModel } from "@/lib/modules/ai/model";
import { visibleText } from "@/lib/modules/ai/text";
import { FRAME, type FrameKind, type UiMessage, VIEW_CATALOG, viewApis } from "./ui/catalog";

// A view holds at most this many rows per list; it shows eight, so this is plenty and keeps stored replies small.
const MAX_ROWS = 200;
const MAX_SOURCES = 30;
const ATTEMPTS = 2;

const catalog = () => new Catalog(VIEW_CATALOG, "1.0", viewApis);
// Built once: it holds only the catalog and the prompt made from it, nothing about anyone.
let generator: A2uiGenerator | undefined;
const viewGenerator = () => (generator ??= new A2uiGenerator([new CatalogConfig(catalog())], undefined, new ExpressFormatFactory()));

export type Emit = (message: UiMessage) => void;

// One per chat turn. The data tools put what they found here; show_view draws a view from it.
// The model only lays the view out and binds to the data: every figure on screen comes from a tool, never from the model.
export class TurnViews {
  private data = new Map<string, unknown>();
  private counts = new Map<string, number>();
  private drawn = 0;
  // Everything sent to the chat for this reply, kept with it so the views come back when the chat is opened again.
  messages: UiMessage[] = [];

  add(source: string, value: unknown) {
    const n = (this.counts.get(source) ?? 0) + 1;
    this.counts.set(source, n);
    const key = `${source}_${n}`;
    if (this.data.size >= MAX_SOURCES) return undefined;
    this.data.set(key, trim(value));
    return key;
  }

  async draw(brief: string, keys: string[], emit: Emit, signal?: AbortSignal): Promise<string> {
    const unknown = keys.filter((k) => !this.data.has(k));
    if (unknown.length) return `Unknown view_data: ${unknown.join(", ")}. Use the view_data keys from earlier tool results in this answer.`;
    const data = Object.fromEntries(keys.map((k) => [k, this.data.get(k)]));
    const processor = viewGenerator().createProcessor({
      supportedCatalogIds: [VIEW_CATALOG],
    });
    const asks: BaseMessage[] = [new SystemMessage(composerPrompt(data, processor.promptSnippet)), new HumanMessage(`What to show: ${brief}`)];
    const started = Date.now();

    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const surfaceId = `view-${++this.drawn}`;
      const sent: UiMessage[] = [];
      const send = (m: UiMessage) => {
        sent.push(m);
        this.messages.push(m);
        emit(m);
      };
      // Takes back whatever part of this view already went out.
      const takeBack = () => {
        this.messages = this.messages.filter((m) => !sent.includes(m));
      };
      // The view shows as one frame straight away, with the data already in it, while the composer starts writing.
      send({ version: "1.0", createSurface: { surfaceId, catalogId: VIEW_CATALOG, components: [ROOT_FRAME], dataModel: { data } } });
      let raw = "";
      try {
        // Checked against the same catalog the chat draws with, so a bad block fails here and never reaches the screen.
        const mirror = new MessageProcessor([catalog()]);
        const stream = processor.openStream({
          state: RendererState.of(mirror),
        });
        const rewrite = rewriter(surfaceId, send);
        const replies = await chatModel({ thinking: "minimal" }).stream(asks, {
          signal,
          tags: ["langsmith:nostream"],
        });
        for await (const chunk of replies) {
          const text = visibleText(chunk.content);
          raw += text;
          for (const part of stream.feed(text)) if (part.type === "a2ui") part.a2ui.forEach((m) => rewrite.feed(m as unknown as UiMessage));
        }
        for (const part of stream.close()) if (part.type === "a2ui") part.a2ui.forEach((m) => rewrite.feed(m as unknown as UiMessage));
        if (!rewrite.started()) throw new Error("No view was written. Reply with one <a2ui> block.");
        const missing = rewrite.pending();
        if (missing.length) throw new Error(`These parts were named but never written: ${missing.join(", ")}. Write every part you name.`);
        // Kept as one message with the finished parts, so an opened chat draws the view once instead of replaying the build.
        takeBack();
        this.messages.push({ version: "1.0", createSurface: { surfaceId, catalogId: VIEW_CATALOG, components: rewrite.parts(), dataModel: { data } } });
        log.info("view drawn", {
          ms: Date.now() - started,
          attempt,
          messages: sent.length,
        });
        return "The view is shown under your answer. Do not repeat its figures or describe its layout.";
      } catch (err) {
        // A half-drawn view is not kept: stopped or broken, it goes. (The chat hides frames once a reply stops.)
        takeBack();
        if (signal?.aborted) throw err;
        emit({ version: "1.0", deleteSurface: { surfaceId } });
        const problem = err instanceof Error ? err.message : "It did not compile.";
        log.warn("view rejected", { ms: Date.now() - started, attempt });
        asks.push(
          new AIMessage(raw || "(nothing)"),
          new HumanMessage(`That did not work: ${problem.slice(0, 400)}. Reply with the whole corrected <a2ui> block.`),
        );
      }
    }
    return "The view could not be drawn. Answer in text, and keep it short.";
  }
}

type Part = { id: string; component: string } & Record<string, unknown>;

const ROOT_FRAME: Part = { id: "root", component: FRAME, of: "view" };

// Only so a frame is about the size of what will replace it: a Grid holds Stats, and the model names parts by what they are.
export function frameKind(id: string, parent: string): FrameKind {
  if (parent === "Grid") return "stat";
  if (/title|head/i.test(id)) return "title";
  if (/note|caption|source/i.test(id)) return "note";
  if (/chart|flow|trend|month|column|over_time|donut|pie|share|sankey|where/i.test(id)) return "chart";
  if (/stat|figure|total|kpi/i.test(id)) return "stat";
  return "list";
}

const childIds = (c: Part) => (Array.isArray(c.children) ? c.children.filter((x): x is string => typeof x === "string") : []);

// Parts in reading order: from each part whose parent is not among them (root first), depth first through its children.
export function readingOrder(batch: Part[]): Part[] {
  const byId = new Map(batch.map((c) => [c.id, c]));
  const hasParent = new Set(batch.flatMap(childIds).filter((id) => byId.has(id)));
  const tops = batch.filter((c) => !hasParent.has(c.id)).sort((a, b) => Number(b.id === "root") - Number(a.id === "root"));
  const out: Part[] = [];
  const seen = new Set<string>();
  const visit = (c: Part) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    out.push(c);
    for (const id of childIds(c)) {
      const child = byId.get(id);
      if (child) visit(child);
    }
  };
  tops.forEach(visit);
  // Anything left (a loop the checks let through) keeps the model's order.
  batch.forEach(visit);
  return out;
}

// Frames for parts not written yet, and building in reading order, follow CopilotKit's A2UI playground
// (github.com/CopilotKit/CopilotKit, examples/showcases/a2ui-playground, MIT).
// Turns the model's messages into the ones the chat gets, all on our surface (already open, with the server's data).
// The model's own data writes are dropped, and so is anything aimed at a second surface. A part that names children
// not written yet goes out with a frame for each, so the layout shows first and fills in as the model writes.
export function rewriter(surfaceId: string, send: Emit) {
  let theirs: string | undefined;
  // The latest version of every part, frames included; root starts as the frame the view opened with.
  const parts = new Map<string, Part>([[ROOT_FRAME.id, ROOT_FRAME]]);
  const framed = new Set<string>([ROOT_FRAME.id]);

  // One part, with a frame for each child not written yet, as one message.
  const sendPart = (c: Part) => {
    const out: Part[] = [c];
    parts.set(c.id, c);
    framed.delete(c.id);
    for (const child of childIds(c)) {
      if (parts.has(child)) continue;
      const frame: Part = { id: child, component: FRAME, of: frameKind(child, c.component) };
      parts.set(child, frame);
      framed.add(child);
      out.push(frame);
    }
    send({ version: "1.0", updateComponents: { surfaceId, components: out } });
  };

  // The model may write children before parents, and the compiler then hands over several parts at once.
  // They go out one per message in reading order (each parent before its children), so the chat can show
  // the build top-down whatever order the model wrote it in.
  const forward = (written: Part[]) => {
    for (const c of readingOrder(written)) sendPart(c);
  };

  return {
    feed(m: UiMessage) {
      const create = m.createSurface as { surfaceId: string; components?: Part[] } | undefined;
      const update = m.updateComponents as { surfaceId: string; components: Part[] } | undefined;
      if (create) {
        if (theirs !== undefined) return;
        theirs = create.surfaceId;
        if (create.components?.length) forward(create.components);
      } else if (update && update.surfaceId === theirs) forward(update.components);
    },
    started: () => theirs !== undefined,
    // Parts named but never written.
    pending: () => [...framed],
    parts: () => [...parts.values()],
  };
}

function trim(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return value.slice(0, MAX_ROWS).map((v) => trim(v, depth + 1));
  if (value && typeof value === "object" && depth < 3) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trim(v, depth + 1)]));
  return value;
}

// What the composer is told about each piece of data: its path, and a couple of rows so it uses the real field names.
export function shapes(data: Record<string, unknown>) {
  const lines: string[] = [];
  const walk = (path: string, v: unknown, depth: number) => {
    if (Array.isArray(v)) lines.push(`- ${path}: list of ${v.length} rows like ${JSON.stringify(v.slice(0, 2)).slice(0, 600)}`);
    else if (v && typeof v === "object" && depth < 2) for (const [k, x] of Object.entries(v)) walk(`${path}/${k}`, x, depth + 1);
    else lines.push(`- ${path}: ${JSON.stringify(v)?.slice(0, 200)}`);
  };
  for (const [k, v] of Object.entries(data)) walk(`$/data/${k}`, v, 0);
  return lines.join("\n");
}

function composerPrompt(data: Record<string, unknown>, snippet: string) {
  return `You draw one view for Moneo, a personal finance app. It shows under the assistant's answer in a chat, 300 to 900 px wide.
Reply with exactly one <a2ui> block and nothing else.

The data is already in the view's data model, put there by the app:
${shapes(data)}

How to write it:
- First line: surface("view"). Then root = ..., then each parent before its children, in reading order, one component per line. The view paints line by line while you write, and every part you name shows as a placeholder until you write it, so write every part you name.
- Name each part by what it is (title, figures, spent_stat, by_category, flow_chart, budgets), never a, b, c. Never put a component call inside another; refer to it by name.
- Bind every figure, amount, date and name to the data with a $/ path. Never type one in yourself, and never assign to a data path ($/x = ...). Titles, labels and notes are your own few words.
- For a list, use BarList, Columns, Meters, Table or Transactions bound to the list. Do not build rows with _template.

What to show:
- Use the component built for the question:
  - headline figures: a Grid of two to four Stats. Give a Stat a spark (its history, from monthly_cash_flow or a category's byMonth) when the trend matters.
  - share of a whole (what spending is made of): Donut, at most six slices.
  - a ranked list longer than six, or a single month's categories: BarList.
  - where money in went: Flow, from money in (total bound to moneyIn) into the categories; what is not spent shows as left over.
  - money in against money out by month: Columns. One or more figures over many months, or a running balance: Trend (area for a single line).
  - comparing categories across months (category_trend): Table with columns like category (text), this month (bar), last month (money), change (delta) and the last months (spark), with total for money columns.
  - budgets: Meters. Particular transactions: Transactions.
- A simple answer gets one Stat or one list. A report (how did the month go, a breakdown, a comparison) gets a Title, a Grid of Stats, and one or two charts or a table that each show something different. Never more than eight parts.
- Show each fact once: never a chart and a table of the same rows, never a Donut and a BarList of the same categories, never a Stat that repeats a bar.
- Columns needs at least three points; with fewer, use Stats.
- You only see two sample rows of each list, so never claim a figure, a trend or a winner in a title or note. Titles name what is shown ("October spending by category"); notes give context you know, like the period or where the figures come from.
- Labels are lower case. Amounts are signed in the data (negative is money out); format money shows them without a sign, which is right for spending. Use signed only for a net figure.
- Name transactions by their description, never only by category.
- No em dashes.

${snippet}`;
}
