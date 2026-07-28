# Level 3 — AI Help Desk — Verification Notes

> A stale planning file also exists one directory up
> (`../LEVEL-3-NOTES.md`, outside this git repo) from before the build
> started. It predates the corrected API reference (it lists a
> FileBucket→KnowledgeBase ingestion pipeline and a `Tracer` block,
> neither of which this build uses) and was never wired into the
> project. This file, inside the repo, is the real record.
>
> No separate "challenge README" with a verification matrix exists
> anywhere in this workspace (checked: no file under `DevTool Month/`
> matches `*README*`, `*challenge*`, or the text "verification
> matrix" outside `node_modules`). The verification matrix below is
> built from the **Definition of Done** checklist and **DO NOT** trap
> list given in the original build brief — that's the actual graded
> criteria I was handed, so it's the substitute source of truth.

## Blocks used → AWS mapping

| Block | AWS resource(s) | Used for |
|---|---|---|
| `AuthCognito` | Cognito User Pool | Sign-up/sign-in, `agent` group RBAC |
| `DistributedTable` (×3: tickets, rate-limits, + 2 internal to Agent) | DynamoDB | Tickets, rate-limit windows, Agent conversation/message persistence |
| `FileBucket` (help-staging) | S3 | Agent-only staged help-doc uploads |
| `KnowledgeBase` | Bedrock Knowledge Bases (S3 Vectors + Titan embeddings) | Semantic retrieval over `./knowledge` |
| `Agent` | Bedrock (Claude, via Strands) + S3 (session snapshots) + DynamoDB×2 (conversations/messages) + API Gateway WebSocket (streaming) + SQS/Lambda (AsyncJob execution) | Support chatbot, tool calling |
| `Realtime` | API Gateway WebSocket + DynamoDB (subscriber registry) | Live ticket snapshots to agents |
| `Logger` | CloudWatch Logs (structured JSON) | Structured event logging |
| `Metrics` | CloudWatch (via Embedded Metric Format over CloudWatch Logs) | Custom metrics, no separate PutMetricData calls |
| `ApiNamespace` | API Gateway + Lambda (JSON-RPC dispatch) | All typed API methods |

Locally, every one of these runs against an in-process mock — `npm run dev` needs zero AWS credentials, confirmed every session this sprint.

## Seed-script rationale: workshop setup, not app code

`scripts/seed-agent.ts` provisions two demo identities (`customer`, `helpdesk`) and adds `helpdesk` to the `agent` Cognito group by editing the local mock's `state.json` directly. This is **not** a role-assignment feature of the app — there is deliberately no API method that can add a user to `agent` (a self-service one would let any signed-up user grant themselves agent access, which is exactly the trap the brief calls out).

The script works by constructing the *same* `Scope('help-desk')` + `AuthCognito(scope, 'auth', …)` pair as `aws-blocks/index.ts`, which resolves to the same `fullId` (`help-desk-auth`) and therefore the same `.bb-data/help-desk-auth/state.json` the dev server reads. `signUp`/`confirmSignUp` go through the real public API (with a mock-only `codeDelivery` hook standing in for an email inbox); only the group-membership edit touches the state file directly, because that's the one operation with no public API by design.

Full writeup: `scripts/seed-agent.md`.

**Real gotcha found while building this**: a *running* dev server loads Cognito state into memory once at boot and never re-reads the file. Editing `state.json` while the server is already up is invisible to it until restart — I hit this directly while writing the M2 e2e tests (a freshly-promoted test user's `agent` group never took effect against the live server) and had to switch those tests to sign in as the pre-seeded `helpdesk` user instead. Documented in `scripts/seed-agent.md` as a "restart after seeding" requirement.

## The deterministic adapter — why it satisfies "preserve the customer's real query"

The local `Agent` BB runs a **canned provider** (no real LLM, no network calls) when no model is configured. Read its source directly (`node_modules/@aws-blocks/bb-agent/dist/providers/canned.js`) rather than guessing: it triggers a tool call when the prompt contains a word matching the tool's (possibly camelCase-split) name, and *always* synthesizes a fixed placeholder for every string parameter — `'sample'` for any unconstrained string field, taken from `generatePlaceholderInput()`.

That means `searchHelpDocs`'s `query` parameter always arrives as the literal string `"sample"` under local dev, regardless of what the customer actually typed. Searching the knowledge base for `"sample"` would return nothing relevant — and would defeat the entire point of grounding the answer in the corpus.

The fix, in the tool handler:

```ts
const isPlaceholder =
  input.query.length < 6 || /^(sample|test|query|example|placeholder|string)/i.test(input.query);
const actualQuery = isPlaceholder ? context.originalMessage : input.query;
```

`context.originalMessage` is the authenticated user's real message, threaded through via `toolContextSchema` and set on every `agent.stream()` call in `sendMessage`. It cannot be spoofed by the model or the canned provider — it's set server-side from the same `message` argument that was rate-limited and persisted, not from anything the model echoes back.

**Empirically verified**, not just reasoned about — I ran the real dev server and captured the actual chunks:

```
tool-call  {"toolName":"searchHelpDocs","input":{"query":"sample"}}
...
done text: "...The Nallamai portal supports MFA via TOTP only..." source: account-access.md, score: 1
```

The canned provider handed the handler `"sample"`; the handler substituted the real question ("What kind of MFA does the Nallamai portal support?"); retrieval returned the exact distinctive corpus fact with a perfect relevance score. This is asserted directly in the e2e suite (`agent chat: corpus question triggers searchHelpDocs and cites a .md source`), which checks `toolCall.input.query === 'sample'` *and* that the final response cites `account-access.md` — proving the substitution actually happened, not just that retrieval works in isolation.

**A second instance of the same problem, found the hard way**: `createTicket`'s original parameter schema (`description: z.string().min(10)`) rejected the canned provider's 6-character `"sample"` placeholder *at the framework's own Zod validation layer* — before the handler (and its adapter) ever ran. Unlike `query` (no length floor), a `.min(10)` constraint is stricter than the placeholder, so every canned-provider `createTicket` call failed with a validation error and no ticket was ever created. This is a real functional gap for the "runs locally with no AWS creds" requirement, not a hypothetical — I reproduced it with a live probe before fixing it. The fix: loosen the schema floor to `min(1)` (enough for the framework to hand the input to the handler) and apply the same placeholder-detection/fallback pattern inside the handler for both `subject` and `description`, sourcing real content from `context.originalMessage` when the model's values look synthetic.

## Rate-limit algorithm — spoken walkthrough

Table: `rate-limits`, key `{ partitionKey: 'subject', sortKey: 'windowStart' }`, `ttl: 'expiresAt'`. `subject = "${userId}:sendMessage"`, `windowStart = floor(now / 60000) * 60000`.

**Race 1 — two concurrent *first* requests in a brand-new window.** Both read no existing item and both attempt `put({..., count: 1}, { ifNotExists: true })`. DynamoDB (and the local mock) only lets one of those conditional writes succeed; the loser gets `ConditionalCheckFailedException`. The loser doesn't error out to the caller — it falls through to the next loop iteration, re-reads (now sees the winner's `count: 1` record), and proceeds down the increment path instead. This closes the "double-create" race without any locking.

**Race 2 — two concurrent requests both reading the same count.** Say both read `count: 3, version: 3`. Both try `put({..., count: 4, version: 4}, { ifFieldEquals: { version: 3 } })`. Only one write's precondition still holds by the time it reaches the table — the other's `version` has already moved, so it fails the same way, falls through, and retries by re-reading the now-current record. This is the same optimistic-concurrency pattern the ticket service already uses for status updates, applied to a counter instead of a full record.

**Bounded retry.** Both races retry up to 5 total attempts. Under sustained contention that never resolves (unrealistic at workshop scale, but the code has to decide something), the function returns `{ allowed: false, reason: 'contention' }` — **fails closed**. A rate limiter that fails open under contention isn't a rate limiter; better to occasionally over-reject than to let a pathological race bypass the limit entirely.

**Why a new window can't strand a user in an old one.** `windowStart` is part of the *sort key*, computed fresh from wall-clock time on every single call — there's no "reset" step, no cron job, no mutation of an existing item to roll over. The moment `Date.now()` crosses a 60-second boundary, the very next request computes a different `windowStart` and is, from the table's point of view, a completely new item with `ifNotExists: true` succeeding trivially (no old item at that key). The *previous* window's item just sits there, semantically dead, until DynamoDB's TTL sweep eventually deletes it (`expiresAt = windowStart + 60000`) — nothing ever reads it again by that key, so there's no user-visible staleness even though TTL deletion isn't instantaneous.

**Verified for real, not just argued.** The e2e suite doesn't stop at "5 accepted, 6th rejected" — it computes the exact remaining milliseconds to the next 60-second boundary, actually waits that long (`agent chat: rate limit rejects the 6th message in a window, accepts again in the next`, observed run time ~10–40s depending on where in the minute the test happened to start), and then asserts the next `sendMessage` succeeds. That's a real window rollover being observed, not a code-review claim.

**Never logged**: the message content itself never appears in `checkAndIncrement` or its rejection log — only `subject` (a userId:operation string), `windowStart`, and `currentCount`.

## FileBucket staging vs. KnowledgeBase corpus — the one thing to be able to explain out loud

These are two **deliberately disconnected** systems that happen to sit next to each other in the agent UI:

- **`./knowledge/*.md`** — three files, committed to git, reviewed by a human before merge. `KnowledgeBase` points its `source` directly at this folder. This is what `searchHelpDocs` actually queries. It's the "reviewed and live" side.
- **FileBucket `help-staging`** — an S3 bucket an agent can upload `.md`/`.txt` files into via a protected, validated API. This is the "submitted, not yet reviewed" side. Nothing in the codebase ever reads from this bucket to answer a question — there is no ingestion job, no sync step, no cron, nothing connecting it to the KnowledgeBase.

**Why this distinction matters**: if uploading to staging silently made a document searchable, an agent could poison the support bot's answers with unreviewed content — including, in a real deployment, malicious or incorrect instructions — with no human in the loop. The whole point of the staging/corpus split is that *promotion from staging into the reviewed corpus is a manual, out-of-band step* (a human copies the file into `./knowledge/` and it goes through the same git review as any other code change). The app is honest about this: the UI's staging panel says outright, "Staged documents are pending manual review before they enter the search index," and the same three source documents were deliberately placed in both locations during the M4 demo specifically *to prove they're independent* — staging a copy of `account-access.md` does not change what `searchHelpDocs` retrieves, because retrieval only ever reads from `./knowledge`.

## Library gotchas found this sprint (real defects/surprises, not app bugs)

1. **`createLambdaHandler` factory-pattern mismatch** (M1). The scaffold's `aws-blocks/index.handler.ts` called `createLambdaHandler(backend)` with an already-imported module namespace, but the BB's actual signature wants a lazy factory: `createLambdaHandler(() => import('./index.js'))` (documented reason: config must load into `process.env` *before* the backend module is imported). The mismatch only surfaces as a `tsc --noEmit` type error, not a runtime failure — easy to miss if you don't run typecheck.
2. **AuthCognito's in-memory `state.json` cache** (M2). Covered above — a running dev server never re-reads Cognito state from disk after boot.
3. **Realtime client reconnect-vs-test-reset race** (M3). `@aws-blocks/bb-realtime/mock-middleware`'s own `__resetConnectionsForTest()` (exported *specifically* for test cleanup) closes the live WebSocket, but the socket's `close` event fires asynchronously — *after* the connection map has already been cleared. The client's built-in auto-reconnect logic (`onclose` → `scheduleReconnect`) then recreates a fresh, orphaned connection entry and schedules a real reconnect timer, which keeps the Node test process's event loop alive well past the last assertion. Worked around by calling the reset function twice, ~300ms apart, so the second call catches and clears the orphan the first call's race created.
4. **Canned provider ignores Zod length constraints on tool parameters** (M5). Covered above in the deterministic-adapter section — `generatePlaceholderInput()` always emits a fixed 6-character `'sample'` for unconstrained strings, which fails validation against any `.min()` greater than 6.
5. **React 18 StrictMode double-invokes functional `setState` updaters in dev, silently discarding impure ones** (M6). My first `text-delta` handler mutated a `useRef` *inside* a `setEvents(prev => ...)` updater (to track the in-progress assistant message id). StrictMode calls that updater function twice per dispatch and commits only the second call's result — by the second call, the ref had already been mutated by the first (throwaway) call, so the second call took the wrong branch and the event was silently dropped. Neither `tsc --noEmit` nor the e2e API tests could have caught this (it's a pure-React rendering bug); it only became visible when I actually drove the app in a real headless-Chromium browser and watched the assistant reply never appear. Fixed by moving the ref mutation out of the updater into the handler body, keeping the updater itself pure. This is the concrete argument for why "start the dev server and use the feature in a browser" isn't optional for frontend changes — I had 17/17 green e2e tests and a clean typecheck while this bug was live.

## Verification matrix (from the Definition of Done + DO NOT list)

| # | Requirement | Result | Evidence |
|---|---|---|---|
| 1 | Runs under `npm run dev` with no AWS creds | ✅ Pass | Started clean every session this sprint; canned model provider auto-selected, no env vars set |
| 2 | Customer + agent identities prove allow AND deny role paths | ✅ Pass | e2e: `non-agent customer is rejected from listOpenTickets` (403), `non-agent customer is rejected from stageHelpDoc` (403), `agent sees open tickets and updates status` (allow) |
| 3 | Customer methods use requireAuth + ownership derivation | ✅ Pass | `createTicket(subject, description, priority)` never takes a `customerId` param — always `user.userId` from `auth.requireAuth(context)` |
| 4 | Agent methods use `requireRole(context, 'agent')` | ✅ Pass | `listOpenTickets`, `updateTicketStatus`, `joinAgentChannel`, `stageHelpDoc`, `listStagedDocs`, `deleteStagedDoc` all gate on it |
| 5 | Customers create/list only their own tickets | ✅ Pass | e2e: `a different customer does not see another customer's tickets` |
| 6 | Agents receive live snapshots + can update tickets | ✅ Pass | e2e realtime test + `updateTicketStatus` version-bump test; browser screenshot shows working Mark-in-progress/Resolve controls |
| 7 | Agent stages/finalizes help doc via protected FileBucket | ✅ Pass | e2e: stage/list/delete succeed as agent, all rejected as customer |
| 8 | App distinguishes staged uploads from indexed KB corpus | ✅ Pass | UI copy states it explicitly; verified structurally — no code path connects the two |
| 9 | KnowledgeBase retrieves a distinctive answer from `./knowledge` | ✅ Pass | Live probe + e2e: TOTP/Nallamai fact retrieved from `account-access.md`, score 1.0 |
| 10 | Agent tool path preserves the real query, returns source-grounded results | ✅ Pass | Deterministic adapter, empirically proven (see above); e2e asserts both the placeholder input *and* the grounded citation |
| 11 | Tool-created ticket appears live on the agent view | ✅ Pass | e2e: `escalation request creates a ticket visible in listMyTickets`; `createTicketRecord` (shared by portal + tool) always publishes a snapshot |
| 12 | Conversation reads verify ownership | ✅ Pass | e2e: `customer B cannot read customer A conversation` — both `getConversation` and `getChatChannel` tested, 404 |
| 13 | Rate limiter rejects excess requests, rolls into new window correctly | ✅ Pass | e2e proves both halves with a real wait for window rollover, not code review alone |
| 14 | Logger output + `metric_emitted` markers visible, no sensitive content leaked | ✅ Pass, 1 caveat | 6 `metrics.emit` calls, 6 paired `metric_emitted` logs (grep-verified); no message/doc/password content in any `logger.*` call site (grep-verified). Caveat: the framework's own generic `[rpc-in]`/`[rpc-ok]` dev-server debug trace logs full method params for *every* call (including base64 doc bodies and ticket text) — that's dev-server tooling I don't own, not the `Logger`/`Metrics` BB usage this item is checking |
| 15 | Tickets and staged files survive dev server restart | ✅ Pass | `DistributedTable`/`FileBucket` persist to `.bb-data/` by construction; empirically true — the same ticket/staged-doc data was reused across many dev-server restarts this sprint |
| 16 | Frontend uses only typed `aws-blocks` exports | ✅ Pass | `grep -rn "fetch(" src/` → no matches |
| 17 | DO NOT: public role-assignment endpoint | ✅ Absent | No such method exists in `api`; grep confirms |
| 18 | DO NOT: present staged doc as searchable | ✅ Absent | UI copy states the opposite |
| 19 | DO NOT: log prompts/doc content/presigned URLs/passwords | ✅ Absent (app code) | See #14 |
| 20 | DO NOT: trust userId from browser | ✅ Absent | Every `customerId`/`userId` is `auth.requireAuth(context).userId`, never a param |
| 21 | DO NOT: rely on raw canned placeholder for retrieval | ✅ Absent | Deterministic adapter, see above |
| 22 | DO NOT: skip paired `metric_emitted` marker | ✅ Absent | 6/6 pairing, grep-verified |
| 23 | DO NOT: use `fetch()` in frontend | ✅ Absent | See #16 |
| 24 | DO NOT: single explicit type arg to `DistributedTable` | ✅ Absent | `grep "new DistributedTable<"` → no matches |
| 25 | DO NOT: call table/realtime/agent methods at module top level | ✅ Absent | All such calls are inside `async` handler functions |
| 26 | DO NOT: UI polish beyond default styling | ✅ Absent | Default browser/inline styling only, confirmed in screenshots |

## Automated test coverage

`npm run test:e2e` — 17 tests, all passing as of the M6 commit: auth (3), tickets (4), realtime (1), staging (5), agent chat (4, including a real-time rate-limit-window-rollover test with an actual wait, not a mock).

## Manual browser verification (M6)

Ran the actual built app in headless Chromium (not just e2e API calls) against the running dev server, for both identities:
- **Customer** (`customer`/`Demo1234!`): signed in → "Chat with support" + "My tickets" render → started a conversation → sent a corpus-grounded question → `🔧 searchHelpDocs called`/`done` badges appeared → assistant bubble rendered citing `account-access.md` → "My tickets" showed a ticket from an earlier `createTicket`-tool run.
- **Agent** (`helpdesk`/`Demo1234!`): signed in → two-panel layout — "Open tickets" (left, with working Mark-in-progress/Resolve buttons) and "Staged help documents" (right, with the required pending-review disclaimer) — both rendered correctly.
- Zero browser console errors in either session.
- This pass is what caught gotcha #5 above — a real defect invisible to typecheck and to the API-level e2e suite.
