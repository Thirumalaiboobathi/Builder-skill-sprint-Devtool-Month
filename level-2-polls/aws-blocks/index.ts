/**
 * Backend — aws-blocks/index.ts
 *
 * Live Polls: authenticated poll creation, one-vote-per-user with
 * conditional writes, realtime revisioned tallies, and scheduled close.
 *
 * This file defines the API, auth, data model, and real-time channels.
 * The frontend imports these exports directly via `import { ... } from 'aws-blocks'`.
 *
 * ─── IMPORTANT ───────────────────────────────────────────────────────────────
 * Do NOT use local files, in-memory arrays, or local databases for persistence.
 * Use Building Blocks for cloud persistence and other common cloud abstractions.
 * They work locally with automatic mocks and deploy to AWS with zero configuration.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * M5 status: everything is wired — auth, poll creation/read, conditional
 * voting, realtime revisioned tallies, and the CronJob background close.
 */
import { ApiNamespace, Scope, AuthBasic, DistributedTable, Realtime, CronJob } from '@aws-blocks/blocks';
import { isBlocksError, ApiError } from '@aws-blocks/core';
import { DistributedTableErrors } from '@aws-blocks/bb-distributed-table';
import { z } from 'zod';

const scope = new Scope('live-polls');

// ─── Auth ────────────────────────────────────────────────────────────────────
const auth = new AuthBasic(scope, 'auth', {
  passwordPolicy: { minLength: 8 },
  crossDomain: process.env.BLOCKS_SANDBOX === 'true',
});
export const authApi = auth.createApi();

// ─── Data ────────────────────────────────────────────────────────────────────
// Zod schema = runtime validation + TypeScript types + DynamoDB table shape.
const pollOptionSchema = z.object({
  optionId: z.string(),
  label: z.string(),
});

const pollSummarySchema = z.object({
  counts: z.record(z.string(), z.number()),
  totalVotes: z.number(),
});

const pollSchema = z.object({
  pollId: z.string(),                 // partition key
  ownerId: z.string(),                // server-derived — never trust client input
  question: z.string(),
  options: z.array(pollOptionSchema),
  status: z.enum(['open', 'closed']),
  closesAt: z.string(),               // ISO deadline, client-chosen at creation
  closedAt: z.string().nullable(),    // effective close time, set by the M5 sweep
  createdAt: z.string(),
  revision: z.number().int().nonnegative(), // monotonic — concurrency + snapshot ordering
  summary: pollSummarySchema.nullable(),    // final tally, filled in by M5
});

const polls = new DistributedTable(scope, 'polls', {
  schema: pollSchema,
  key: { partitionKey: 'pollId' },
  indexes: {
    // Lets the M5 CronJob sweep find due polls with a query instead of a
    // full-table scan: status='open', closesAt <= now.
    byStatusAndClose: { partitionKey: 'status', sortKey: 'closesAt' },
  },
});

// Client-supplied fields only. ownerId/pollId/status/closedAt/createdAt/
// revision/summary are never accepted from the frontend — they're
// derived/generated server-side in createPoll below.
const createPollInput = z.object({
  question: z.string().trim().min(1, 'Question is required').max(280),
  options: z
    .array(z.string().trim().min(1, 'Options cannot be empty').max(120))
    .min(2, 'A poll needs at least 2 options')
    .max(8, 'A poll can have at most 8 options'),
  closesAt: z.string(),
});

type PollOption = z.infer<typeof pollOptionSchema>;
type PollSummary = z.infer<typeof pollSummarySchema>;

// One record per (pollId, userId) is the entire enforcement mechanism for
// "one vote per user" — see the `ifNotExists` reservation in vote() below.
const voteSchema = z.object({
  pollId: z.string(),   // partition key
  userId: z.string(),   // sort key
  optionId: z.string(),
  votedAt: z.string(),  // server-generated ISO — never client-supplied
});

const votes = new DistributedTable(scope, 'votes', {
  schema: voteSchema,
  key: { partitionKey: 'pollId', sortKey: 'userId' },
});

// ─── Realtime ────────────────────────────────────────────────────────────────
// Full snapshots only — see publishSnapshot below for why a delta would break
// reconnecting/retrying clients.
const resultSnapshotSchema = z.object({
  pollId: z.string(),
  counts: z.record(z.string(), z.number()),
  totalVotes: z.number(),
  status: z.enum(['open', 'closed']),
  revision: z.number(),
  updatedAt: z.string(),
});

const rt = new Realtime(scope, 'polls', {
  namespaces: {
    // One channel per pollId within this namespace — see joinPoll below.
    results: Realtime.namespace(resultSnapshotSchema),
  },
});

/**
 * Broadcast the current tally as a FULL snapshot, never a `+1` delta.
 * Deltas require every subscriber to have applied every prior message in
 * order with no gaps — impossible to guarantee here, since Realtime has no
 * buffering (a client that subscribes late, drops a message, or reconnects
 * mid-poll would silently drift). A full snapshot tagged with `revision` is
 * idempotent: applying the same one twice, or applying an old one after a
 * new one, is a no-op on the client (see the `revision > lastApplied` guard
 * in the frontend), so replays and re-publishes on reconnect are harmless.
 */
async function publishSnapshot(pollId: string, status: 'open' | 'closed', revision: number, tally: PollSummary) {
  await rt.publish('results', pollId, {
    pollId,
    counts: tally.counts,
    totalVotes: tally.totalVotes,
    status,
    revision,
    updatedAt: new Date().toISOString(),
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Canonical tally: query the vote partition for this poll (never scan) and
 * count optionIds. If the poll has closed, a vote only counts if it landed
 * strictly before closedAt — this is what makes the tally consistent with
 * the late-vote rejection in vote() step 6 below, even though the
 * reservation for a rejected vote's row is deleted (belt-and-suspenders:
 * a vote row that somehow survived past closedAt still can't be counted).
 */
async function computeTally(pollId: string, options: PollOption[], closedAt: string | null): Promise<PollSummary> {
  const counts: Record<string, number> = {};
  for (const option of options) counts[option.optionId] = 0;

  let totalVotes = 0;
  for await (const vote of votes.query({ where: { pollId: { equals: pollId } } })) {
    if (closedAt !== null && !(vote.votedAt < closedAt)) continue;
    if (!(vote.optionId in counts)) continue; // defensive — should never happen
    counts[vote.optionId]++;
    totalVotes++;
  }
  return { counts, totalVotes };
}

const MAX_REVISION_RETRIES = 5;

/**
 * Bump the poll's revision counter with optimistic concurrency (step 7) and
 * compute the fresh tally under that revision (step 8). Two votes landing
 * close together are both trying to increment the same counter — a classic
 * compare-and-swap conflict — so this reads, computes, and writes in a
 * bounded retry loop with a little jitter instead of assuming the first
 * attempt wins.
 *
 * Returns the poll's actual `status` as read on the winning attempt — NOT
 * assumed to be 'open' by the caller. A vote can legitimately still be
 * mid-flight here when the M5 cron sweep closes the same poll out from
 * under it (this function's own retry-on-conflict is what lets that
 * resolve safely); if that happens, this vote's CAS retry re-reads the
 * poll as 'closed' and must report that back so the caller publishes a
 * snapshot matching what's actually persisted, never a stale 'open'.
 */
async function bumpRevisionAndTally(
  pollId: string,
): Promise<{ revision: number; tally: PollSummary; status: 'open' | 'closed' }> {
  for (let attempt = 0; attempt < MAX_REVISION_RETRIES; attempt++) {
    const poll = await polls.get({ pollId });
    if (!poll) throw new ApiError('Poll not found', 404, { name: 'PollNotFoundException' });

    const tally = await computeTally(pollId, poll.options, poll.closedAt);
    const nextRevision = poll.revision + 1;

    try {
      await polls.put({ ...poll, revision: nextRevision }, { ifFieldEquals: { revision: poll.revision } });
      return { revision: nextRevision, tally, status: poll.status };
    } catch (e) {
      if (isBlocksError(e, DistributedTableErrors.ConditionalCheckFailed)) {
        // Someone else (another vote, or the M5 cron sweep) wrote a new
        // revision between our read and our write. Back off briefly with
        // jitter (avoids a synchronized retry stampede) and try again with
        // a fresh read — do NOT reuse the stale `poll`/`tally` we just computed.
        await sleep(20 + Math.random() * 60);
        continue;
      }
      throw e;
    }
  }
  throw new ApiError('Too many concurrent votes on this poll — please retry', 409, {
    name: 'RevisionConflictException',
  });
}

// ─── Background close (M5) ──────────────────────────────────────────────────
type Poll = z.infer<typeof pollSchema>;

/**
 * Close one due poll. Idempotent: if another sweep tick or an in-flight
 * vote's own revision bump already closed this poll (or otherwise advanced
 * its revision) since the caller's query returned it, the conditional put
 * below fails harmlessly and this is a no-op — EventBridge delivers
 * schedules at-least-once, and overlapping invocations are expected if a
 * sweep tick runs long, so this MUST tolerate being called more than once
 * for the same due poll.
 */
async function closeDuePoll(poll: Poll) {
  // closedAt is the CONFIGURED deadline (poll.closesAt), never "now" — this
  // is what keeps the close consistent with vote()'s own checks: any vote
  // that got past step 2 necessarily has votedAt < closesAt, so it will
  // always still count once closedAt === closesAt, regardless of exactly
  // when this sweep tick happens to run relative to that deadline.
  const closedAt = poll.closesAt;
  const tally = await computeTally(poll.pollId, poll.options, closedAt);
  const closedPoll: Poll = {
    ...poll,
    status: 'closed',
    closedAt,
    revision: poll.revision + 1,
    summary: tally,
  };

  try {
    await polls.put(closedPoll, { ifFieldEquals: { revision: poll.revision } });
  } catch (e) {
    if (isBlocksError(e, DistributedTableErrors.ConditionalCheckFailed)) {
      // Already closed (or otherwise advanced) by a concurrent sweep tick
      // or vote — nothing left for this invocation to do.
      return;
    }
    throw e;
  }

  await publishSnapshot(poll.pollId, 'closed', closedPoll.revision, tally);
}

/**
 * Sweeps due polls on a schedule and closes them. Queries the
 * byStatusAndClose index (status='open', closesAt <= now) instead of
 * scanning the whole table — the index exists specifically for this query.
 */
new CronJob(scope, 'close-due-polls', {
  schedule: 'rate(1 minute)',
  description: "Closes polls whose deadline has passed and publishes each poll's final snapshot",
  handler: async () => {
    const now = new Date().toISOString();
    for await (const poll of polls.query({
      index: 'byStatusAndClose',
      where: { status: { equals: 'open' }, closesAt: { lessThanOrEqual: now } },
    })) {
      await closeDuePoll(poll);
    }
  },
});

// ─── API ─────────────────────────────────────────────────────────────────────
export const api = new ApiNamespace(scope, 'api', (context) => ({
  async whoAmI() {
    const user = await auth.getCurrentUser(context);
    return user ? { username: user.username } : null;
  },

  /**
   * Create a poll. ownerId/pollId/status/createdAt/revision are all
   * server-generated — the caller only supplies question/options/closesAt.
   */
  async createPoll(question: string, options: string[], closesAt: string) {
    const user = await auth.requireAuth(context);

    const parsed = createPollInput.safeParse({ question, options, closesAt });
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message ?? 'Invalid poll', 400, {
        name: 'ValidationException',
      });
    }

    // "Uniquely-identified options": each option gets its own server-generated
    // optionId, and duplicate labels are rejected so two options can't both
    // read e.g. "Yes" and silently merge in the UI.
    const labels = parsed.data.options.map((label) => label.trim());
    if (new Set(labels).size !== labels.length) {
      throw new ApiError('Options must be unique', 400, { name: 'ValidationException' });
    }

    const closesAtMs = Date.parse(parsed.data.closesAt);
    if (Number.isNaN(closesAtMs) || closesAtMs <= Date.now()) {
      throw new ApiError('closesAt must be a valid ISO date in the future', 400, {
        name: 'ValidationException',
      });
    }

    const poll = {
      pollId: crypto.randomUUID(),
      ownerId: user.userId,
      question: parsed.data.question,
      options: labels.map((label) => ({ optionId: crypto.randomUUID(), label })),
      status: 'open' as const,
      closesAt: new Date(closesAtMs).toISOString(),
      closedAt: null,
      createdAt: new Date().toISOString(),
      revision: 1,
      summary: null,
    };

    await polls.put(poll, { ifNotExists: true });
    return poll;
  },

  /** Fetch a poll by id — the read side of sharing a poll link with other voters. */
  async getPoll(pollId: string) {
    await auth.requireAuth(context);
    const poll = await polls.get({ pollId });
    if (!poll) throw new ApiError('Poll not found', 404, { name: 'PollNotFoundException' });
    return poll;
  },

  /**
   * Cast one vote. Implements the one-vote-per-user / vote-vs-close race
   * protection EXACTLY in the order below — do not reorder these steps.
   *
   * `poll-not-found` and `invalid-option` are caller errors (a correct UI
   * only ever sends option ids it just read off the poll it rendered) and
   * throw. `already-voted`, `poll-closed`, and `late-vote-rejected` are
   * normal, designed voting outcomes — the UI has a dedicated state for
   * each — so they come back as a discriminated result instead of a thrown
   * error.
   */
  async vote(pollId: string, optionId: string) {
    // ── Step 1: authenticate the caller; capture server-side votedAt ──────
    // votedAt is generated HERE, server-side — a client can never claim a
    // vote happened earlier than it really did, which is exactly what step
    // 6 relies on to linearize this vote against the poll's closedAt.
    const user = await auth.requireAuth(context);
    const votedAt = new Date().toISOString();

    // ── Step 2: load the poll; reject if missing, closed, or past closesAt ─
    const poll = await polls.get({ pollId });
    if (!poll) throw new ApiError('Poll not found', 404, { name: 'PollNotFoundException' });
    if (poll.status === 'closed' || Date.parse(poll.closesAt) <= Date.now()) {
      return { outcome: 'poll-closed' as const };
    }

    // ── Step 3: validate optionId belongs to this poll ─────────────────────
    if (!poll.options.some((option) => option.optionId === optionId)) {
      throw new ApiError('Unknown option for this poll', 400, { name: 'InvalidOptionException' });
    }

    // ── Step 4: RESERVE the vote ────────────────────────────────────────────
    // WHY this has to be a conditional write, not a read-then-write: a plain
    // "does a vote row exist for this user? if not, write one" has a gap
    // between the read and the write. Two concurrent requests for the same
    // user can both run the read, both see "no vote yet," and both proceed
    // to write — two votes recorded for one user. `ifNotExists` collapses
    // the check and the write into ONE atomic operation that the table
    // itself arbitrates: whichever request's put physically lands first *is*
    // the vote, and the second request's condition fails outright. There is
    // no window where both can "win."
    const voteRecord = { pollId, userId: user.userId, optionId, votedAt };
    try {
      await votes.put(voteRecord, { ifNotExists: true });
    } catch (e) {
      // ── Step 5: already voted — clean rejection, no tally publish ──────
      // The whole point of catching this specifically: nothing about the
      // tally changed (the reservation never landed), so re-publishing a
      // snapshot here would be pointless at best and, if this get wired to
      // a naive "publish on every vote call" later, would let a user spam
      // duplicate-vote attempts to force wasted broadcasts.
      if (isBlocksError(e, DistributedTableErrors.ConditionalCheckFailed)) {
        return { outcome: 'already-voted' as const };
      }
      throw e;
    }

    // ── Step 6: re-read the poll — coordinate the reservation against closure ─
    // WHY a second read is needed at all: "is the poll open" (step 2) and
    // "reserve the vote" (step 4) are two separate operations, not one
    // atomic check. The poll can close in the gap between them — via
    // another request's own vote-triggered close check, or via the M5 cron
    // sweep — so the reservation above can succeed even though this vote
    // should not count. Re-reading now and comparing THIS vote's votedAt
    // against the poll's closedAt is what linearizes the vote relative to
    // closure: a vote whose reservation completed strictly before closedAt
    // counts; a vote whose reservation only completed at or after closedAt
    // does not, and the reservation must be undone rather than left as a
    // phantom "voted" record with no corresponding tally credit.
    const pollAfterReserve = await polls.get({ pollId });
    const effectiveClosedAt = pollAfterReserve?.closedAt ?? null;
    if (effectiveClosedAt !== null && effectiveClosedAt <= votedAt) {
      // Delete THIS EXACT reservation — ifFieldEquals guards against ever
      // deleting a different reservation than the one this call just wrote
      // (belt-and-suspenders: pollId+userId is already this user's only
      // possible row, but the condition makes the intent explicit and safe
      // under retries).
      await votes.delete({ pollId, userId: user.userId }, { ifFieldEquals: { votedAt } });
      return { outcome: 'late-vote-rejected' as const };
    }

    // ── Steps 7–8: bump revision (bounded optimistic-concurrency retry), ───
    // then compute the canonical tally under the revision that won, and
    // publish it. Steps 2 and 6 already established this exact vote counts
    // — but `status` still comes from bumpRevisionAndTally's own read, not
    // a hardcoded 'open', in case the M5 cron sweep closed the poll in the
    // narrow window between step 6 and this call winning its CAS retry.
    const { revision, tally, status } = await bumpRevisionAndTally(pollId);
    await publishSnapshot(pollId, status, revision, tally);

    return { outcome: 'accepted' as const, revision, tally };
  },

  /**
   * Authorization gate for the results channel (the recommended Realtime
   * pattern): verify the poll exists, then return a channel handle scoped to
   * this exact pollId. A caller can never be handed a channel for a poll
   * other than the one they asked for and were authorized against.
   */
  async joinPoll(pollId: string) {
    await auth.requireAuth(context);
    const poll = await polls.get({ pollId });
    if (!poll) throw new ApiError('Poll not found', 404, { name: 'PollNotFoundException' });
    return rt.getChannel('results', pollId);
  },

  /**
   * Durable snapshot, computed fresh from the tables (query, never scan) —
   * NOT read off the WebSocket. Realtime is best-effort with no message
   * buffering, so this is what a client calls on first render and again
   * after every reconnect, to recover from whatever it missed while it
   * wasn't subscribed.
   */
  async getResults(pollId: string) {
    await auth.requireAuth(context);
    const poll = await polls.get({ pollId });
    if (!poll) throw new ApiError('Poll not found', 404, { name: 'PollNotFoundException' });
    const tally = await computeTally(pollId, poll.options, poll.closedAt);
    return {
      pollId,
      counts: tally.counts,
      totalVotes: tally.totalVotes,
      status: poll.status,
      revision: poll.revision,
      updatedAt: new Date().toISOString(),
    };
  },
}));
