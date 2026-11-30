import assert from "node:assert/strict";
import { test } from "node:test";
import { A2uiGenerator, CatalogConfig, ExpressFormatFactory, RendererState } from "@a2ui/agent";
import { MessageProcessor } from "@a2ui/web_core";
import { Catalog } from "@a2ui/web_core/catalog";
import { CHANGES_CATALOG, FRAME, VIEW_CATALOG, type UiMessage, changeApis, changesSurface, frameApi, viewApis } from "./ui/catalog";
import { TurnViews, frameKind, rewriter, shapes } from "./views";

const views = () => new Catalog(VIEW_CATALOG, "1.0", viewApis);

// Compiles Express the way a model reply is read, checked by the same validator the chat uses.
function compile(express: string) {
  const processor = new A2uiGenerator([new CatalogConfig(views())], undefined, new ExpressFormatFactory()).createProcessor({ supportedCatalogIds: [VIEW_CATALOG] });
  const stream = processor.openStream({ state: RendererState.of(new MessageProcessor([views()])) });
  const parts = [...stream.feed(`<a2ui>\n${express}\n</a2ui>`), ...stream.close()];
  return parts.flatMap((p) => (p.type === "a2ui" ? p.a2ui : [])) as unknown as UiMessage[];
}

test("every view component compiles from Express and binds to the data", () => {
  const sent = compile(`surface("v")
root = Stack([title, figures, bars, flow, meters, table, txs, note, trend, donut, sankey, report])
title = Title("October spending", accent="spending")
figures = Grid([spent])
spent = Stat("spent in october", $/data/search_transactions_1/totals/moneyOut, format="money", note="a little less than september", trend="good", spark=$/data/monthly_cash_flow_1, sparkField="moneyOut")
bars = BarList($/data/spending_by_category_1, "name", "spent", hint="count")
flow = Columns($/data/monthly_cash_flow_1, "month", [{field: "moneyIn", name: "in", tone: "in"}, {field: "moneyOut", name: "out", tone: "out"}])
meters = Meters($/data/budget_status_1, "budget", "spent", "limit")
table = Table($/data/spending_by_category_1, [{field: "name", title: "category"}, {field: "spent", title: "spent", format: "money"}])
txs = Transactions($/data/search_transactions_1/transactions, max=5)
note = Note("from your own transactions", tone="label")
trend = Trend($/data/monthly_cash_flow_1, "month", [{field: "moneyOut", name: "spent", tone: "out"}], area=true)
donut = Donut($/data/spending_by_category_1/categories, "name", "spent", centre="spent in october")
sankey = Flow("money in", $/data/spending_by_category_1/categories, "name", "spent", total=$/data/spending_by_category_1/moneyIn)
report = Table($/data/category_trend_1/categories, [{field: "name", title: "category"}, {field: "thisMonth", title: "this month", format: "bar"}, {field: "lastMonth", title: "last month", format: "money"}, {field: "change", title: "change", format: "delta"}, {field: "byMonth", title: "6 months", format: "spark"}], total=true)`);
  const create = sent.find((m) => m.createSurface) as { createSurface: { components: { component: string }[] } } | undefined;
  assert.ok(create, "a surface is created");
  const names = sent.flatMap((m) => ((m.createSurface ?? m.updateComponents) as { components?: { component: string }[] })?.components ?? []).map((c) => c.component);
  for (const api of viewApis) assert.ok(names.includes(api.name), `${api.name} is drawn`);
});

test("a template inside a list of children is rejected before it reaches the chat", () => {
  assert.throws(() =>
    compile(`surface("v")
row = Note($name)
root = Stack([Title("x"), _template($/data/rows, row)])`),
  );
});

type Sent = { id: string; component: string; of?: string };
const partsOf = (m: UiMessage) => ((m.updateComponents as { components: Sent[] } | undefined)?.components ?? []);

test("the chat gets our surface id, never the model's data, and nothing aimed at a second surface", () => {
  const out: UiMessage[] = [];
  const rw = rewriter("view-3", (m) => out.push(m));
  rw.feed({ version: "1.0", createSurface: { surfaceId: "theirs", catalogId: VIEW_CATALOG, components: [{ id: "root", component: "Note", text: "hi" }], dataModel: { fake: "999" } } });
  rw.feed({ version: "1.0", updateDataModel: { surfaceId: "theirs", path: "/data", value: { fake: "999" } } });
  rw.feed({ version: "1.0", updateComponents: { surfaceId: "theirs", components: [{ id: "root", component: "Note", text: "hi again" }] } });
  rw.feed({ version: "1.0", createSurface: { surfaceId: "second", catalogId: VIEW_CATALOG } });
  rw.feed({ version: "1.0", updateComponents: { surfaceId: "second", components: [] } });

  // Our surface is already open, so the model's createSurface becomes an update of it.
  assert.deepEqual(
    out.map((m) => Object.keys(m).find((k) => k !== "version")),
    ["updateComponents", "updateComponents"],
  );
  for (const m of out) assert.equal((m.updateComponents as { surfaceId: string }).surfaceId, "view-3");
  assert.deepEqual(rw.pending(), []);
});

test("parts named but not written yet go out as frames, and the real part takes the frame's id", () => {
  const out: UiMessage[] = [];
  const rw = rewriter("view-1", (m) => out.push(m));
  rw.feed({ version: "1.0", createSurface: { surfaceId: "v", catalogId: VIEW_CATALOG, components: [{ id: "root", component: "Stack", children: ["title", "figures", "flow_chart"] }] } });
  assert.deepEqual(
    partsOf(out[0]).map((c) => [c.id, c.component, c.of]),
    [
      ["root", "Stack", undefined],
      ["title", FRAME, "title"],
      ["figures", FRAME, "stat"],
      ["flow_chart", FRAME, "chart"],
    ],
  );
  rw.feed({ version: "1.0", updateComponents: { surfaceId: "v", components: [{ id: "figures", component: "Grid", children: ["spent"] }] } });
  assert.deepEqual(
    partsOf(out[1]).map((c) => [c.id, c.component, c.of]),
    [
      ["figures", "Grid", undefined],
      ["spent", FRAME, "stat"],
    ],
  );
  assert.deepEqual(rw.pending().sort(), ["flow_chart", "spent", "title"]);
  // What is kept is one version of each part.
  assert.equal(rw.parts().filter((c) => c.id === "figures").length, 1);
});

test("the chat draws the whole build, frames swapped for real parts, without an error", () => {
  const chat = new MessageProcessor([new Catalog(VIEW_CATALOG, "1.0", [...viewApis, frameApi])]);
  const out: UiMessage[] = [
    { version: "1.0", createSurface: { surfaceId: "view-1", catalogId: VIEW_CATALOG, components: [{ id: "root", component: FRAME, of: "view" }], dataModel: { data: { x: { in: "10.00" } } } } },
  ];
  const rw = rewriter("view-1", (m) => out.push(m));
  for (const m of compile(`surface("v")
root = Stack([title, figures])
title = Title("Money in")
figures = Grid([in_stat])
in_stat = Stat("in", $/data/x/in)`))
    rw.feed(m);
  assert.deepEqual(rw.pending(), []);
  for (const m of out) assert.deepEqual(chat.processMessagesWithErrors([m]), []);
  const types = ["root", "title", "figures", "in_stat"].map((id) => chat.getSurface("view-1")?.componentsModel.get(id)?.type);
  assert.deepEqual(types, ["Stack", "Title", "Grid", "Stat"]);
});

test("a batch written children first still goes out parent first, one part per message", () => {
  const out: UiMessage[] = [];
  const rw = rewriter("view-1", (m) => out.push(m));
  // What Gemini sent at minimal thinking: the leaves first, root last, all in one compiler batch.
  rw.feed({
    version: "1.0",
    createSurface: {
      surfaceId: "v",
      catalogId: VIEW_CATALOG,
      components: [
        { id: "spent_stat", component: "Stat", label: "spent", value: { "@path": "/data/x/out" } },
        { id: "stats_grid", component: "Grid", children: ["spent_stat"] },
        { id: "title", component: "Title", text: "This month" },
        { id: "root", component: "Stack", children: ["title", "stats_grid"] },
      ],
    },
  });
  assert.deepEqual(
    out.map((m) => partsOf(m).map((c) => `${c.id}:${c.component}`)),
    [["root:Stack", "title:Frame", "stats_grid:Frame"], ["title:Title"], ["stats_grid:Grid", "spent_stat:Frame"], ["spent_stat:Stat"]],
  );
  assert.deepEqual(rw.pending(), []);
});

test("frames are sized by what the part will likely be", () => {
  assert.equal(frameKind("anything", "Grid"), "stat");
  assert.equal(frameKind("monthly_chart", "Stack"), "chart");
  assert.equal(frameKind("by_category", "Stack"), "list");
});

test("each tool result gets its own key, rows are capped, and unknown keys are refused", async () => {
  const turn = new TurnViews();
  assert.equal(turn.add("spending_by_category", [{ name: "Rent" }]), "spending_by_category_1");
  assert.equal(turn.add("spending_by_category", Array.from({ length: 500 }, (_, i) => ({ i }))), "spending_by_category_2");
  assert.match(shapes({ k: { totals: { moneyOut: "-5.00" }, transactions: [{ description: "Tea" }] } }), /\$\/data\/k\/totals\/moneyOut: "-5\.00"[\s\S]*\$\/data\/k\/transactions: list of 1 rows/);
  const said = await turn.draw("anything", ["nope_1"], () => assert.fail("nothing is sent"));
  assert.match(said, /Unknown view_data: nope_1/);
  assert.equal(turn.messages.length, 0);
});

test("the suggested-changes card passes the chat's own checks", () => {
  const chat = new MessageProcessor([new Catalog(CHANGES_CATALOG, "1.0", changeApis)]);
  const errors = chat.processMessagesWithErrors(
    changesSurface(
      [{ id: "c1", kind: "add_transaction", status: "pending", after: { description: "Tea", amount: "-120.00", date: "2026-11-01", account: "Wallet", category: null, note: null } }],
      "live",
    ),
  );
  assert.deepEqual(errors, []);
  assert.ok(chat.getSurface("changes"));
});
