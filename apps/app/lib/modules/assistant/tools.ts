import "server-only";
import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { currentMonth, isMonthKey, monthOf, todayIso } from "@/lib/core/dates";
import { getAccounts } from "@/lib/modules/accounts/service";
import { getBudgetProgress, statusOf } from "@/lib/modules/budgets/service";
import { getCategories } from "@/lib/modules/categories/service";
import { getCategoryTrend, getFlowTotals, getMonthlyFlow, getSpendingByCategory } from "@/lib/modules/reports/service";
import { getTotals, getTransactions } from "@/lib/modules/transactions/service";
import { repeatLabel } from "@/lib/modules/schedules/repeat";
import { repeatUnits, scheduleKinds } from "@/lib/modules/schedules/schema";
import { getDueSchedules, getSchedules } from "@/lib/modules/schedules/service";
import { log } from "@/lib/core/log";
import { SANDBOX_ROWS, type TurnSandbox, sandboxTransactions } from "@/lib/modules/files/service";
import { accountKinds } from "@/lib/modules/accounts/constants";
import {
  type TurnChanges,
  suggestAccount,
  suggestAccountDelete,
  suggestNewTransactions,
  suggestTransactionDeletes,
  suggestSchedules,
  suggestTransactionEdits,
  suggestTransfers,
} from "./changes";
import type { Emit, TurnViews } from "./views";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Date as YYYY-MM-DD");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const monthKey = z.string().regex(/^\d{4}-\d{2}$/).describe("Month as YYYY-MM");

const sandboxFail = "The sandbox did not work just now. Try once more; if it fails again, answer without the file.";

// Every tool closes over the signed-in user's id. The model never chooses whose data it reads.
// With `views`, each data tool keeps what it found for show_view, and says under which view_data key.
// With a sandbox for this turn, the data tools can also save their full result into it for make_files.
// With `changes`, the suggest_* tools are added. They write nothing: each suggestion becomes a card the person saves or skips.
export function financeTools(userId: string, box?: TurnSandbox, changes?: TurnChanges, views?: TurnViews) {
  const keep = (source: string, value: unknown) => {
    const key = views?.add(source, value);
    return key ? { view_data: key } : {};
  };

  const save = box
    ? {
        save_to_sandbox: z
          .boolean()
          .optional()
          .describe("Set true only when make_files must work this data out further or turn it into a download. The data is saved to the sandbox and you get a short summary instead of the rows. A view does not need it."),
      }
    : {};

  // The flag is only in the schema when there is a sandbox, so the parsed input may not carry it.
  const wantsSave = (a: object) => Boolean(box) && (a as { save_to_sandbox?: boolean }).save_to_sandbox === true;

  async function saved(tool: string, args: Record<string, unknown>, rows: unknown, count: number, signal?: AbortSignal, extra?: object) {
    const asked = { ...args };
    delete asked.save_to_sandbox;
    try {
      const path = await box!.save(tool, asked, rows, count, signal);
      // A couple of rows so the script uses the real field names.
      const sample = Array.isArray(rows) ? rows.slice(0, 2) : rows;
      return JSON.stringify({ saved: path, rows: count, sample, ...extra });
    } catch (err) {
      if (signal?.aborted) throw err;
      log.error("sandbox save failed", { tool }, err);
      return JSON.stringify({ error: sandboxFail });
    }
  }

  const listAccounts = tool(
    async () => {
      const rows = await getAccounts(userId);
      return JSON.stringify(
        rows.map((a) => ({ id: a.id, name: a.name, kind: a.kind, balance: a.balance, archived: Boolean(a.archivedAt), transactions: a.count })),
      );
    },
    {
      name: "list_accounts",
      description: "List the user's accounts with their current balance. Credit cards and loans hold money owed: a negative balance is the amount owed, and it is not money the user has. Card payments are transfers, not spending.",
      schema: z.object({}),
    },
  );

  const listCategories = tool(
    async () => {
      const rows = await getCategories(userId);
      return JSON.stringify(rows.map((c) => ({ id: c.id, name: c.name, kind: c.kind })));
    },
    {
      name: "list_categories",
      description: "List the user's spending and income categories with their ids. Use the ids to filter other tools.",
      schema: z.object({}),
    },
  );

  const searchTransactions = tool(
    async (a, config) => {
      const category = a.category_id === "none" || (a.category_id && uuid.test(a.category_id)) ? a.category_id : undefined;
      if (a.category_id && !category) return JSON.stringify({ error: "Unknown category_id. Call list_categories for valid ids." });
      const filter = {
        from: a.from,
        to: a.to,
        accountId: a.account_id,
        categoryId: category,
        q: a.text,
        direction: a.direction,
        minAbs: a.min_amount,
        maxAbs: a.max_amount,
      };
      // A view gets the same rows without their ids.
      const forView = (rows: Awaited<ReturnType<typeof getTransactions>>, sum: unknown) =>
        keep("search_transactions", {
          totals: sum,
          transactions: rows.map((t) => ({
            date: t.occurredOn,
            description: t.description,
            amount: t.amount,
            account: t.accountName,
            category: t.categoryName ?? "Uncategorised",
            note: t.note ?? undefined,
          })),
        });
      if (wantsSave(a)) {
        const [rows, sum] = await Promise.all([getTransactions(userId, filter, { limit: SANDBOX_ROWS, offset: 0 }), getTotals(userId, filter)]);
        return saved("search_transactions", a, sandboxTransactions(rows), rows.length, config?.signal, {
          totals: sum,
          capped: rows.length === SANDBOX_ROWS || undefined,
          ...forView(rows, sum),
        });
      }
      const [rows, sum] = await Promise.all([
        getTransactions(userId, filter, { limit: a.limit ?? 30, offset: 0 }),
        getTotals(userId, filter),
      ]);
      return JSON.stringify({
        ...forView(rows, sum),
        totals: sum,
        shown: rows.length,
        transactions: rows.map((t) => ({
          id: t.id,
          date: t.occurredOn,
          description: t.description,
          amount: t.amount,
          account: t.accountName,
          category: t.categoryName ?? "Uncategorised",
          budget: t.budgetName ?? undefined,
          note: t.note ?? undefined,
          transfer: t.transferId ? true : undefined,
        })),
      });
    },
    {
      name: "search_transactions",
      description:
        "Find transactions with optional filters. Amounts are signed: negative is money out, positive is money in. " +
        "Returns totals (count, moneyIn, moneyOut) for ALL matches plus up to `limit` newest rows. " +
        "`to` is exclusive, so a whole month is from=YYYY-MM-01 to=first day of next month.",
      schema: z.object({
        from: day.optional(),
        to: day.optional(),
        account_id: z.uuid().optional(),
        // Gemini on Vertex rejects union schemas, so "none" is a plain string checked below.
        category_id: z.string().optional().describe("Category id from list_categories, or 'none' for uncategorised"),
        text: z.string().max(80).optional().describe("Words to match in the description"),
        direction: z.enum(["in", "out"]).optional(),
        min_amount: z.number().nonnegative().optional().describe("Minimum absolute amount"),
        max_amount: z.number().nonnegative().optional().describe("Maximum absolute amount"),
        limit: z.number().int().min(1).max(100).optional(),
        ...save,
      }),
    },
  );

  const spendingByCategory = tool(
    async (a, config) => {
      const range = { start: a.from, end: a.to };
      const [rows, totals] = await Promise.all([getSpendingByCategory(userId, range), getFlowTotals(userId, range)]);
      // The view also gets money in for the same dates, so it can show where it went.
      const view = keep("spending_by_category", { categories: rows.map(({ name, spent, count }) => ({ name, spent, count })), ...totals });
      if (wantsSave(a)) return saved("spending_by_category", a, rows, rows.length, config?.signal, { ...view, totals });
      return JSON.stringify({ ...view, rows, totals });
    },
    {
      name: "spending_by_category",
      description: "Total money out per category between two dates (`to` exclusive), biggest first, with money in and out over the same dates.",
      schema: z.object({ from: day, to: day, ...save }),
    },
  );

  const cashFlow = tool(
    async (a, config) => {
      const month = a.month && isMonthKey(a.month) ? monthOf(a.month) : currentMonth();
      const rows = await getMonthlyFlow(userId, month, a.months ?? 6);
      const view = keep("monthly_cash_flow", rows);
      if (wantsSave(a)) return saved("monthly_cash_flow", a, rows, rows.length, config?.signal, view);
      return JSON.stringify({ ...view, rows });
    },
    {
      name: "monthly_cash_flow",
      description: "Money in and money out per month, for the `months` months ending with `month` (default: this month).",
      schema: z.object({ month: monthKey.optional(), months: z.number().int().min(1).max(24).optional(), ...save }),
    },
  );

  const categoryTrend = tool(
    async (a) => {
      const month = a.month && isMonthKey(a.month) ? monthOf(a.month) : currentMonth();
      const trend = await getCategoryTrend(userId, month, a.months ?? 6);
      const view = keep("category_trend", trend);
      return JSON.stringify({ ...view, ...trend });
    },
    {
      name: "category_trend",
      description:
        "Spending per category month by month, for the `months` months ending with `month` (default: this month, which may still be running). " +
        "Each category has its total, monthly average, this month, last month, the change between them (a ratio: 0.25 is 25% more) and byMonth for a sparkline. " +
        "Use it to compare categories over time or to report how spending is moving.",
      schema: z.object({ month: monthKey.optional(), months: z.number().int().min(2).max(12).optional() }),
    },
  );

  const budgetStatus = tool(
    async (a, config) => {
      const month = a.month && isMonthKey(a.month) ? monthOf(a.month) : currentMonth();
      const rows = (await getBudgetProgress(userId, month)).map((b) => {
        const { ratio, status } = statusOf(b);
        return { id: b.id, budget: b.name, kind: b.kind, limit: b.amount, spent: b.spent, used: `${Math.round(ratio * 100)}%`, status };
      });
      // The view gets the budgets without ids.
      const view = keep(
        "budget_status",
        rows.map((b) => ({ budget: b.budget, kind: b.kind, limit: b.limit, spent: b.spent, used: b.used, status: b.status })),
      );
      if (wantsSave(a)) return saved("budget_status", a, rows, rows.length, config?.signal, view);
      return JSON.stringify({ ...view, rows });
    },
    {
      name: "budget_status",
      description: "Monthly budgets with how much has been spent against each one for a month (default: this month). kind is category (one spending category), total (all spending) or picked (only transactions the person added to it). Use the id of a picked budget as budget_id when suggesting transactions.",
      schema: z.object({ month: monthKey.optional(), ...save }),
    },
  );

  const listScheduled = tool(
    async (a) => {
      const today = todayIso();
      const rows = a.due_within_days != null ? await getDueSchedules(userId, today, a.due_within_days) : await getSchedules(userId);
      const out = rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        description: r.description,
        amount: r.amount,
        account: r.accountName,
        to_account: r.toAccountName ?? undefined,
        category: r.categoryName ?? undefined,
        repeats: repeatLabel(r.every, r.unit),
        next_date: r.nextOn,
        late: r.nextOn && r.nextOn < today ? true : undefined,
        payments_left: r.remaining ?? undefined,
        end_date: r.endOn ?? undefined,
        maybe_already_saved: "maybeSaved" in r && r.maybeSaved ? r.maybeSaved : undefined,
      }));
      const view = keep("list_scheduled", out.map(({ id, ...rest }) => (void id, rest)));
      return JSON.stringify({ ...view, today, scheduled: out });
    },
    {
      name: "list_scheduled",
      description:
        "The person's scheduled payments: bills, salary, subscriptions and regular transfers, with how often they repeat and their next date. " +
        "kind is out (money out), in (money in) or transfer; amounts are positive. next_date null means it has ended. " +
        "With due_within_days, only payments due by then, late ones included, oldest first; maybe_already_saved names a transaction that may already be this payment. " +
        "A schedule adds nothing by itself: the person taps add on each due payment on their overview.",
      schema: z.object({ due_within_days: z.number().int().min(0).max(366).optional().describe("Only payments due within this many days from today, e.g. 7 for this week") }),
    },
  );

  const reads = [listAccounts, listCategories, searchTransactions, spendingByCategory, cashFlow, categoryTrend, budgetStatus, listScheduled];
  const tools = [...reads, ...(changes ? changeTools(userId, changes) : []), ...(views ? [viewTool(views)] : [])];
  if (!box) return tools;

  const makeFiles = tool(
    async (a, config) => {
      try {
        const run = await box.run(a.code, config?.signal);
        if (run.view === undefined) return run.text;
        const key = views?.add("script", run.view);
        return `${run.text}\n${key ? `out/view.json is kept as view_data ${key}.` : "out/view.json was not kept: too much data in this answer already."}`;
      } catch (err) {
        if (config?.signal?.aborted) throw err;
        log.error("sandbox run failed", undefined, err);
        return sandboxFail;
      }
    },
    {
      name: "make_files",
      description: MAKE_FILES,
      schema: z.object({ code: z.string().min(1).max(20_000).describe("A complete Python 3.13 script") }),
    },
  );

  return [...tools, makeFiles];
}

// Draws a view under the answer from data the other tools found. It reads only this turn's view_data and writes nothing.
function viewTool(views: TurnViews) {
  return tool(
    async (a, config) => {
      // LangGraph hands each tool a writer; what it writes goes straight to the chat as the view is drawn.
      const writer = (config as { writer?: ((chunk: unknown) => void) | null }).writer;
      const emit: Emit = (message) => writer?.({ ui: message });
      return views.draw(a.brief, a.data, emit, config?.signal);
    },
    {
      name: "show_view",
      description:
        "Show a small view under your answer (figures, a ranked list, a chart over time, budget meters, a table or a list of transactions), drawn from data the other tools already found. " +
        "Pass the view_data keys from those tool results and a short brief of what to show. Call it once per answer, after the data tools.",
      schema: z.object({
        brief: z.string().min(1).max(600).describe("What the view should show and stress, in a sentence or two, e.g. 'October spending by category, biggest first, with the total'."),
        data: z.array(z.string().max(60)).min(1).max(4).describe("view_data keys from earlier tool results in this answer"),
      }),
    },
  );
}

const SUGGEST = " Nothing is saved: the person sees a card under your reply and taps Save or Skip on each one.";
const amountText = z.string().max(20).describe("Positive amount, digits and a dot only, e.g. 1250.50");
const accountKind = z.enum(accountKinds).describe("checking, savings, credit (a credit card), cash, investment or loan");

function changeTools(userId: string, changes: TurnChanges) {
  const addTransactions = tool(async (a) => JSON.stringify(await suggestNewTransactions(userId, changes, a.transactions)), {
    name: "suggest_new_transactions",
    description:
      "Suggest new transactions to add." +
      SUGGEST +
      " Returns problems to fix and maybe_already_saved: rows already in the account with the same amount within 3 days. Tell the person about those.",
    schema: z.object({
      transactions: z
        .array(
          z.object({
            account_id: z.string().describe("Account id from list_accounts"),
            direction: z.enum(["in", "out"]).describe("out = money spent, paid or withdrawn (a debit); in = money received (a credit)"),
            amount: amountText,
            date: day,
            description: z.string().max(140).describe("Short payee or merchant name, the way the person would write it"),
            category_id: z.string().optional().describe("Category id from list_categories that fits; leave out if unsure"),
            budget_id: z.string().optional().describe("Id of a budget with kind 'picked' from budget_status, only when the person names one"),
            note: z.string().max(500).optional(),
          }),
        )
        .min(1)
        .max(40),
    }),
  });

  const addTransfers = tool(async (a) => JSON.stringify(await suggestTransfers(userId, changes, a.transfers)), {
    name: "suggest_transfers",
    description:
      "Suggest moving money between two of the person's own accounts: paying off a credit card, topping up savings, withdrawing cash. " +
      "Use this, not suggest_new_transactions, when both sides are their accounts: a transfer is not spending or income." +
      SUGGEST +
      " Returns problems to fix and maybe_already_saved: rows already in either account for that amount within 3 days. Tell the person about those.",
    schema: z.object({
      transfers: z
        .array(
          z.object({
            from_account_id: z.string().describe("Account id from list_accounts the money leaves"),
            to_account_id: z.string().describe("Account id from list_accounts the money arrives in; a different account"),
            amount: amountText,
            date: day,
            description: z.string().max(140).describe("Short name the way the person would write it, e.g. 'Card payment' or 'To savings'"),
            note: z.string().max(500).optional(),
          }),
        )
        .min(1)
        .max(40),
    }),
  });

  const addSchedules = tool(async (a) => JSON.stringify(await suggestSchedules(userId, changes, a.schedules)), {
    name: "suggest_schedules",
    description:
      "Suggest payments that repeat: rent, a salary, a subscription, a loan or card payment, a monthly move to savings. " +
      "A saved schedule adds nothing by itself; each payment shows as due and the person taps add. Check list_scheduled first so you do not suggest one they have." +
      SUGGEST,
    schema: z.object({
      schedules: z
        .array(
          z.object({
            kind: z.enum(scheduleKinds).describe("out = money out (a bill, rent); in = money in (salary); transfer = between two of their own accounts"),
            account_id: z.string().describe("Account id from list_accounts the money leaves (out, transfer) or arrives in (in)"),
            to_account_id: z.string().optional().describe("For a transfer only: the account id it goes to"),
            category_id: z.string().optional().describe("Category id from list_categories (expense for out, income for in); leave out for a transfer or if unsure"),
            amount: amountText,
            description: z.string().max(140).describe("Short name the way the person would write it, e.g. 'Rent' or 'Netflix'"),
            note: z.string().max(500).optional(),
            every: z.number().int().min(1).max(366).describe("Repeats every this many units: 1 with month is monthly, 2 with week is fortnightly"),
            unit: z.enum(repeatUnits),
            next_date: day.describe("The next payment's date, YYYY-MM-DD. Later repeats count from this day"),
            end_date: day.optional().describe("Only if it stops: the last date a payment can fall on"),
            payments: z.number().int().min(1).max(1000).optional().describe("Only if it stops after a number of payments, counting the next one"),
          }),
        )
        .min(1)
        .max(20),
    }),
  });

  const editTransactions = tool(async (a) => JSON.stringify(await suggestTransactionEdits(userId, changes, a.edits)), {
    name: "suggest_transaction_edits",
    description: "Suggest changes to existing transactions. Give the id from search_transactions and only the fields that change." + SUGGEST,
    schema: z.object({
      edits: z
        .array(
          z.object({
            id: z.string().describe("Transaction id from search_transactions"),
            account_id: z.string().optional(),
            direction: z.enum(["in", "out"]).optional(),
            amount: amountText.optional(),
            date: day.optional(),
            description: z.string().max(140).optional(),
            category_id: z.string().optional().describe("Category id, or 'none' to clear it"),
            budget_id: z.string().optional().describe("Id of a 'picked' budget from budget_status, or 'none' to take it out of its budget"),
            note: z.string().max(500).optional(),
          }),
        )
        .min(1)
        .max(40),
    }),
  });

  const deleteTransactions = tool(async (a) => JSON.stringify(await suggestTransactionDeletes(userId, changes, a.ids)), {
    name: "suggest_transaction_deletes",
    description: "Suggest deleting transactions, by id from search_transactions. Deleting one side of a transfer deletes both." + SUGGEST,
    schema: z.object({ ids: z.array(z.string()).min(1).max(40) }),
  });

  const saveAccount = tool(async (a) => JSON.stringify(await suggestAccount(userId, changes, a)), {
    name: "suggest_account",
    description:
      "Suggest a new account (leave out id), or a change to one (give its id from list_accounts and only what changes). " +
      "For a credit card or loan, opening_balance is what was owed at the start, as a positive number." +
      SUGGEST,
    schema: z.object({
      id: z.string().optional(),
      name: z.string().max(60).optional(),
      kind: accountKind.optional(),
      opening_balance: z.string().max(20).optional().describe("Balance before its first transaction; may start with - for an overdraft"),
    }),
  });

  const deleteAccount = tool(async (a) => JSON.stringify(await suggestAccountDelete(userId, changes, a.id)), {
    name: "suggest_account_delete",
    description: "Suggest deleting an account, by id from list_accounts. This deletes all its transactions too; mention that archiving on the Accounts page keeps them." + SUGGEST,
    schema: z.object({ id: z.string() }),
  });

  return [addTransactions, addTransfers, addSchedules, editTransactions, deleteTransactions, saveAccount, deleteAccount];
}

const MAKE_FILES = `Run a Python 3.13 script in this chat's sandbox, for maths the other tools cannot do and for files the person asked to download.
- First get the data with the other tools and save_to_sandbox: true. Each call saves a file in data/ and tells you its path. Files saved earlier in this chat are listed in the instructions.
- data/accounts.json and data/categories.json map ids to names ({id, name, kind}).
- Saved transactions have date, amount, description (what the person typed, like "Ghar Kharcha"), note, account, category and budget names, and their ids.
- Only the standard library is installed (json, csv, statistics, datetime, decimal). There is no internet.
- Amounts are strings. Use decimal.Decimal for sums, never float, and write amounts back as strings like "45000.00".
- You never see the rows or the files, only stdout and errors (cut at 2000 characters). Print the totals and key figures you will mention, one per line.

What to write to out/:
- view.json: figures the script worked out for a view (averages, totals per weekday, a comparison). A JSON object of figures and short lists with plain field names, like {"total": "41250.00", "by_weekday": [{"day": "mon", "spent": "5200.00"}]}. It is not shown as a file: you get a view_data key for it, to pass to show_view.
- .csv or .json files only when the person asks for a download or a file: at most 3, 2 MB each, with plain names like spending.csv. They show under your answer with a download button.
- Never write .html. Views are drawn with show_view.`;
