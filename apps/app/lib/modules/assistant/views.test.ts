import assert from "node:assert/strict";
import { test } from "node:test";
import { A2uiGenerator, CatalogConfig, ExpressFormatFactory, RendererState } from "@a2ui/agent";
import { MessageProcessor } from "@a2ui/web_core";
import { Catalog } from "@a2ui/web_core/catalog";
import { CHANGES_CATALOG, VIEW_CATALOG, type UiMessage, changeApis, changesSurface, viewApis } from "./ui/catalog";
import { TurnViews, rewriter, shapes } from "./views";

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
root = Stack([title, figures, bars, flow, meters, table, txs, note])
title = Title("October spending", accent="spending")
figures = Grid([spent])
spent = Stat("spent in october", $/data/search_transactions_1/totals/moneyOut, format="money", note="a little less than september", trend="good")
bars = BarList($/data/spending_by_category_1, "name", "spent", hint="count")
flow = Columns($/data/monthly_cash_flow_1, "month", [{field: "moneyIn", name: "in", tone: "in"}, {field: "moneyOut", name: "out", tone: "out"}])
meters = Meters($/data/budget_status_1, "budget", "spent", "limit")
table = Table($/data/spending_by_category_1, [{field: "name", title: "category"}, {field: "spent", title: "spent", format: "money"}])
txs = Transactions($/data/search_transactions_1/transactions, max=5)
note = Note("from your own transactions", tone="label")`);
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

test("the chat gets our surface id and the server's data, never the model's", () => {
  const out: UiMessage[] = [];
  const send = rewriter("view-3", { spending_1: [{ name: "Rent", spent: "-18000.00" }] }, (m) => out.push(m));
  send({ version: "1.0", createSurface: { surfaceId: "theirs", catalogId: VIEW_CATALOG, components: [{ id: "root", component: "Note", text: "hi" }], dataModel: { fake: "999" } } });
  send({ version: "1.0", updateDataModel: { surfaceId: "theirs", path: "/data", value: { fake: "999" } } });
  send({ version: "1.0", updateComponents: { surfaceId: "theirs", components: [{ id: "root", component: "Note", text: "hi again" }] } });
  send({ version: "1.0", createSurface: { surfaceId: "second", catalogId: VIEW_CATALOG } });
  send({ version: "1.0", updateComponents: { surfaceId: "second", components: [] } });

  assert.deepEqual(
    out.map((m) => Object.keys(m).find((k) => k !== "version")),
    ["createSurface", "updateDataModel", "updateComponents"],
  );
  assert.equal((out[0].createSurface as { surfaceId: string }).surfaceId, "view-3");
  assert.equal((out[0].createSurface as { dataModel?: unknown }).dataModel, undefined);
  assert.deepEqual(out[1].updateDataModel, { surfaceId: "view-3", path: "/", value: { data: { spending_1: [{ name: "Rent", spent: "-18000.00" }] } } });
  assert.equal((out[2].updateComponents as { surfaceId: string }).surfaceId, "view-3");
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
