// What the assistant's views may be made of (A2UI v1.0). Shared by the server, which builds the model's
// prompt and checks every message against it, and the chat, which draws each component with our own React.
// No server or React code here. A2UI is built on zod 3, so these schemas use the `zod3` alias, not the app's zod.
import { z } from "zod3";
import { ChildListSchema, DynamicStringSchema, DynamicValueSchema } from "@a2ui/web_core/v1_0";
import type { ChangeView } from "../change-view";

export const VIEW_CATALOG = "https://moneo.app/a2ui/views/v1";
export const CHANGES_CATALOG = "https://moneo.app/a2ui/changes/v1";

// One A2UI message. Loose on purpose: the processor that applies it does the checking.
export type UiMessage = { version: "1.0" } & Record<string, unknown>;

export const formats = ["money", "signed", "count", "percent", "text"] as const;
export type Format = (typeof formats)[number];
export const columnFormats = [...formats, "delta", "bar", "spark"] as const;
export type ColumnFormat = (typeof columnFormats)[number];

const format = z
  .enum(formats)
  .optional()
  .describe("How to show the figure: money (whole units, no sign; the default), signed (money with + or -), count, percent (a 0-1 ratio), text (as it is).");
const field = (what: string) =>
  z
    .string()
    .regex(/^[A-Za-z_]\w{0,40}$/)
    .describe(`Name of the field in each row ${what}.`);
const rows = DynamicValueSchema.describe("Bind to a list in the data, like $/data/spending_by_category_1.");
const max = z.number().int().min(1).max(12).optional().describe("Most rows to show; the rest are summed into Other where that makes sense. Default 8.");

export const viewApis = [
  {
    name: "Stack",
    schema: z
      .object({
        children: ChildListSchema.describe("The pieces of the view, top to bottom."),
      })
      .strict(),
  },
  {
    name: "Grid",
    schema: z
      .object({
        children: ChildListSchema.describe("Two to four Stat cards that sit side by side and wrap on phones."),
      })
      .strict(),
  },
  {
    name: "Title",
    schema: z
      .object({
        text: DynamicStringSchema.describe("A short heading in sentence case."),
        accent: z.string().max(30).optional().describe("One word from the heading to set in the italic accent font."),
      })
      .strict(),
  },
  {
    name: "Note",
    schema: z
      .object({
        text: DynamicStringSchema.describe("One short line."),
        tone: z.enum(["soft", "label"]).optional().describe("soft: muted text (the default). label: a small lower-case caption."),
      })
      .strict(),
  },
  {
    name: "Stat",
    schema: z
      .object({
        label: DynamicStringSchema.describe("Lower-case caption, like 'spent in october'."),
        value: DynamicValueSchema.describe("Bind to one figure in the data."),
        format,
        note: DynamicStringSchema.optional().describe("One line of context under the figure."),
        trend: z.enum(["good", "watch"]).optional().describe("Colours the note: good for a welcome change, watch for one to keep an eye on."),
        spark: DynamicValueSchema.optional().describe("A small line of this figure's history under it: bind to a list over time, oldest first (like $/data/monthly_cash_flow_1), or to a list of numbers."),
        sparkField: field("of each spark row to draw, like moneyOut; leave out when spark is a list of numbers").optional(),
      })
      .strict(),
  },
  {
    name: "BarList",
    schema: z
      .object({
        rows,
        label: field("to name each bar by"),
        value: field("that sets the bar's length"),
        hint: field("shown small under the name, like a count").optional(),
        tone: z.enum(["in", "out", "neutral"]).optional().describe("Bar colour: out for spending, in for money in, neutral for anything else."),
        format,
        max,
      })
      .strict(),
  },
  {
    name: "Columns",
    schema: z
      .object({
        rows: DynamicValueSchema.describe("Bind to a list over time, oldest first, like $/data/monthly_cash_flow_1."),
        label: field("for the label under each column, like month"),
        series: z
          .array(
            z
              .object({
                field: field("for this series"),
                name: z.string().max(30).describe("Lower-case legend name."),
                tone: z.enum(["in", "out", "neutral"]).describe("in for money in, out for money out or spending, neutral otherwise."),
              })
              .strict(),
          )
          .min(1)
          .max(2),
        format,
      })
      .strict(),
  },
  {
    name: "Meters",
    schema: z
      .object({
        rows,
        label: field("to name each meter by"),
        value: field("for the amount used"),
        limit: field("for the limit"),
        format,
      })
      .strict(),
  },
  {
    name: "Table",
    schema: z
      .object({
        rows,
        columns: z
          .array(
            z
              .object({
                field: field("for this column"),
                title: z.string().max(30),
                format: z
                  .enum(columnFormats)
                  .optional()
                  .describe(
                    "money, signed, count, percent, text (as for other figures); delta: a ratio of change shown as +12% or -8%, coloured; bar: money with a small bar against the column's largest; spark: a list of numbers drawn as a small line.",
                  ),
                good: z.enum(["up", "down"]).optional().describe("For delta: which way is welcome. Spending going down is good (the default); income going up is good."),
              })
              .strict(),
          )
          .min(1)
          .max(5),
        total: z.boolean().optional().describe("Add a total row summing the money columns."),
        max,
      })
      .strict(),
  },
  {
    name: "Trend",
    schema: z
      .object({
        rows: DynamicValueSchema.describe("Bind to a list over time, oldest first, like $/data/monthly_cash_flow_1."),
        label: field("for the label along the bottom, like month"),
        series: z
          .array(
            z
              .object({
                field: field("for this line"),
                name: z.string().max(30).describe("Lower-case legend name."),
                tone: z.enum(["in", "out", "neutral"]).describe("in for money in, out for money out or spending, neutral otherwise."),
              })
              .strict(),
          )
          .min(1)
          .max(3),
        area: z.boolean().optional().describe("Fill under a single line, for a running total or a balance."),
        format,
      })
      .strict(),
  },
  {
    name: "Donut",
    schema: z
      .object({
        rows: DynamicValueSchema.describe("Bind to a list of parts of one whole, like $/data/spending_by_category_1/categories."),
        label: field("to name each slice by"),
        value: field("that sets each slice's size"),
        centre: z.string().max(24).optional().describe("Lower-case caption under the total in the middle, like 'spent in october'."),
        max: z.number().int().min(2).max(8).optional().describe("Most slices; the rest are summed into Other. Default 6."),
        format,
      })
      .strict(),
  },
  {
    name: "Flow",
    schema: z
      .object({
        from: z.string().max(24).describe("Lower-case name of where the money comes from, like 'money in'."),
        rows: DynamicValueSchema.describe("Bind to the list it splits into, like $/data/spending_by_category_1/categories."),
        label: field("to name each part by"),
        value: field("for each part's amount"),
        total: DynamicValueSchema.optional().describe("Bind to the money in for the same dates, like $/data/spending_by_category_1/moneyIn. What is not spent shows as 'left over'."),
        max: z.number().int().min(2).max(10).optional().describe("Most parts; the rest are summed into Other. Default 7."),
      })
      .strict(),
  },
  {
    name: "Transactions",
    schema: z
      .object({
        rows: DynamicValueSchema.describe("Bind to a list of transactions from search_transactions, like $/data/search_transactions_1/transactions."),
        max,
      })
      .strict(),
  },
] as const;

// A stand-in for a part the model has named but not written yet. The server sends it, never the model: it is
// left out of `viewApis` (so out of the prompt and the server's checks) and only the chat's catalog draws it.
// The real component later arrives under the same id and takes its place.
export const FRAME = "Frame";
export const frameKinds = ["view", "title", "note", "stat", "chart", "list"] as const;
export type FrameKind = (typeof frameKinds)[number];
export const frameApi = {
  name: FRAME,
  schema: z
    .object({
      of: z.enum(frameKinds).optional(),
    })
    .strict(),
} as const;

export const changeApis = [
  {
    name: "Changes",
    schema: z
      .object({
        changes: DynamicValueSchema,
        state: DynamicValueSchema,
        busy: DynamicValueSchema,
        errors: DynamicValueSchema,
      })
      .strict(),
  },
] as const;

export type ViewComponent = (typeof viewApis)[number]["name"];

// What the Changes component reads. `state`: live while the reply streams, ready once it is stored, lost if it stopped first.
export type ChangesState = "live" | "ready" | "lost";
export type ChangesData = {
  changes: ChangeView[];
  state: ChangesState;
  busy: string[];
  errors: Record<string, string>;
};

export const CHANGES_SURFACE = "changes";

// The suggested changes are drawn by the server, never by the model: the card is the only way to write.
export function changesSurface(changes: ChangeView[], state: ChangesState): UiMessage[] {
  const dataModel: ChangesData = { changes, state, busy: [], errors: {} };
  return [
    {
      version: "1.0",
      createSurface: {
        surfaceId: CHANGES_SURFACE,
        catalogId: CHANGES_CATALOG,
        components: [
          {
            id: "root",
            component: "Changes",
            changes: { "@path": "/changes" },
            state: { "@path": "/state" },
            busy: { "@path": "/busy" },
            errors: { "@path": "/errors" },
          },
        ],
        dataModel,
      },
    },
  ];
}

export function setData(surfaceId: string, path: string, value: unknown): UiMessage {
  return { version: "1.0", updateDataModel: { surfaceId, path, value } };
}
