# MCP Server Health Registry

Open Project for the AWS UG Madurai — DevTool Month sprint
(June 2026). Public health registry for MCP (Model Context
Protocol) servers. Owners register their MCP server, a scheduled
probe records uptime and detects the "silent failure" pattern
(HTTP 200 with `isError: true` in the JSON-RPC body), and a public
realtime status board shows current state. Owners can triage
incidents with a rate-limited AI assistant grounded in runbooks
and probe history.

## Demo

Walkthrough video is in the shared submissions folder:

**https://drive.google.com/drive/folders/1NGSGSowGD2VaY-U_5YbiDrSdT8UazAAX?usp=sharing**

## Why this exists

The MCP ecosystem has no public health signal. MCP servers can
return HTTP 200 with a JSON-RPC error body — a silent failure that
generic HTTP monitors count as success. This registry probes
registered servers every minute, detects the silent-failure
pattern, and publishes a public board plus an owner-only AI
triage assistant.

Companion tools: [`opentel-mcp`](https://www.npmjs.com/package/opentel-mcp)
(OpenTelemetry instrumentation for the same pattern) and
`mcp-pulse` (Telegram-based health notifier).

## Blocks used

| Block | Why |
| ----------------- | ---------------------------------------------------------------- |
| AuthCognito | Owner group; public reads do not require auth |
| DistributedTable | Servers, probes (time series), latest snapshot, rate limits |
| CronJob | `rate(1 minute)` probe sweep across all registered servers |
| Realtime | Public status board channel + owner-only triage channels |
| KnowledgeBase | Runbook corpus over `./knowledge/*.md` |
| Agent | Incident triage with `searchRunbooks` + `fetchRecentProbes` |
| Logger, Metrics | Structured events + paired metric-emission markers |

## Trust tiers

| Anyone (no auth) | Authenticated `owner` group |
| ------------------------- | ------------------------------- |
| listAllServers | registerServer |
| getLatestSnapshot | listMyServers |
| joinBoard (WebSocket) | deleteMyServer |
| | createTriageConversation |
| | sendTriageMessage |
| | getTriageChannel |

Public reads return servers WITHOUT `ownerId`. Every owner method
calls `auth.requireRole(context, 'owner')` on the backend.

## Silent-failure detection

The probe classifies each response into `up | degraded | down`
and specifically catches HTTP 200 with `isError: true` in the
body — the pattern `opentel-mcp` exists for. See
`aws-blocks/index.ts` for the full classifier.

## Idempotent probe pipeline

CronJob handlers can run more than once (EventBridge Scheduler
delivers at-least-once in production). Probe rows are keyed with
`probeRun = event.scheduledTime` and inserted with
`ifNotExists: true`. A duplicate tick for the same scheduled minute
throws `ConditionalCheckFailed`, which the handler catches and
silently skips — the earlier row is durable.

## Rate limiter

3 triage messages per 5 minutes per user, composed from a
DistributedTable. Same conditional-write pattern as Level 2 and
Level 3. Rate-limit rejection happens BEFORE the Agent is invoked.

## Seed the local owner fixture

```powershell
cd mcp-health-registry
npx tsx scripts/seed-owner.ts
```

Creates `demo-owner` (password `Demo1234!`) and adds it to the
`owner` group. Idempotent. Sign in with the username `demo-owner`
(not the email attribute). Restart the dev server after seeding —
the AuthCognito local mock caches state at boot.

## Run locally

```powershell
npm install
npx tsx scripts/seed-owner.ts
npm run dev
```

Open http://localhost:3000. The status board is public — no
sign-in required. Sign in as `demo-owner` to register servers or
use the triage chat.

## Data reset

`.bb-data/` holds servers, probes, latest snapshots, rate-limit
windows, and auth state. Delete to reset. Re-run
`scripts/seed-owner.ts` to restore the demo owner.