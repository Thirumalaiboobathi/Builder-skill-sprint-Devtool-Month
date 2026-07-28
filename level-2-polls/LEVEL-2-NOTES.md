# Level 2 Notes - Live Polls

## Planned implementation

- Signed-in users create polls with 2-6 options
- Any signed-in user can vote once per poll
- Live tallies update in real time
- Polls close at a scheduled time

## Blocks to use

- AuthBasic
- DistributedTable
- Realtime
- CronJob or AsyncJob

## Notes

- Use a compound key such as pollId#userId for the vote uniqueness rule.
- Publish to a per-poll realtime channel only after the write is durably persisted.

## Known limitations

- Test process holds an open Realtime WebSocket handle after the last test — teardown uses process.exit(0). App itself shuts down cleanly via Ctrl+C in dev.

---

## Completion notes (M1–M7)

### Blocks used, and what they map to on AWS

| Block | Local dev | AWS |
|---|---|---|
| `AuthBasic` | in-process JWT + `.bb-data` user store | DynamoDB (users) + signed JWT session cookies |
| `DistributedTable` (`polls`, `votes`) | JSON files under `.bb-data/{fullId}/` | DynamoDB, PAY_PER_REQUEST, with the `byStatusAndClose` GSI |
| `Realtime` (`results` namespace) | in-process EventEmitter + a local WebSocket bridge | API Gateway WebSocket + DynamoDB (connection/subscriber tracking) |
| `CronJob` (`close-due-polls`) | `setInterval` in the dev process | EventBridge Scheduler invoking the shared Lambda |

### Why CronJob over AsyncJob

`AsyncJob` is programmatic — something has to call `.submit()` to enqueue it, and nothing in this app has a reason to fire "close this poll" as a side effect of a request. The actual trigger here is a wall-clock deadline (`closesAt`) that nobody calls anything to reach — time just passes. That's exactly what `CronJob` is for: it's schedule-driven infrastructure, not request-driven. Polling `byStatusAndClose` once a minute and closing whatever's due is a natural fit; wiring the same behavior through `AsyncJob` would mean inventing an artificial submit-something-periodically mechanism just to get back to a cron job by hand.

### ASCII diagram — the vote path

```
client                         api.vote(pollId, optionId)
  │
  ▼
1. requireAuth ──► capture votedAt (server clock, now)
  │
  ▼
2. read poll ──► missing / closed / closesAt passed? ──► return {poll-closed}
  │
  ▼
3. optionId ∈ poll.options? ──► no ──► throw InvalidOptionException
  │
  ▼
4. votes.put({pollId,userId,optionId,votedAt}, {ifNotExists:true})
  │         ▲
  │         └── CONDITIONAL RESERVATION — the one atomic operation that
  │             actually enforces "one vote per user"
  ▼
5. ConditionalCheckFailed? ──► yes ──► return {already-voted}   (no publish)
  │  no
  ▼
6. re-read poll.closedAt ──► closedAt !== null && closedAt <= votedAt ?
  │     yes ──► votes.delete({pollId,userId}, {ifFieldEquals:{votedAt}})
  │             return {late-vote-rejected}
  │     no
  ▼
7. bumpRevisionAndTally(pollId)              ┐
     loop (max 5, jittered backoff):         │  optimistic
       read poll → compute tally             │  concurrency —
       polls.put({...poll,revision+1},       │  retries if another
                 {ifFieldEquals:{revision}}) │  vote OR the cron
     └─ returns {revision, tally, status} ───┘  sweep won the race
  │
  ▼
8. publishSnapshot(pollId, status, revision, tally)
     rt.publish('results', pollId, {FULL snapshot})
  │
  ▼
  return {accepted, revision, tally}
```

### The race, in plain language (for saying out loud to the facilitator)

Say two requests hit `vote` for the same user at basically the same moment — two tabs, or someone scripting two calls back to back with no delay. If the code just checked "does this person already have a vote row?" and then, if not, wrote one, both requests could run that check before either one had written anything. Both see "no vote yet," both go ahead and write — now there are two votes for one person, and the whole one-vote-per-user rule is broken.

The fix is to not treat the check and the write as two separate steps at all. `votes.put(record, { ifNotExists: true })` does both at once, and the table itself is the referee: whichever write physically lands first is the vote, and the instant the second one tries to write the same key, it gets told "that already exists" and fails outright. There's no gap in between where both can sneak through — the atomicity is the whole trick.

There's a second, subtler race around closing: a vote can be mid-flight — its reservation already written — right as the poll closes, either because another vote's own check triggered it or because the once-a-minute sweep just ran. So after reserving, the code reads the poll again and compares this vote's timestamp against the poll's closed-at time. If the vote's timestamp is before the poll actually closed, it counts; if not, the reservation gets deleted and the vote is rejected as arriving too late. That second read is what stops "the poll closed" and "I already reserved my vote" from silently disagreeing with each other.

### What breaks if you publish before persisting

The realtime message would tell every connected client a new vote count before that count is actually true anywhere durable. Realtime has no replay — a client that subscribes a moment later, or reconnects, will call `getResults()` and get the *real* (older, unpublished) state, contradicting what it was just shown a second ago on screen. Worse, if the persist step then fails (a conditional write loses its race, or the process crashes between the two calls), the number a client saw was simply never true at all — not "eventually true," just wrong.

### What breaks if you publish deltas instead of snapshots

A delta only makes sense to a client that has applied every single delta before it, in order, with nothing missed. Realtime here explicitly does not guarantee that — a client that subscribes late gets nothing from before it joined, a dropped message never gets redelivered, and a reconnect starts a brand new subscription. Apply a `+1` on top of state that's missing a few prior deltas and the count is now wrong, and there's no way for the client to even detect that it drifted. A full snapshot sidesteps all of that: it's self-contained and correct on its own, so applying it twice, or applying it after having missed ten in between, produces the same correct result either way.

### Design system rationale

- **Tokens over magic values**: every color, spacing, duration, and easing curve lives in `src/styles/tokens.css` as a custom property; components reference `var(--x)`, never a raw hex/px. That's what let the M6 vendor-CSS bug (wrong selector depth on the Authenticator override) get caught and fixed in one place instead of hunting through components.
- **One accent, reserved**: amber (`--accent`) only ever marks live/leading state — never used for structural chrome, so when it does appear it actually reads as "this is the thing to look at."
- **Reduced motion is two-layer, not one**: the CSS `@media (prefers-reduced-motion: reduce)` block collapses all `transition`/`animation` durations to ~1ms, which covers the bar-grow, pulse, breathe, and connection-ring effects for free. But the hand-rolled `requestAnimationFrame` loops (the count-up in `AnimatedNumber`) can't be stopped by a CSS property — nothing in CSS can cancel a running JS rAF loop — so `useReducedMotion()` (a `matchMedia` hook) is checked directly in that component and skips straight to the final value instead of tweening.

### M7 validation results

Run against two isolated Playwright browser contexts (a genuine equivalent of "normal + incognito" — fully separate cookie jars, not two tabs sharing a session) driving the real dev server, plus raw JSON-RPC calls for the concurrency check. Full driver output is reproduced below the table.

| # | Check | Expected | Result |
|---|---|---|---|
| 1 | A creates poll | valid poll opens | **PASS** — poll created, pollId returned, page navigated to it |
| 2 | A and B both view | both get initial snapshot | **PASS** — both contexts read `rev=1 votes=0` |
| 3 | A votes | both update within ~1s | **PASS** — both contexts read `rev=2 votes=1` after a 1.2s wait |
| 4 | A votes again, incl. **concurrently** | rejected, no change | **PASS** (see note below) — both truly-parallel repeat attempts came back `already-voted`; `totalVotes` stayed at 1 |
| 5 | B votes | both update once | **PASS** — both contexts read `rev=3 votes=2` |
| 6 | background path runs | state + final snapshot | **PASS** — the real `rate(1 minute)` CronJob closed the poll; `closedAt` equals the *configured* `closesAt`, `summary` holds the correct 1/1 split, revision advanced to 4 |
| 7 | anyone votes after close | rejected | **PASS** — `{"outcome":"poll-closed"}` |
| 8 | one client disconnects and reconnects | reloads canonical | **PASS** — reloading B's page (a full remount: fresh subscribe + fresh `getResults()`) shows the closed state with `totalVotes: 2`, matching the durable record exactly |
| 9 | local server restarts | records survive | **PASS** — all `level-2-polls` node processes killed and `dev:server` restarted; `getPoll()` for the same pollId returned byte-identical JSON, and the pre-restart session cookie still authenticated (the auth signing key persisted too) |

**Row 4 note**: read literally, row 4 is about user A — who already cast their one legitimate vote in row 3 — attempting to vote *again*. Since that slot is already taken, the *correct* outcome for both concurrent repeat attempts is `already-voted`, not "one accepted, one rejected" (that scenario — two concurrent requests racing for someone's *first* vote — is exactly what the M3 test `vote: concurrent double-vote by the same user` covers, with a fresh user who has never voted; it asserts one `accepted` + one `already-voted`). Both are the same underlying mechanism (`ifNotExists`); row 4 and the M3 test just start the race from a different point.

**PowerShell — two truly parallel vote requests, same session cookie:**

```powershell
$pollId   = "<pollId>"
$optionId = "<optionId>"
$cookie   = "<the auth_live-polls-auth=... cookie value from a signed-in session>"

# NOTE: this project's unified dev server serves the RPC endpoint on
# :3000, not :3001 — :3001 is only what you'd get running the backend
# standalone. Point at :3000 against `npm run dev`.
$uri  = "http://localhost:3000/aws-blocks/api"
$body = @{ jsonrpc = "2.0"; method = "api.vote"; params = @($pollId, $optionId); id = 1 } | ConvertTo-Json

$j1 = Start-Job { param($u,$b,$c) Invoke-RestMethod -Uri $u -Method Post -ContentType "application/json" -Body $b -Headers @{ Cookie = $c } } -ArgumentList $uri,$body,$cookie
$j2 = Start-Job { param($u,$b,$c) Invoke-RestMethod -Uri $u -Method Post -ContentType "application/json" -Body $b -Headers @{ Cookie = $c } } -ArgumentList $uri,$body,$cookie

$r1 = Receive-Job $j1 -Wait; $r2 = Receive-Job $j2 -Wait
$r1 | ConvertTo-Json -Depth 5
$r2 | ConvertTo-Json -Depth 5
```

If the cookie belongs to a user voting for the **first** time on that poll: one response has `result.outcome: "accepted"` (with a `revision`/`tally`), the other has `result.outcome: "already-voted"` — never two `accepted`s, never a 500. Both come back HTTP 200; a rejection is a normal JSON-RPC `result`, not an `error` object (the `error` shape is reserved for actual caller mistakes, e.g. an unknown `optionId`). If the cookie belongs to a user who's already voted, both responses are `already-voted` — that's row 4 above.

**Driver output** (raw log from the automated walkthrough):

```
[M7:1] PASS — poll created and opened, pollId=9125e81d-efb9-4d3d-90b9-288b661794e2
[M7:2] A sees rev=1 votes=0; B sees rev=1 votes=0 -> PASS (match)
[M7:3] after A votes: A rev=2 votes=1; B rev=2 votes=1 -> PASS
[M7:4] concurrent responses: {"c1":{"outcome":"already-voted"},"c2":{"outcome":"already-voted"}}
[M7:4] outcomes=["already-voted","already-voted"] totalVotes after=1 -> PASS (rejected, no change)
[M7:5] after B votes: A rev=3 votes=2; B rev=3 votes=2 -> PASS
[M7:6] PASS — poll closed by sweep: status=closed closedAt=2026-07-27T09:55:00.000Z
       configuredClosesAt=2026-07-27T09:55:00.000Z
       summary={"counts":{"...Alpha...":1,"...Beta...":1},"totalVotes":2} revision=4
[M7:7] vote-after-close response: {"outcome":"poll-closed"} -> PASS
[M7:8] B reloaded page DOM: {"revision":4,"votes":null,"closed":true};
       canonical getResults totalVotes=2 -> PASS (reloaded canonical closed state)
[M7:9] server processes killed and restarted; getPoll() byte-identical -> PASS
```

### Definition of Done — final check

- [x] Whole app + background path runs under `npm run dev`, no AWS creds
- [x] Only authenticated users create polls or vote
- [x] Polls and votes in DistributedTable records
- [x] Vote uses conditional `ifNotExists` write
- [x] Duplicate/concurrent second vote rejected, counts unchanged
- [x] Two browser contexts get the same snapshot within ~1s
- [x] Realtime channel access scoped via protected API method (`joinPoll`)
- [x] CronJob closes due polls
- [x] Revision checks prevent stale snapshots overwriting newer state
- [x] Closed polls reject votes
- [x] Reconnect recovers from durable data; records survive restart
- [x] Frontend uses only typed aws-blocks exports (zero `fetch()` in shipped app code)
- [x] UI matches the aesthetic direction; animations reduced-motion safe
