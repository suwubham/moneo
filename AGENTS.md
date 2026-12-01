<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Moneo

Things that are easy to get wrong. Read `README.md` for setup.

- Two Next.js apps share `packages/ui` (tokens, theme). `apps/site` is the static landing page; `apps/app` is the signed-in product. Never add auth, a database or request data to the site.
- `cacheComponents` is on. Anything that reads the session, `searchParams`, `params` or the database sits inside `<Suspense>`. Client components that call `usePathname`/`useSearchParams` too.
- Clerk is Core 3: `<Show>` replaced `<SignedIn>`/`<SignedOut>`, `ClerkProvider` goes inside `<body>`, the guard lives in `proxy.ts` (not `middleware.ts`).
- Layers: page/action/route handler (thin) → `lib/modules/*/service.ts` (rules, one `unitOfWork` per write) → `repository.ts` (queries only). Every repository query filters by the user id.
- Pages call `requireProfile()` (redirects); actions and route handlers call `requireUser()` (401 envelope). Actions return `runAction(...)` and call `refresh()` after a write.
- Errors use `{ error: { code, message, details } }`. Throw `AppError`; never return raw provider errors.
- Money is `numeric(14,2)` and stays a string until display. Signed: negative is money out. Never sum floats in JS when SQL can.
- Schema changes: edit `lib/modules/*/schema.ts`, run `npm run db:generate` (writes SQL and applies it locally). Commit the SQL. Production migrates from `migrate.yml` on merge; previews migrate on build only when `APP_PRODUCTION_DB_HOST` proves they are not production. Add columns before code uses them; drop them a PR later.
- Schema files use relative imports (drizzle-kit does not read the `@/` alias).
- AI: tools in `lib/modules/assistant/tools.ts` close over the user id and never write. The `suggest_*` tools only check a change against the user's own lists (`lib/modules/assistant/changes.ts`) and show it as a card; it is written when the person taps Save. Model output is untrusted: check ids against the user's own lists and let the person confirm before anything is saved. One exception, chosen by the owner: a bank email the person forwarded is saved straight away when `settleDraft` (`lib/modules/inbound/parse.ts`) passes it; anything it doubts waits for them. No investment, tax or legal advice in prompts.
- Assistant views are A2UI (`lib/modules/assistant/views.ts`, `ui/catalog.ts`, drawn by `app/(app)/assistant/views.tsx`). The server puts tool data in the view; the model only binds `$/paths`, never types a figure. `Frame` is a stand-in the server sends for a part not written yet: it stays out of `viewApis` (so out of the prompt and the server's checks) and only the chat's catalog draws it. See `docs/ai/1-chat-assistant.md`, "How a view builds in steps".
- `GOOGLE_CLOUD_PROJECT` empty means every AI feature is off, cleanly. Gemini runs on Vertex AI through `ChatGoogle` from `@langchain/google/node` (`platformType: "gcp"`). Not `@langchain/google-vertexai` or `google-genai`: they drop Gemini 3 thought signatures when streaming tool calls (langchainjs #9624). Check `aiEnabled` before showing AI UI.
- Never log personal or financial data (names, emails, amounts, descriptions, message text). Log the kind of event and timings.
- Anything that changes what data is stored or sent to a third party updates `apps/site/app/privacy/page.tsx` in the same PR.
- App env vars are `APP_*`. Third-party ones keep their names (`DATABASE_URL`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, Clerk's).
- Offline: `public/sw.js` caches only build files and `/offline`, never signed-in pages or API responses. The device copy (snapshot and outbox) lives in IndexedDB via `lib/offline`, keyed to the user and cleared on sign-out. Offline creates carry a device-made id so a replayed sync never duplicates (`createTransactionOnce`). Bump `VERSION` in `sw.js` when its caching changes.
- A CSS custom property set to `color-mix()` with a `var()` inside gets dropped by the build; use a plain token value instead.
- Motion: `ease-soft` for things arriving, `ease-snap` for things sliding into place; ~120ms presses, ~250ms popovers and indicators, ~450ms drawers and reveals. Entrances rise 16px and fade (`rise`, `rise-1`). Keyframes and helpers (`pop`, `grow-x`, `shake`, `drop-in`, `chip-pick`, drawer stagger, `fill-in` and `pop-digits` for assistant views) live in `app/globals.css`. Animations made in JS (`element.animate`) must check `prefers-reduced-motion` themselves; the CSS kill switch does not reach them.
- Add CSS rules to `app/globals.css` unlayered or inside `@layer components`; a late `@layer base` block there is dropped by the build.
- Colours only through tokens (`bg-night-2`, `text-ink-soft`); one filled accent per screen; animate transform/opacity only.
- Comments: rarely, and only when the code cannot say it: a non-obvious why, a workaround (name the bug or quirk), a security, privacy or money rule. Never restate what the code does, narrate steps, label sections or describe history. One short line is usually enough; good names beat comments.

## Trying it signed in

Clerk is a dev instance with test users. `moneo_review` has 9 accounts and a few hundred transactions in the local DB; `moneotest` is nearly empty. Their passwords are unknown; don't reset them. Sign-up in the browser hits a CAPTCHA, so don't script it.

1. Get a one-time token: `POST https://api.clerk.com/v1/sign_in_tokens` with `Authorization: Bearer $CLERK_SECRET_KEY` (from `apps/app/.env.local`, must start with `sk_test_`) and `{"user_id": "<id>", "expires_in_seconds": 600}`. Find the id with `GET /v1/users?username=moneo_review`.
2. Open `http://localhost:3031/sign-in?__clerk_ticket=<token>`; it lands on `/` signed in. Save the browser's storage state to reuse it.
3. Drive it with Playwright (`playwright-core` with the cached Chromium in `~/.cache/ms-playwright`, installed outside the repo). Wait for selectors, not `networkidle`: dev reloads and Clerk keep the network busy.

Afterwards, delete the data you added (by user id and `created_at`) and the saved session. Stop the servers you started by their process ids, not `pkill -f`; the owner's `./dev.sh` may be running on :3031, :3030 and Postgres.
