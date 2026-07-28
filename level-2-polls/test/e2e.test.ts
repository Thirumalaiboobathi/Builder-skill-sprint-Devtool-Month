/**
 * End-to-end tests — tests the API via direct imports (same typed client the frontend uses).
 *
 * Run:  npm run test:e2e
 *
 * Structure:
 *   - Setup (starts dev server, imports client) — don't touch
 *   - Auth tests
 *
 * Poll creation, voting, realtime, and cron-closure tests are added in
 * M2–M5 as those features land.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { installCookieJar, isServerRunning } from '@aws-blocks/blocks/utils';
import { __resetConnectionsForTest } from '@aws-blocks/bb-realtime/mock-middleware';
import type { api as ApiType, authApi as AuthApiType } from 'aws-blocks';

// Capture the unpatched fetch before installCookieJar wraps the global one.
// The typed api/authApi client shares ONE cookie jar for the whole process,
// which is fine for sequential tests but cannot represent two distinct
// signed-in users active at the same instant — signing in as user B just
// overwrites the jar's session, so both requests would race with the same
// cookie. The one test below that needs two real concurrent sessions
// (two different users voting at once) uses this raw fetch with an
// explicit per-request Cookie header instead.
const rawFetch = globalThis.fetch;
const RPC_URL = 'http://localhost:3000/aws-blocks/api';

async function rpcRaw(method: string, params: unknown[], cookie?: string) {
  const res = await rawFetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }),
  });
  const setCookieList = (res.headers as any).getSetCookie?.() ?? [];
  const setCookie: string | undefined = setCookieList[0] ?? res.headers.get('set-cookie') ?? undefined;
  const body = await res.json();
  return { ...body, sessionCookie: setCookie ? setCookie.split(';')[0] : undefined };
}

// Install cookie jar before importing the API client — Node's fetch doesn't
// persist cookies between requests, which breaks authenticated API calls.
installCookieJar();

let server: ChildProcess | null = null;
let api: typeof ApiType;
let authApi: typeof AuthApiType;

// ─── Setup (don't touch) ─────────────────────────────────────────────────────

test.before(async () => {
  // Use existing dev server if running, otherwise start one
  if (!await isServerRunning()) {
    server = spawn('npm', ['run', 'dev:server'], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    server.unref();
    await setTimeout(2000);
  }

  const mod = await import('aws-blocks');
  api = mod.api;
  authApi = mod.authApi;

  // Wait for server readiness
  for (let i = 0; i < 30; i++) {
    try {
      await authApi.getAuthState();
      return;
    } catch {
      await setTimeout(1000);
    }
  }
  throw new Error('Dev server did not become ready within 30s');
});

test.after(() => {
  if (server?.pid) {
    try { process.kill(-server.pid, 'SIGTERM'); } catch {}
  }
  // The realtime client middleware keeps its WebSocket open indefinitely for
  // connection reuse across joinPoll() calls — by design, nothing in normal
  // usage ever closes it. Closing it manually per-test is actively wrong:
  // the middleware's onclose handler unconditionally schedules a reconnect
  // (it can't tell "test closed this on purpose" from "server dropped us"),
  // so a manual `.close()` just reopens a fresh connection that then sits
  // there forever. __resetConnectionsForTest() is the middleware's own
  // exposed escape hatch — it clears pending reconnect timers too, but an
  // open WebSocket handle from the realtime test still lingers after it
  // runs. All 22 tests have already reported pass/fail by this point, so
  // force the exit rather than let a leftover socket hang the CI process.
  __resetConnectionsForTest();
  process.exit(0);
});

// ─── Auth ─────────────────────────────────────────────────────────────────────

test('auth: starts signed out', async () => {
  const state = await authApi.getAuthState();
  assert.strictEqual(state.state, 'signedOut');
});

test('auth: sign up creates account and signs in', async () => {
  const state = await authApi.setAuthState({
    action: 'signUp',
    username: `voter-${Date.now()}@example.com`,
    password: 'TestPass123!',
  });
  assert.strictEqual(state.state, 'signedIn');
});

test('api: whoAmI reflects the signed-in user', async () => {
  const state = await authApi.getAuthState();
  const me = await api.whoAmI();
  assert.strictEqual(me?.username, state.user?.username);
});

// ─── Poll creation ─────────────────────────────────────────────────────────────

test('polls: unauthenticated createPoll is rejected', async () => {
  await authApi.setAuthState({ action: 'signOut' });
  await assert.rejects(
    () => api.createPoll('Q?', ['A', 'B'], new Date(Date.now() + 3_600_000).toISOString()),
    (err: any) => err.message.includes('Authentication') || err.message.includes('Session') || err.message.includes('401'),
  );
});

test('polls: create derives ownerId, generates ids, initializes revision', async () => {
  const owner = `owner-${Date.now()}@example.com`;
  await authApi.setAuthState({ action: 'signUp', username: owner, password: 'TestPass123!' });

  const closesAt = new Date(Date.now() + 3_600_000).toISOString();
  const poll = await api.createPoll('Best editor?', ['Vim', 'Emacs', 'VS Code'], closesAt);

  assert.strictEqual(poll.question, 'Best editor?');
  assert.strictEqual(poll.options.length, 3);
  assert.ok(poll.options.every((o) => typeof o.optionId === 'string' && o.optionId.length > 0));
  // Options are uniquely identified even though two could share a label.
  assert.strictEqual(new Set(poll.options.map((o) => o.optionId)).size, 3);
  assert.strictEqual(poll.ownerId, owner); // server-derived, never trusted from input
  assert.strictEqual(poll.status, 'open');
  assert.strictEqual(poll.revision, 1);
  assert.strictEqual(poll.closedAt, null);
  assert.ok(poll.pollId);
});

test('polls: rejects fewer than 2 options', async () => {
  const closesAt = new Date(Date.now() + 3_600_000).toISOString();
  await assert.rejects(() => api.createPoll('Q?', ['Only one'], closesAt));
});

test('polls: rejects duplicate option labels', async () => {
  const closesAt = new Date(Date.now() + 3_600_000).toISOString();
  await assert.rejects(() => api.createPoll('Q?', ['Yes', 'Yes'], closesAt));
});

test('polls: rejects a closesAt in the past', async () => {
  const closesAt = new Date(Date.now() - 1000).toISOString();
  await assert.rejects(() => api.createPoll('Q?', ['A', 'B'], closesAt));
});

test('polls: getPoll returns what createPoll returned', async () => {
  const closesAt = new Date(Date.now() + 3_600_000).toISOString();
  const created = await api.createPoll('Fetch me', ['A', 'B'], closesAt);
  const fetched = await api.getPoll(created.pollId);
  assert.deepStrictEqual(fetched, created);
});

test('polls: getPoll on an unknown id rejects', async () => {
  await assert.rejects(() => api.getPoll('does-not-exist'));
});

// ─── Voting ─────────────────────────────────────────────────────────────────────

async function freshPoll(question: string, msUntilClose = 3_600_000) {
  const owner = `owner-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  await authApi.setAuthState({ action: 'signUp', username: owner, password: 'TestPass123!' });
  return api.createPoll(question, ['A', 'B'], new Date(Date.now() + msUntilClose).toISOString());
}

test('vote: unauthenticated vote is rejected', async () => {
  const poll = await freshPoll('Auth-gated?');
  await authApi.setAuthState({ action: 'signOut' });
  await assert.rejects(
    () => api.vote(poll.pollId, poll.options[0].optionId),
    (err: any) => err.message.includes('Authentication') || err.message.includes('Session') || err.message.includes('401'),
  );
});

test('vote: rejects an optionId that does not belong to the poll', async () => {
  const poll = await freshPoll('Option check');
  await authApi.setAuthState({ action: 'signUp', username: `voter-${Date.now()}@example.com`, password: 'TestPass123!' });
  await assert.rejects(() => api.vote(poll.pollId, 'not-a-real-option'));
});

test('vote: accepted vote bumps revision and returns a correct tally', async () => {
  const poll = await freshPoll('Tabs or spaces?');
  await authApi.setAuthState({ action: 'signUp', username: `voter-${Date.now()}@example.com`, password: 'TestPass123!' });

  const [optionA, optionB] = poll.options;
  const result = await api.vote(poll.pollId, optionA.optionId);

  assert.strictEqual(result.outcome, 'accepted');
  if (result.outcome !== 'accepted') return; // narrow for TS
  assert.strictEqual(result.revision, poll.revision + 1);
  assert.strictEqual(result.tally.totalVotes, 1);
  assert.strictEqual(result.tally.counts[optionA.optionId], 1);
  assert.strictEqual(result.tally.counts[optionB.optionId], 0);
});

test('vote: a second vote by the same user is rejected as already-voted, tally unaffected', async () => {
  const poll = await freshPoll('One vote only?');
  const voter = `voter-${Date.now()}@example.com`;
  await authApi.setAuthState({ action: 'signUp', username: voter, password: 'TestPass123!' });

  const first = await api.vote(poll.pollId, poll.options[0].optionId);
  assert.strictEqual(first.outcome, 'accepted');

  // Same user, tries a different option the second time — still rejected,
  // and specifically as "already-voted", not silently accepted as a change.
  const second = await api.vote(poll.pollId, poll.options[1].optionId);
  assert.strictEqual(second.outcome, 'already-voted');

  // Prove the rejected attempt didn't touch the tally: a fresh voter's
  // accepted vote should show totalVotes === 2 (the first voter + this one),
  // never 3.
  await authApi.setAuthState({ action: 'signUp', username: `voter2-${Date.now()}@example.com`, password: 'TestPass123!' });
  const third = await api.vote(poll.pollId, poll.options[0].optionId);
  assert.strictEqual(third.outcome, 'accepted');
  if (third.outcome !== 'accepted') return;
  assert.strictEqual(third.tally.totalVotes, 2);
});

test('vote: concurrent double-vote by the same user — exactly one accepted, tally counts it once', async () => {
  const poll = await freshPoll('Concurrency guard');
  await authApi.setAuthState({ action: 'signUp', username: `racer-${Date.now()}@example.com`, password: 'TestPass123!' });

  // Fire both requests without awaiting between them — this is the actual
  // race the conditional `ifNotExists` reservation exists to prevent. A
  // naive read-then-write would let both of these through.
  const [r1, r2] = await Promise.all([
    api.vote(poll.pollId, poll.options[0].optionId),
    api.vote(poll.pollId, poll.options[0].optionId),
  ]);

  const outcomes = [r1.outcome, r2.outcome].sort();
  assert.deepStrictEqual(outcomes, ['accepted', 'already-voted']);

  const accepted = r1.outcome === 'accepted' ? r1 : r2;
  assert.strictEqual(accepted.outcome, 'accepted');
  if (accepted.outcome !== 'accepted') return;
  assert.strictEqual(accepted.tally.totalVotes, 1); // not 2 — the loser never counted
});

test('vote: concurrent votes by two different users both succeed with distinct revisions', async () => {
  const poll = await freshPoll('Two racers, two votes');

  // Two independent sessions via raw JSON-RPC (see rpcRaw above) — the
  // shared-jar typed client can't represent two users signed in at once.
  const signupA = await rpcRaw('authApi.setAuthState', [
    { action: 'signUp', username: `racerA-${Date.now()}@example.com`, password: 'TestPass123!' },
  ]);
  const signupB = await rpcRaw('authApi.setAuthState', [
    { action: 'signUp', username: `racerB-${Date.now()}@example.com`, password: 'TestPass123!' },
  ]);
  const cookieA = signupA.sessionCookie;
  const cookieB = signupB.sessionCookie;
  assert.ok(cookieA && cookieB, 'expected a session cookie from each signUp');

  // Both requests fired together, each carrying its own user's session —
  // this is what exercises the revision compare-and-swap retry in
  // bumpRevisionAndTally: two legitimate votes contending for one counter.
  const [respA, respB] = await Promise.all([
    rpcRaw('api.vote', [poll.pollId, poll.options[0].optionId], cookieA),
    rpcRaw('api.vote', [poll.pollId, poll.options[1].optionId], cookieB),
  ]);

  assert.strictEqual(respA.error, undefined, JSON.stringify(respA.error));
  assert.strictEqual(respB.error, undefined, JSON.stringify(respB.error));
  assert.strictEqual(respA.result.outcome, 'accepted');
  assert.strictEqual(respB.result.outcome, 'accepted');
  // DynamoDB serializes writes to one item — two successful concurrent
  // votes can never land on the same revision number.
  assert.notStrictEqual(respA.result.revision, respB.result.revision);
});

test('vote: rejected once closesAt has passed, even without the M5 sweep having run', async () => {
  const poll = await freshPoll('About to close', 1200);
  await authApi.setAuthState({ action: 'signUp', username: `late-${Date.now()}@example.com`, password: 'TestPass123!' });

  await setTimeout(1500); // let closesAt pass on wall-clock time alone

  const result = await api.vote(poll.pollId, poll.options[0].optionId);
  assert.strictEqual(result.outcome, 'poll-closed');
});

// ─── Realtime tally ─────────────────────────────────────────────────────────────

test('joinPoll: unauthenticated is rejected', async () => {
  const poll = await freshPoll('Gate check');
  await authApi.setAuthState({ action: 'signOut' });
  await assert.rejects(() => api.joinPoll(poll.pollId));
});

test('joinPoll: unknown poll id rejects', async () => {
  await authApi.setAuthState({ action: 'signUp', username: `joiner-${Date.now()}@example.com`, password: 'TestPass123!' });
  await assert.rejects(() => api.joinPoll('does-not-exist'));
});

test('getResults: durable tally reads zero before any votes, matching the poll’s own revision', async () => {
  const poll = await freshPoll('No votes yet');
  const results = await api.getResults(poll.pollId);
  assert.strictEqual(results.totalVotes, 0);
  assert.strictEqual(results.revision, poll.revision);
  assert.strictEqual(results.status, 'open');
  for (const option of poll.options) assert.strictEqual(results.counts[option.optionId], 0);
});

test('getResults: reflects the tally after a vote, without needing to have voted', async () => {
  const poll = await freshPoll('Read-only viewer');
  await authApi.setAuthState({ action: 'signUp', username: `caster-${Date.now()}@example.com`, password: 'TestPass123!' });
  const voteResult = await api.vote(poll.pollId, poll.options[0].optionId);
  assert.strictEqual(voteResult.outcome, 'accepted');
  if (voteResult.outcome !== 'accepted') return;

  await authApi.setAuthState({ action: 'signUp', username: `viewer-${Date.now()}@example.com`, password: 'TestPass123!' });
  const results = await api.getResults(poll.pollId);
  assert.strictEqual(results.revision, voteResult.revision);
  assert.strictEqual(results.totalVotes, voteResult.tally.totalVotes);
  assert.strictEqual(results.counts[poll.options[0].optionId], 1);
});

test('realtime: a vote publishes exactly one full snapshot to a subscriber already joined', async () => {
  const poll = await freshPoll('Realtime check');

  // Join and subscribe BEFORE the vote happens — Realtime has no
  // buffering, so a subscriber that joined late would simply never see
  // this message (that's what getResults()/durable reload is for).
  const channel = await api.joinPoll(poll.pollId);
  const received: Array<{ pollId: string; revision: number; totalVotes: number; status: string }> = [];
  const sub = channel.subscribe({
    onMessage: (snap: any) => received.push(snap),
    onDisconnect: () => {},
  });
  await sub.established;

  await authApi.setAuthState({ action: 'signUp', username: `rtvoter-${Date.now()}@example.com`, password: 'TestPass123!' });
  const voteResult = await api.vote(poll.pollId, poll.options[0].optionId);
  assert.strictEqual(voteResult.outcome, 'accepted');
  if (voteResult.outcome !== 'accepted') return;

  // Give the local WS bridge a moment to deliver.
  await setTimeout(400);
  sub.unsubscribe();
  // Deliberately NOT closing sub.connection here — see test.after() for why.

  assert.strictEqual(received.length, 1);
  assert.strictEqual(received[0].pollId, poll.pollId);
  assert.strictEqual(received[0].status, 'open');
  assert.strictEqual(received[0].revision, voteResult.revision);
  assert.strictEqual(received[0].totalVotes, voteResult.tally.totalVotes);
});
