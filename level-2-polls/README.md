# Live Polls

Level 2 track for the AWS UG Madurai — DevTool Month sprint
(June 2026). Realtime multi-user poll app on
[`@aws-blocks/blocks`](https://www.npmjs.com/package/@aws-blocks/blocks).

## Demo

Walkthrough video is in the shared submissions folder:

**https://drive.google.com/drive/folders/1NGSGSowGD2VaY-U_5YbiDrSdT8UazAAX?usp=sharing**

## What it does

Any signed-in user creates a poll (question, 2–6 options, close
time). Signed-in users vote once per poll; live tallies update in
every connected client within about a second. Closed polls reject
new votes.

## Blocks used

| Block | Why |
| ------------------ | ------------------------------------------------------ |
| AuthBasic | Poll creators + voters |
| DistributedTable | Polls, votes, results snapshots |
| Realtime | Live tally updates per poll |
| CronJob | Auto-close polls at their configured `closesAt` time |

## Concurrency guarantee — the one-vote-per-user algorithm

Two calls from the same user racing to vote must produce exactly
one accepted vote and one rejection with the tally reflecting a
single count. The algorithm that guarantees this:

1. Authenticate the caller; capture server-side `votedAt`
2. Load the poll; reject if missing, closed, or past `closesAt`
3. Validate `optionId` belongs to this poll
4. Reserve the vote: `votes.put(record, { ifNotExists: true })`
5. On `ConditionalCheckFailed`, return `already-voted` (do NOT
   publish a tally)
6. Re-read the poll; if it closed at or before `votedAt`,
   conditionally delete this exact reservation and reject
7. Increment poll revision with `ifFieldEquals: { revision }`,
   bounded retry with jitter
8. Compute and publish canonical tally tagged with the successful
   revision

Verified with two truly-concurrent `Promise.all` votes from the
same user via raw JSON-RPC with independent cookie jars: exactly
one accepted, tally counted once.

## Run locally

```powershell
cd level-2-polls
npm install
npm run dev
```

Open http://localhost:3000. Sign up in a normal window and an
incognito window. Create a poll with a close time ~3 minutes out
so the CronJob sweep fires during the demo.

Test suite (22 e2e tests including concurrency and CronJob
verification):

```powershell
npm run test:e2e
```

## Data reset

`.bb-data/` holds polls, votes, and session state. Delete to reset.