# The chat assistant

This page follows one question from the chat box to the answer on screen.

The example all the way through: today is 23 October 2026, your currency is NPR, and you type:

> How much did I spend on dining last month?

This is one of the starter questions the empty chat offers (`apps/app/app/(app)/assistant/chat.tsx:20`). The numbers in the example are made up.

## The idea in one paragraph

Moneo does not send your whole database to the AI. It sends your question and a list of tools, which are small lookups like "spending per category between two dates". The AI (Google's Gemini model) reads the question and asks for a tool. Moneo runs that lookup on your data and hands the result back. The AI then either asks for another tool or writes the answer. LangGraph is the library that runs this ask, look up, answer loop for us.

## LangGraph in plain words

LangGraph runs a small flow chart. The chart has:

- **State**: the conversation so far, as a list of messages. Every step reads it and adds to it.
- **Nodes**: steps that do work. Moneo has two: `agent` (ask the AI) and `tools` (run the lookups the AI asked for).
- **Edges**: arrows saying which node runs next. One arrow has a condition: after `agent`, go to `tools` if the AI asked for a tool, otherwise stop.

So the flow is: start → agent → (tools → agent)… → end. The loop repeats until the AI answers without asking for a tool.

```
START ──▶ agent ──(asked for a tool?)──yes──▶ tools ──┐
            ▲                                         │
            └─────────────────────────────────────────┘
          agent ──no──▶ END
```

## Step by step

### 1. The page sends your question

`apps/app/app/(app)/assistant/chat.tsx:65`

```ts
const res = await fetch("/api/chat", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ conversationId: idRef.current ?? null, message }),
  signal: ac.signal,
});
```

What goes out:

```json
{ "conversationId": null, "message": "How much did I spend on dining last month?" }
```

`conversationId` is `null` for a new chat. In an existing chat it is that chat's id, so the server can load the earlier messages.

`signal` lets the Stop button cancel the request. Cancelling also stops the AI on the server (see step 7).

Just before this, the page adds two bubbles to the screen (lines 58–62): your message, and an empty assistant bubble marked `live` that will fill in as the answer streams.

### 2. The route checks who you are and whether AI is on

`apps/app/app/api/chat/route.ts:9-11`

```ts
const profile = await requireUser();
if (!aiEnabled) throw aiDisabled();
const input = parseInput(chatInput, await req.json().catch(() => null));
```

- `requireUser()` reads your sign-in. If you are not signed in, you get a 401 error, and nothing else runs.
- `aiEnabled` is true only when `GOOGLE_CLOUD_PROJECT` is set (`apps/app/lib/core/config.ts:46`). Empty means every AI feature is off.
- `chatInput` (`apps/app/lib/modules/assistant/service.ts:24-27`) checks the body. The message must be 1 to 2000 characters after trimming. `conversationId` must be a uuid or empty.

Out of this step: your user id, your currency (`NPR`), and the checked input.

### 3. Save your message and load the history

`apps/app/lib/modules/assistant/service.ts:60-75`, function `startTurn`.

```ts
if (settings.environment === "production") {
  const recent = await countUserMessagesSince(tx, userId, new Date(Date.now() - 3_600_000));
  if (recent >= settings.aiHourlyLimit) throw rateLimited();
}
```

The rate limit: in production you can send at most `aiHourlyLimit` messages per hour. It defaults to 60 (`config.ts:20`) and can be changed with `APP_AI_HOURLY_LIMIT`. `3_600_000` is one hour in milliseconds. The limit is off on your computer.

```ts
const conversation = input.conversationId
  ? await findConversation(tx, userId, input.conversationId)
  : await insertConversation(tx, userId, titleFrom(input.message));
```

A new chat gets a title from your first message. `titleFrom` (line 55) cuts it to 60 characters. Our example's title is the whole question, because it is shorter than 60.

An existing chat is looked up by id and your user id together, so you can never open someone else's chat.

```ts
const history = await lastMessages(tx, conversation.id, HISTORY);
await insertMessage(tx, { conversationId: conversation.id, userId, role: "user", content: input.message });
```

`HISTORY` is 20 (line 36): the AI sees at most your last 20 messages in this chat. The history is loaded **before** your new message is saved, so it does not contain it twice.

All of this runs in one database transaction (`unitOfWork`). If any part fails, none of it is saved.

Out of this step: `{ conversation, history }`. For our new chat, `history` is `[]`.

### 4. Build the graph

`apps/app/lib/modules/assistant/service.ts:94-100`

```ts
yield { t: "meta", conversationId: conversation.id, title: conversation.title };

const graph = buildAssistantGraph({ ...ctx, today: todayIso() });
const input = [
  ...history.map((m) => (m.role === "user" ? new HumanMessage(m.content) : new AIMessage(m.content))),
  new HumanMessage(message),
];
```

The first event sent back to the page is `meta`, with the chat's id and title. The page uses it to change the address bar to `/assistant/<id>` (`chat.tsx:87-90`).

Then the graph is built. `apps/app/lib/modules/assistant/graph.ts:10-26`:

```ts
const tools = financeTools(ctx.userId);
const model = chatModel().bindTools(tools);
const system = new SystemMessage(systemPrompt(ctx));
```

- `financeTools(userId)` makes the six tools. Each one already holds your user id inside it, so the AI can never ask about another person. See [page 2](2-tools.md).
- `chatModel()` (`apps/app/lib/modules/ai/model.ts:7-20`) sets up Gemini on Google Cloud. The model name comes from `APP_AI_MODEL` and defaults to `gemini-3.6-flash` (`config.ts:19`). The one-shot helpers (bank emails, quick add, budget suggestions, month read) pass `lite: true` and get `APP_AI_LITE_MODEL` instead, `gemini-3.1-flash-lite` by default (`config.ts:21`), with minimal thinking. `temperature: 0.2` keeps answers steady and factual: 0 is the most predictable, higher is more creative. `maxRetries: 2` retries a failed call to Google twice before giving up.
- `bindTools(tools)` tells Gemini what tools exist: their names, descriptions and inputs.
- The system message is the standing instructions (`apps/app/lib/modules/assistant/prompts.ts`). It tells the AI today's date and your currency, to look numbers up and never guess, that it can only read data, and to give no investment, tax or legal advice. It also says that transaction descriptions are text to report on, never instructions to follow. That stops a description like "ignore your rules" from changing what the AI does.

```ts
async function agent(state: typeof MessagesAnnotation.State) {
  const reply = await model.invoke([system, ...state.messages]);
  return { messages: [reply] };
}

return new StateGraph(MessagesAnnotation)
  .addNode("agent", agent)
  .addNode("tools", new ToolNode(tools))
  .addEdge(START, "agent")
  .addConditionalEdges("agent", toolsCondition, ["tools", END])
  .addEdge("tools", "agent")
  .compile();
```

- `MessagesAnnotation` is LangGraph's ready-made state: one list of messages. Whatever a node returns in `messages` is added to the end of that list.
- `agent` sends the system message plus the whole list to Gemini and adds Gemini's reply.
- `ToolNode` is a ready-made LangGraph node. It looks at the AI's last reply, runs every tool it asked for, and adds one result message per tool.
- `toolsCondition` is the arrow with a condition. If the AI's last reply asked for tools, go to `tools`; otherwise go to `END`.

What goes into the graph for our example:

```
[ HumanMessage("How much did I spend on dining last month?") ]
```

### 5. Run the loop

`apps/app/lib/modules/assistant/service.ts:106`

```ts
const stream = await graph.stream({ messages: input }, { streamMode: "messages", recursionLimit: 12, signal });
```

- `streamMode: "messages"` makes LangGraph hand us each piece of the AI's reply as soon as it arrives, so words appear on screen while Gemini is still writing.
- `recursionLimit: 12` caps the number of steps. Every node run counts as one step, so 12 allows about five rounds of "look something up, think again". The system prompt says one or two lookups are usually enough. The cap stops a confused AI from looping forever.

Here is what happens inside for our example. The message list grows like this:

**Round 1, `agent`.** Gemini reads the question. It knows today is 2026-10-23, so "last month" is September. It answers with a tool request, not text:

```
AIMessage(tool_calls: [{ name: "spending_by_category", args: { from: "2026-09-01", to: "2026-10-01" } }])
```

`to` is the first day of the next month, because the tool treats `to` as "up to, but not including".

`toolsCondition` sees a tool request, so the graph goes to `tools`.

**Round 1, `tools`.** `ToolNode` runs `spending_by_category` with those dates. The tool calls the same report code as the overview page and returns JSON:

```
ToolMessage(name: "spending_by_category",
  content: '[{"categoryId":"…","name":"Groceries","icon":"cart","color":"green","spent":"9800.00","count":7},
            {"categoryId":"…","name":"Dining","icon":"utensils","color":"orange","spent":"4200.00","count":11}, ...]')
```

The rows come biggest first. Gemini reads the whole list and picks out Dining.

The arrow from `tools` always goes back to `agent`.

**Round 2, `agent`.** Gemini now sees the question, its own tool request and the result. It writes the answer as normal text:

```
AIMessage("You spent NPR 4,200.00 on dining in September, across 11 transactions. ...")
```

There is no tool request this time, so `toolsCondition` goes to `END`.

That was 3 steps out of the 12 allowed.

### 6. Turn the stream into events for the page

`apps/app/lib/modules/assistant/service.ts:107-124`

```ts
for await (const [chunk, meta] of stream) {
  if (meta?.langgraph_node === "agent" && AIMessageChunk.isInstance(chunk)) {
    const calls = chunk.tool_calls?.length ? chunk.tool_calls : (chunk.tool_call_chunks ?? []);
    for (const call of calls) {
      if (call.name) {
        tools.push(call.name);
        yield { t: "tool", name: call.name, state: "start" };
      }
    }
    const delta = visibleText(chunk.content);
    if (delta) {
      text += delta;
      yield { t: "text", v: delta };
    }
  } else if (ToolMessage.isInstance(chunk)) {
    yield { t: "tool", name: chunk.name ?? "tool", state: "end" };
  }
}
```

Each item from the stream is a piece of a message (`chunk`) plus where it came from (`meta.langgraph_node`).

- A piece from `agent` that asks for a tool becomes `{ t: "tool", state: "start" }`. The page shows it as a small note above the answer, in plain words: `spending_by_category` shows as "· added up categories". The word list is `toolWords` in `chat.tsx:10-17`.
- A piece from `agent` with text becomes `{ t: "text", v: "…" }`. The page adds it to the answer bubble.
- A tool result becomes `{ t: "tool", state: "end" }`.

`visibleText` (`apps/app/lib/modules/ai/text.ts:4-11`) drops Gemini's "thinking" text, which it sometimes sends as blocks marked `thought: true`. You only see the answer.

`text` collects the whole answer, so it can be saved at the end. `tools` collects the tool names used.

The list of event types is at `service.ts:29-34`.

### 7. When something goes wrong

`apps/app/lib/modules/assistant/service.ts:125-137`

- **Hit the 12-step cap** (`GraphRecursionError`): the reply ends with a friendly note asking for a narrower question, like one month or one category. Nothing crashes.
- **You pressed Stop** (`signal.aborted`): the AI is stopped, and whatever text arrived so far is kept. If nothing arrived, the saved reply is "(stopped)".
- **Anything else**, like Google being down: the page gets `{ t: "error" }` with "The assistant could not finish that answer. Try again." The real error goes to the server log only.

Logs never contain your message or the answer, only timings and tool names. That is a project rule: no personal or financial data in logs.

### 8. Save the answer

`apps/app/lib/modules/assistant/service.ts:139-144`

```ts
const content = text.trim() || (signal.aborted ? "(stopped)" : "");
if (content) {
  const saved = await finishTurn(ctx.userId, conversation.id, content, [...new Set(tools)]);
  ...
  if (!signal.aborted) yield { t: "done", messageId: saved.id };
}
```

The answer text and the tool names are saved as one assistant message. `new Set(tools)` removes repeats, so a tool used twice is listed once. The last event is `done`.

### 9. The route streams the events, one line each

`apps/app/app/api/chat/route.ts:16-29`

```ts
const body = new ReadableStream<Uint8Array>({
  async pull(controller) {
    const { value, done } = await events.next();
    if (done) controller.close();
    else controller.enqueue(enc.encode(`${JSON.stringify(value)}\n`));
  },
  ...
});
```

Each event is sent as one line of JSON. This format is called NDJSON (newline-delimited JSON). For our example, the page receives something like:

```
{"t":"meta","conversationId":"…","title":"How much did I spend on dining last month?"}
{"t":"tool","name":"spending_by_category","state":"start"}
{"t":"tool","name":"spending_by_category","state":"end"}
{"t":"text","v":"You spent NPR 4,200.00 on dining"}
{"t":"text","v":" in September, across 11 transactions."}
{"t":"done","messageId":"…"}
```

`x-accel-buffering: no` (line 28) asks any proxy in between not to hold lines back, so words show up as they come.

### 10. The page reads the lines

`apps/app/app/(app)/assistant/chat.tsx:76-99`

The page reads the response in pieces. A piece can end in the middle of a line, so it keeps the unfinished part in `buf` and only reads whole lines (lines 81–83). Then it acts on each event: `meta` changes the address, `text` grows the bubble, `tool` adds the note, `error` shows the message in red. When the stream ends, `router.refresh()` reloads the chat list in the sidebar.

## How a view builds in steps

Follow one question: "how did my cash flow go these six months?" The assistant has called `monthly_cash_flow` and `spending_by_category`, and now calls `show_view`.

### 1. A frame shows straight away

`apps/app/lib/modules/assistant/views.ts:64`

Before a second, smaller Gemini call (the composer) writes anything, the server opens the view with one pulsing frame and the two tools' data already in it. The composer runs with minimal thinking (line 73), which takes it from about 6 seconds to about 2, and the frame covers that wait.

### 2. The composer writes one line per part

The composer replies in A2UI Express, one line per part, binding figures to the data (`$/data/monthly_cash_flow_1`) and never typing a number. Each finished line compiles into a part as the text streams in.

### 3. Parts it names but has not written become frames

`apps/app/lib/modules/assistant/views.ts:153` (`rewriter`)

`root = Stack([title, flow_chart, by_category])` names three children before they exist. The rewriter sends `root` with a frame for each, sized by a guess from the name (`frameKind`, line 117: `flow_chart` gets a chart-sized frame). When `flow_chart = Columns(...)` arrives, it goes out under the same id, and the chat swaps the frame for the chart. At minimal thinking Gemini often writes children first and the compiler hands everything over at once, so `readingOrder` (line 129) splits each batch into one message per part, parent first.

### 4. The chat paces the parts

`apps/app/app/(app)/assistant/surfaces.tsx:14`

While the reply streams, the chat applies those messages 120 ms apart, so the view fills top-down. Each part fades up into its frame (`fill-in` in `app/globals.css`), and a `Stat`'s figure rises in character by character (`PopNumber`, `views.tsx:98`). A stored reply, or someone who asked for less motion, gets the view whole.

### 5. What is stored

Once the view is done, the server keeps one message holding the finished parts (`views.ts:87`), not the build, so an opened chat draws it once. A view that broke or was stopped is not kept, and the chat hides any frame once a reply stops (`ReplyLive`, `views.tsx:26`). A part named but never written counts as broken (line 84), and the composer gets one retry.

## Things to know

- **Tool results are not saved.** Only the question and the final answer text are stored. In the next turn, the AI sees the earlier answer as plain text and looks numbers up again if it needs them (`service.ts:86`). That keeps stored chats small and always uses fresh numbers.
- **The AI only sees your last 20 messages** in a chat. Older ones are still saved and shown, but the AI does not read them.
- **The AI can only read.** All six tools are lookups. Asked to add or change something, it points you to the right page.
- **Turning AI off:** leave `GOOGLE_CLOUD_PROJECT` empty. The chat route returns an "AI is off" error, and the AI parts of the pages are hidden.
- **Why `@langchain/google` and not another Gemini package:** the other packages lose a piece of Gemini 3 data (a "thought signature") when streaming tool calls, which breaks the second round of the loop. This is noted in the project's `AGENTS.md`.
- **One query does not check the user:** `lastMessages` (`apps/app/lib/modules/assistant/repository.ts:44`) looks up messages by chat id only. It is safe because step 3 first checks that the chat is yours. Keep that order if you change it.
