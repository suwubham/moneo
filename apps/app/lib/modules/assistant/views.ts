import "server-only";
import { A2uiGenerator, CatalogConfig, ExpressFormatFactory, RendererState } from "@a2ui/agent";
import { MessageProcessor } from "@a2ui/web_core";
import { Catalog } from "@a2ui/web_core/catalog";
import { AIMessage, type BaseMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";
import { log } from "@/lib/core/log";
import { chatModel } from "@/lib/modules/ai/model";
import { visibleText } from "@/lib/modules/ai/text";
import { type UiMessage, VIEW_CATALOG, setData, viewApis } from "./ui/catalog";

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
      let raw = "";
      try {
        // Checked against the same catalog the chat draws with, so a bad block fails here and never reaches the screen.
        const mirror = new MessageProcessor([catalog()]);
        const stream = processor.openStream({
          state: RendererState.of(mirror),
        });
        const rewrite = rewriter(surfaceId, data, send);
        const replies = await chatModel().stream(asks, {
          signal,
          tags: ["langsmith:nostream"],
        });
        for await (const chunk of replies) {
          const text = visibleText(chunk.content);
          raw += text;
          for (const part of stream.feed(text)) if (part.type === "a2ui") part.a2ui.forEach((m) => rewrite(m as unknown as UiMessage));
        }
        for (const part of stream.close()) if (part.type === "a2ui") part.a2ui.forEach((m) => rewrite(m as unknown as UiMessage));
        if (!sent.length) throw new Error("No view was written. Reply with one <a2ui> block.");
        log.info("view drawn", {
          ms: Date.now() - started,
          attempt,
          messages: sent.length,
        });
        return "The view is shown under your answer. Do not repeat its figures or describe its layout.";
      } catch (err) {
        if (signal?.aborted) throw err;
        // Take back whatever part of this view already showed.
        if (sent.length) {
          this.messages = this.messages.filter((m) => !sent.includes(m));
          emit({ version: "1.0", deleteSurface: { surfaceId } });
        }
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

// Turns the model's messages into the ones the chat gets: our surface id, and the data put in by the server.
// The model's own data writes are dropped, and so is anything aimed at a second surface.
export function rewriter(surfaceId: string, data: Record<string, unknown>, send: Emit) {
  let theirs: string | undefined;
  return (m: UiMessage) => {
    const create = m.createSurface as { surfaceId: string; catalogId: string; components?: unknown[] } | undefined;
    const update = m.updateComponents as { surfaceId: string; components: unknown[] } | undefined;
    if (create) {
      if (theirs !== undefined) return;
      theirs = create.surfaceId;
      send({
        version: "1.0",
        createSurface: {
          surfaceId,
          catalogId: create.catalogId,
          ...(create.components && { components: create.components }),
        },
      });
      send(setData(surfaceId, "/", { data }));
    } else if (update && update.surfaceId === theirs) {
      send({
        version: "1.0",
        updateComponents: { surfaceId, components: update.components },
      });
    }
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
  return `You draw one small view for Moneo, a personal finance app. It shows under the assistant's answer in a chat, 300 to 750 px wide.
Reply with exactly one <a2ui> block and nothing else.

The data is already in the view's data model, put there by the app:
${shapes(data)}

Rules:
- Bind every figure, amount, date and name to the data with a $/ path. Never type one in yourself, and never assign to a data path ($/x = ...). Titles, labels and notes are your own few words.
- Writing order: surface("view") first, then root = ..., then each parent before its children, one component per line. The view draws as you write.
- For a list, use BarList, Columns, Meters, Table or Transactions bound to the list. Do not build rows with _template.
- Keep it small. A simple answer gets one Stat or one list. A bigger question gets a Title, a Grid of two or three Stats, and one chart or list.
- Labels are lower case. Amounts are signed in the data (negative is money out); format money shows them without a sign, which is right for spending. Use signed only for a net figure.
- Name transactions by their description, never only by category.

${snippet}`;
}
