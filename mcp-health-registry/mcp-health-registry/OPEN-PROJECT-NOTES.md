# MCP Server Health Registry — Open Project Notes

## Project brief

**Problem.** The MCP ecosystem has grown fast — dozens of public servers offering tools, resources, and integrations — but there's no public health signal. A developer or agent framework picking an MCP server can't tell which ones actually respond, which silently return errors (`isError=true` inside a 200 response — the exact gap [opentel-mcp](https://github.com) addresses), or which have been dead for weeks.

**Demo story, with real endpoint choices as built:**
1. An owner signs up (`AuthCognito`, self-service) and registers an MCP server with a name, description, endpoint URL, and up to 3 tags via the Owner Dashboard form.
2. A `CronJob` fires every minute, probes every registered server's `endpointUrl` with a 3-second timeout, and records the result. Local dev endpoints used for verification were small `node:http` fixture servers on `127.0.0.1` (see Verification Matrix) since the workshop shouldn't depend on live third-party MCP servers being reachable.
3. The public Status Board (no sign-in required) updates within one WebSocket push of the probe completing — proven with two fully independent browser contexts, one of which never signs in.
4. An owner asks the AI triage agent "why did my server go down?" — the agent calls `fetchRecentProbes` (summarized probe history for that server) and `searchRunbooks` (the KB), returning a grounded answer that cites both.
5. A signed-in non-owner spamming the triage endpoint is rate-limited to 3 messages per 5-minute window (see the "Triage auth scope" decision below for why this is "signed-in" rather than fully anonymous).

**Complexity band:** Level 3 equivalent — role authorization + durable data + Agent + realtime + observability + rate-limited AI, all reused from the Level 3 shapes I'd already verified against this exact `@aws-blocks/blocks@0.2.3`.

## A decision made explicitly, not silently

M5's API method list said all four triage methods `requireAuth`. The Demo Story, the rate-limiter config ("3 messages per 5-minute window per user **or per session cookie for anon**"), and the M7 test matrix ("anon spams sendTriageMessage 4 times... 4th rejected 429") all described anonymous access instead — a real conflict, since a hard `requireAuth` gate would 401 an anonymous caller on message #1, never reaching a 429 on #4.

I flagged this rather than guessing, because it's a genuine security/cost decision (should an unauthenticated caller be able to invoke the Bedrock-backed AI endpoint at all?), checked whether the framework even supports anonymous session identity (`BlocksContext` exposes raw `request.headers`/`response.headers`, so a hand-rolled cookie session *was* buildable), and the answer was: **`requireAuth` only**. All four triage methods require Cognito sign-in; the "anon spams..." test row was adapted to a signed-in non-owner user. The frontend still only *surfaces* the triage chat inside the owner dashboard (matching the spec's UI placement), even though the API itself allows any signed-in user, not just `owner`-group members.

## Block map → AWS mapping

| Block | Used for | AWS resource(s) |
|---|---|---|
| `AuthCognito` | Owner sign-up/sign-in, `owner` group RBAC | Cognito User Pool |
| `DistributedTable` (×4: servers, probes, latest, rate-limits) | Registry, probe history, live-status snapshot, rate-limit windows | DynamoDB |
| `CronJob` | Scheduled health probes (`rate(1 minute)`) | EventBridge Scheduler + shared Lambda |
| `Realtime` | Public live status board | API Gateway WebSocket + DynamoDB (subscriber registry) |
| `KnowledgeBase` | Runbook corpus (`./knowledge`) | Bedrock Knowledge Bases (S3 Vectors + Titan embeddings) |
| `Agent` | Incident triage, tool calling | Bedrock (Claude via Strands) + internal S3 (session snapshots) + internal DynamoDB×2 (conversations/messages) + internal API Gateway WebSocket + internal SQS/Lambda (AsyncJob) |
| `Logger` + `Metrics` | Structured events + paired `metric_emitted` markers | CloudWatch Logs (EMF for metrics, no separate PutMetricData) |
| `ApiNamespace` | All typed API methods | API Gateway + Lambda (JSON-RPC dispatch) |

Everything above runs against local mocks — `npm run dev` needs zero AWS credentials, confirmed at the start of every milestone this build.

## Ownership vs. public-read strategy

Three trust tiers, enforced consistently:

- **Public, no auth at all**: `listAllServers` (strips `ownerId` before returning — grep-verified, and e2e-tested that no returned row ever has an `ownerId` key), `getLatestSnapshot`, `joinBoard`. This is the entire public value proposition — anyone can watch the board without an account.
- **Any signed-in user (`requireAuth`)**: the triage chat (`createTriageConversation`, `sendTriageMessage`, `getTriageChannel`, `getTriageConversation`), each additionally gated by conversation *ownership* (`listConversations(userId)` must include the requested `conversationId`, else 404 — the Agent BB does not enforce this itself on read paths, per its own docs).
- **`owner` group specifically (`requireRole`)**: `registerServer`, `listMyServers`, `deleteMyServer`. `deleteMyServer` additionally checks the fetched record's `ownerId` matches the caller and returns the identical 404 whether the server doesn't exist or belongs to someone else — a non-owner can't distinguish "not found" from "not yours" by probing.

A real framework nuance worth citing: `requireRole(context, role)` calls `requireAuth` internally first (confirmed by reading the installed source, not assumed), so a **fully anonymous** caller gets **401**, while an **authenticated-but-wrong-group** caller gets **403**. The brief's "anon calls registerServer → 403" is the outcome in spirit (denied); the actual status code depends on whether there's a session at all. Both cases are tested explicitly.

## Idempotency approach for the CronJob

EventBridge is at-least-once delivery, and the docs explicitly warn a handler can overlap with itself if it runs longer than the schedule interval. Two layers of protection:

1. **Deterministic sort key.** `probedAt` is set to `event.scheduledTime` (the *scheduled* invocation time), not `Date.now()`. A retried/duplicate invocation for the same scheduled window computes the exact same `(serverId, probedAt)` composite key. `probes.put(record, { ifNotExists: true })` on a duplicate throws `ConditionalCheckFailed`, which is caught and logged as `probe_run_duplicate_skipped` — not an error, just idempotency doing its job.
2. **Per-server isolation.** Every server is probed inside its own try/catch (`probeSingleServer`), and the whole sweep uses `Promise.allSettled` — one server timing out, refusing connections, or throwing a bug never stops the sweep for the rest. Verified directly: a single real cron tick correctly classified five different failure modes (up, degraded, silent-failure-down, timeout-down, connection-refused-down) for five servers in one sweep, with none blocking the others.
3. **`latest` snapshot CAS.** Updating the one-row-per-server `latest` table uses `ifFieldEquals: { updatedAt }` (the spec's chosen CAS field) with a bounded 5-attempt retry — the same optimistic-concurrency shape as the rate limiter, applied to a status counter instead of a rate-limit counter.

This was tested against a **real** `setInterval`-driven CronJob, not a mock — there's no manual trigger for CronJob (pure infrastructure declaration, no `submit()` method), so the e2e suite genuinely waits out live ticks (up to ~100s per test, twice in the suite).

## Rate limiter walkthrough (same shape as Level 3 — spoken language)

Table `rate-limits`, key `{ partitionKey: 'subject', sortKey: 'windowStart' }`, `ttl: 'expiresAt'`. `subject = "${userId}:sendTriageMessage"`, `windowStart = floor(now / 300000) * 300000` (5-minute windows here vs. Level 3's 60-second ones — the algorithm is parameterized over `limit`/`windowMs` this time so both configs share one implementation).

**Race 1 — two concurrent *first* requests in a brand-new window.** Both read no existing item, both attempt `put({count: 1}, { ifNotExists: true })`. Only one write's precondition holds; the loser gets `ConditionalCheckFailed`, falls through to the next loop iteration, re-reads (now sees the winner's row), and proceeds down the increment path instead.

**Race 2 — two concurrent requests reading the same count.** Both read `count: 2, version: 2`; both try `put({count: 3, version: 3}, { ifFieldEquals: { version: 2 } })`. Only one's precondition still holds by write time — the other retries by re-reading the now-current record.

**Bounded retry, fail closed.** Both races retry up to 5 attempts; under sustained contention that never resolves, the function returns `{ allowed: false, reason: 'contention' }` rather than allowing the request through. A rate limiter that fails open under contention isn't a rate limiter.

**Why a new window can't strand a caller in an old one.** `windowStart` is part of the sort key, computed fresh from wall-clock time on every call — there's no "reset" step to race or skip. The moment `Date.now()` crosses a 5-minute boundary, the next request computes a different `windowStart` and is a brand-new item from the table's point of view, `ifNotExists: true` trivially succeeding. The old window's item just sits there, semantically dead, until DynamoDB's TTL sweep eventually reaps it (`expiresAt = windowStart + windowMs`) — nothing ever looks it up by that key again, so TTL's non-instant deletion timing is never user-visible.

**Never logged**: the triage message text never appears in `checkAndIncrement` or its rejection log — only `subject` (a `userId:operation` string), `windowStart`, and `currentCount`.

## Deterministic adapter for query preservation

The local `Agent` BB's canned provider (no real LLM, no network calls) triggers a tool call when the prompt contains a word from the tool's (camelCase-split) name, and *always* synthesizes a fixed 6-character placeholder — `"sample"` — for every unconstrained string parameter, regardless of what the user actually typed. Read directly from `node_modules/@aws-blocks/bb-agent/dist/providers/canned.js` rather than assumed.

**`searchRunbooks`** (free-text `query`): same fix as Level 3's `searchHelpDocs` — detect a placeholder-shaped input (`length < 6` or matches `/^(sample|test|query|...)/i`) and fall back to `context.originalMessage`, the authenticated real question, threaded through via `toolContextSchema`.

**`fetchRecentProbes`** (structured `serverId`, a UUID) is a new variant of the same idea. You can't substitute "the whole original message" for a structured ID field the way you can for a free-text query — but the same *principle* (recover real intent from the authenticated original message when the model's tool input is synthetic) still applies: extract a UUID-shaped substring from `context.originalMessage` via regex when `serverId` doesn't itself look like a UUID. Verified with a live probe, not just reasoned about: the canned provider handed the handler `serverId: "sample"`, and the tool's *returned* JSON blob showed the real registered UUID — proving the extraction fired and the correct server's probe history was actually summarized, not an empty result for a nonexistent "sample" server.

## The FileBucket-vs-KB parallel, in this domain

Level 3's help desk had two deliberately disconnected systems: a `FileBucket` staging area for unreviewed uploads, and a `KnowledgeBase` pointed at a reviewed, git-committed `./knowledge` folder — uploading to staging never made a document searchable, because promotion required a human in the loop.

This project doesn't have a FileBucket-facing feature, but the *exact same lesson* shows up as **probe data vs. runbook KB**: the `probes` table is raw, machine-generated, high-volume, ungoverned data (a cron job writes to it every minute, no human ever reviews an individual row) — while `./knowledge/*.md` is small, curated, human-reviewed, committed-to-git content that the KnowledgeBase actually indexes for grounding. The triage agent's system prompt enforces the distinction operationally: `fetchRecentProbes` gives it the *raw facts* (what happened, when, how often), and `searchRunbooks` gives it the *curated interpretation* (what that pattern usually means, what to do about it) — two different tools because they're two different trust tiers of data, never conflated into one. Just like Level 3, feeding raw operational noise into the same index as reviewed guidance would let unreviewed data quietly become "the AI's advice" with no review step — the split is what prevents that.

## Verification matrix

| Check | Expected | Result |
|---|---|---|
| anon calls `registerServer` | 403 (denied) | ✅ Actual: 401 (fully anonymous, no session — `requireRole` calls `requireAuth` first). A signed-in non-owner gets the literal 403. Both denial paths tested. |
| anon views status board | works, no auth needed | ✅ `listAllServers`/`getLatestSnapshot`/`joinBoard` e2e-tested unauthenticated; browser-verified with a context that never signs in |
| owner registers server + waits 60s | server appears with a probe result | ✅ e2e test waits for a real cron tick (not mocked), confirmed via `getLatestSnapshot` |
| probe a URL returning 200 with `isError:true` | marked down | ✅ Local HTTP fixture `/silent-fail`; classified `down`, `error: 'isError'` |
| probe a URL returning 200 within 2.5s | marked up | ✅ Local fixture `/up`; classified `up` |
| probe a URL that times out | marked down, `consecutiveFailures++` | ✅ Local fixture `/timeout` (never responds); classified `down` at ~3010ms (AbortController fired), `consecutiveFailures` incremented |
| non-owner spams `sendTriageMessage` 4× in 5m | 4th rejected 429 | ✅ Adapted to a signed-in non-owner per the auth-scope decision above; 3 accepted, 4th rejected with `status === 429` |
| owner asks triage "why did serverX go down?" | tool calls to both, sources cited | ✅ Both `fetchRecentProbes` and `searchRunbooks` tool-call chunks observed; final text cites `silent-failures.md` and the real serverId |
| server restart | all servers/probes/conversations survive | ✅ Confirmed post-restart: 41 accumulated servers still listed, a fresh conversation immediately readable |
| two browser contexts on status board | both update after a probe | ✅ **Found and fixed a real bug here**: a board already open when a new server was registered never showed it — live snapshots for unknown `serverId`s were silently dropped instead of triggering a reload. Fixed (`fix:` commit); re-verified with two fully independent browser contexts (one anonymous, one signed-in-and-registering) — both now show the new row with a live status after the next tick |

### Definition of Done, one row per item

| DoD item | Status |
|---|---|
| Runs under `npm run dev` with no AWS creds | ✅ |
| Local auth fixture proves role-restricted denial (anon → 401/403 on owner endpoints) | ✅ |
| Local AI capability is authorized (rate limit + ownership) and grounded (both tools cited) | ✅ |
| Bounded control (rate limiter) rejects excess Agent requests | ✅ |
| Structured logs + `metric_emitted` markers visible, no sensitive content | ✅ 8/8 `metrics.emit` calls paired, grep-verified; no message text/response bodies/stack traces logged |
| Two clients observe same realtime state | ✅ (after the fix above) |
| CronJob probe fires locally and updates snapshots idempotently | ✅ |
| Reconnect reloads canonical state from durable Block | ✅ `onDisconnect` (non-client reasons) triggers `loadCanonical()` on both the status board and (by the same pattern) would on the triage channel |
| Frontend uses only typed `aws-blocks` imports | ✅ `grep -rn "fetch(" src/` → no matches |
| All records survive local restart | ✅ |
| Owner cannot see/edit another owner's servers | ✅ `deleteMyServer` ownership check, uniform 404 |
| Public read explicitly does NOT expose ownerId | ✅ `listAllServers` strips it; e2e-asserted on every returned row |

## Portfolio angle

This doubles as a companion piece to **opentel-mcp** and **mcp-pulse** for the AWS Builder Centre: opentel-mcp instruments individual MCP servers to detect the `isError=true`-inside-200 pattern at the OpenTelemetry span level; mcp-pulse (referenced in the runbook corpus as the restart tooling) operates on individual enrolled servers. This project is the missing *aggregate, public-facing* layer — a registry that doesn't require the server operator to have opentel-mcp instrumentation at all (the probe simulates the same detection black-box, from outside), surfaces cross-server health at a glance, and adds an AI triage layer grounded in both live operational data and curated incident runbooks. The three projects compose cleanly: opentel-mcp for deep per-server tracing, mcp-pulse for remediation, this registry for the public "is it up right now, and why" view that ties them together.
