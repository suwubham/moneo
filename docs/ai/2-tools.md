# The assistant's tools

A tool is a small lookup the AI can ask Moneo to run. The AI never touches the database. It asks for a tool by name with some inputs, Moneo runs it, and Moneo hands back the result as JSON text. [Page 1](1-chat-assistant.md) shows where this fits in the loop.

The read tools live in `apps/app/lib/modules/assistant/tools.ts`. They are all read-only.

## How a tool is made

Every tool has the same three parts. Here is the smallest one, `list_categories`, at `tools.ts:31-41`:


```ts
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
```

1. **The function** (first argument) does the work. It calls the same service code the pages use, so the AI sees the same numbers you do.
2. **`name` and `description`** are what Gemini reads to decide when to use the tool. The description is the tool's instructions, so it matters as much as the code. For example, it tells Gemini that ids from this tool are used by other tools.
3. **`schema`** lists the inputs, written with `zod`. LangChain turns it into a format Gemini understands. Gemini can only send inputs that fit. `.describe("…")` on an input becomes a hint Gemini reads.

The function returns a string of JSON, because the result goes back to Gemini as text.

## Why the AI can only see your data

`tools.ts:15-16`

```ts
// Every tool closes over the signed-in user's id. The model never chooses whose data it reads.
export function financeTools(userId: string) {
```

The tools are made fresh for each chat turn, inside a function that is given your user id. Each tool uses that `userId` directly. None of the schemas has a user id input. So even if Gemini were tricked, it has no way to ask for someone else's data.

## The read tools

The examples continue from page 1: today is 2026-10-23, the currency is NPR, and the numbers are made up.

### list_accounts

`tools.ts:17-29`. No inputs.

Calls `getAccounts` and returns each account with its id, name, kind, current balance, whether it is archived, and how many transactions it has.

```json
[{ "id": "…", "name": "Everyday", "kind": "checking", "balance": "52000.00", "archived": false, "transactions": 180 },
 { "id": "…", "name": "Card", "kind": "credit", "balance": "-6000.00", "archived": false, "transactions": 9 }]
```

The description tells Gemini that a card or loan with a minus balance is money owed, not money you have, and that paying a card is a transfer, not spending. Without that, Gemini would add the card's minus balance into "how much money do I have".

### list_categories

`tools.ts:31-41`. No inputs.

Returns every category's id, name and kind (`expense` or `income`). Gemini usually calls this first when you name a category, because the other tools filter by id, not by name.

### search_transactions

`tools.ts:43-93`. This is the most flexible tool. Every input is optional:

| Input | What it does |
|---|---|
| `from`, `to` | Date range as `YYYY-MM-DD`. `to` is not included, so all of September is `from: 2026-09-01, to: 2026-10-01`. |
| `account_id` | One account's id, from `list_accounts`. |
| `category_id` | A category id from `list_categories`, or `"none"` for uncategorised rows. |
| `text` | Words to look for in the description, up to 80 characters. |
| `direction` | `"in"` or `"out"`. Transfers between your own accounts count as neither, so they are left out of both. |
| `min_amount`, `max_amount` | Limits on the size of the amount, ignoring its sign. |
| `limit` | How many rows to return: 1 to 100. If not given, 30 (line 58). |

Example call for "my biggest dining spends in September":

```json
{ "from": "2026-09-01", "to": "2026-10-01", "category_id": "…dining id…", "direction": "out", "limit": 5 }
```

It returns two things (lines 61–72):

```json
{
  "totals": { "count": 11, "moneyIn": "0.00", "moneyOut": "4200.00" },
  "shown": 5,
  "transactions": [
    { "date": "2026-09-14", "description": "Noodle bar", "amount": "-950.00", "account": "Everyday", "category": "Dining" }
  ]
}
```

`totals` covers **all** matches, even when only a few rows are shown. So Gemini can answer "how much in total" without fetching every row. The description at lines 76–79 tells Gemini this.

`category_id` is checked by hand (lines 45–46) instead of in the schema. The reason is at line 84: Gemini on Google Cloud refuses a schema that says "an id OR the word none". So the schema allows any text, and the code turns away anything that is not a real id shape or `"none"`, with a message telling Gemini to call `list_categories`.

### spending_by_category

`tools.ts:95-102`. Inputs: `from` and `to`, both required, `to` not included.

Returns money out per category in that range, biggest first, up to 20 categories. It is the same report as the overview page (`apps/app/lib/modules/reports/repository.ts`, `spendingByCategory`). Transfers and rows left out of budgets are not counted as spending.

This is the tool from the page 1 example.

### monthly_cash_flow

`tools.ts:104-114`. Inputs, both optional: `month` (`YYYY-MM`, default this month) and `months` (1 to 24, default 6).

Returns money in and money out for each month, ending with `month`. For "how did my last three months look", Gemini sends `{ "months": 3 }` and gets:

```json
[{ "month": "2026-08", "moneyIn": 90000, "moneyOut": 82000 },
 { "month": "2026-09", "moneyIn": 90000, "moneyOut": 76500 },
 { "month": "2026-10", "moneyIn": 95000, "moneyOut": 64000 }]
```

Transfers are left out, so moving money between your own accounts does not look like income or spending.

### budget_status

`tools.ts:116-132`. Input: `month` (`YYYY-MM`, optional, default this month).

Returns each budget with its limit for that month, what was spent, the percentage used, and a status:

```json
[{ "budget": "Monthly Spending", "kind": "picked", "limit": "12000.00", "spent": "13200.00", "used": "110%", "status": "over" }]
```

The status comes from `statusOf` (`apps/app/lib/modules/budgets/service.ts:37-41`): over 100% is `over`, 80% or more is `close`, below that is `fine`. The limit is the one that applied in that month, so a limit you raised later does not change how an old month reads.

### list_scheduled

Input: `due_within_days` (optional). Without it, every scheduled payment; with it, only the ones due by today plus that many days, late ones included.

Returns each schedule with its kind (`out`, `in` or `transfer`), a positive amount, the accounts, category, how often it repeats and its next date (null once it has ended). Due ones also carry `maybe_already_saved` when a transaction for the same money is already in the account near that date, like one a forwarded bank email added:

```json
{ "today": "2026-10-23", "scheduled": [{ "kind": "out", "description": "Rent", "amount": "25000.00", "account": "Everyday", "category": "Housing", "repeats": "every month", "next_date": "2026-10-20", "late": true }] }
```

A schedule never adds anything by itself. The person taps add (or skip) on each due payment on the overview, so the assistant can only list schedules and suggest new ones with `suggest_schedules`.

## Adding a new tool

1. Write it in `tools.ts` with the same three parts, using `userId` from the outer function. Never add a user id input.
2. Call a service function, not the database directly, so the rules (user checks, transfers, signs) stay in one place.
3. Return JSON text. Keep only the fields Gemini needs; every extra field costs time and money on each call.
4. Write the description for Gemini: what it returns, the units, and anything easy to get wrong (like `to` not being included).
5. Add it to the list at line 134, and give it plain words for the chat screen in `toolWords` (`apps/app/app/(app)/assistant/chat.tsx:10-17`).
6. Keep it read-only. The project rule is that AI output is never saved without you checking it first. A tool that saves would skip that check.
