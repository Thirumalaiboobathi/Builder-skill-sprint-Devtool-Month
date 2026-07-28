/**
 * End-to-end tests — tests the API via direct imports (same typed client the frontend uses).
 *
 * Run:  npm run test:e2e
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { installCookieJar, isServerRunning } from '@aws-blocks/blocks/utils';
import { __resetConnectionsForTest } from '@aws-blocks/bb-realtime/mock-middleware';
import type { api as ApiType, authApi as AuthApiType } from 'aws-blocks';

installCookieJar();

let server: ChildProcess | null = null;
let api: typeof ApiType;
let authApi: typeof AuthApiType;

// ─── Setup (don't touch) ─────────────────────────────────────────────────────

test.before(async () => {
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

test.after(async () => {
  // __resetConnectionsForTest() closes the live socket, but its own 'close'
  // event fires asynchronously *after* the connection map is already
  // cleared — the client's auto-reconnect logic then schedules a fresh
  // reconnect timer on a new (orphaned) entry, which keeps the event loop
  // alive. Call it again after the close settles to clear that orphan too.
  __resetConnectionsForTest();
  await setTimeout(300);
  __resetConnectionsForTest();

  if (server?.pid) {
    try { process.kill(-server.pid, 'SIGTERM'); } catch {}
  }
});

// ─── Test helpers ──────────────────────────────────────────────────────────────

const PASSWORD = 'TestPass123!';

function lastSignUpCode(username: string): string {
  const path = join(process.cwd(), '.bb-data', 'mcp-health-auth', 'last-code.json');
  const { username: capturedUsername, code, purpose } = JSON.parse(readFileSync(path, 'utf8'));
  assert.strictEqual(purpose, 'signUp');
  assert.strictEqual(capturedUsername, username);
  return code;
}

/** Sign up + confirm a fresh throwaway user, ending signed in as them. */
async function signUpAndConfirm(username: string): Promise<void> {
  const signUpState = await authApi.setAuthState({
    action: 'signUp',
    username,
    password: PASSWORD,
    email: `${username}@example.com`,
  });
  assert.strictEqual(signUpState.state, 'confirmingSignUp');

  const code = lastSignUpCode(username);
  const confirmState = await authApi.setAuthState({ action: 'confirmSignUp', username, code });
  if (confirmState.state === 'confirmingSignUp') {
    const autoState = await authApi.setAuthState({ action: 'autoSignIn', username });
    assert.strictEqual(autoState.state, 'signedIn');
  } else {
    const signInState = await authApi.setAuthState({ action: 'signIn', username, password: PASSWORD });
    assert.strictEqual(signInState.state, 'signedIn');
  }
}

/**
 * The running dev server caches Cognito state in memory (loaded once at
 * boot) — editing state.json from this test process while the server is
 * already up would be invisible to it. So owner-role tests sign in as the
 * 'demo-owner' identity that scripts/seed-owner.ts provisions *before* the
 * server starts, rather than promoting a fresh user mid-test.
 */
async function signInAsSeededOwner(): Promise<void> {
  const state = await authApi.setAuthState({ action: 'signIn', username: 'demo-owner', password: 'Demo1234!' });
  assert.strictEqual(
    state.state,
    'signedIn',
    "Expected the seeded 'demo-owner' user to exist — run `npx tsx scripts/seed-owner.ts` (and restart the dev server) before running tests.",
  );
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

test('auth: starts signed out', async () => {
  const state = await authApi.getAuthState();
  assert.strictEqual(state.state, 'signedOut');
});

test('auth: whoAmI rejects when signed out', async () => {
  await assert.rejects(
    () => api.whoAmI(),
    (err: any) => err.message.includes('Authentication') || err.message.includes('Session') || err.message.includes('401'),
  );
});

test('auth: sign up + confirm + whoAmI reflects no groups', async () => {
  const username = `e2e-user-${Date.now()}`;
  await signUpAndConfirm(username);

  const me = await api.whoAmI();
  assert.strictEqual(me.username, username);
  assert.deepStrictEqual(me.groups, []);

  await authApi.setAuthState({ action: 'signOut' });
});

test('auth: seeded demo-owner reflects the owner group', async () => {
  await signInAsSeededOwner();

  const me = await api.whoAmI();
  assert.strictEqual(me.username, 'demo-owner');
  assert.deepStrictEqual(me.groups, ['owner']);

  await authApi.setAuthState({ action: 'signOut' });
});

// ─── Server registry ──────────────────────────────────────────────────────────
// requireRole calls requireAuth first, so a fully anonymous (no session)
// caller gets 401, not 403 — 403 is specifically "authenticated but wrong
// group". Both are a denial; the DoD's "anon → 403" is shorthand for that.

test('registry: anonymous caller is rejected from registerServer', async () => {
  await assert.rejects(
    () => api.registerServer('Test Server', 'desc', 'https://example.com', []),
    (err: any) => err.status === 401 || err.status === 403,
  );
});

test('registry: signed-in non-owner is rejected from registerServer with 403', async () => {
  const username = `non-owner-${Date.now()}`;
  await signUpAndConfirm(username);

  await assert.rejects(
    () => api.registerServer('Test Server', 'desc', 'https://example.com', []),
    (err: any) => err.status === 403,
  );

  await authApi.setAuthState({ action: 'signOut' });
});

test('registry: anonymous can list all servers without auth, and never sees ownerId', async () => {
  const all = await api.listAllServers();
  assert.ok(Array.isArray(all));
  for (const s of all) {
    assert.strictEqual((s as Record<string, unknown>).ownerId, undefined);
  }
});

test('registry: owner registers a server, sees it in listMyServers and listAllServers (without ownerId)', async () => {
  await signInAsSeededOwner();

  const server = await api.registerServer(
    'Echo MCP',
    'A demo MCP echo server',
    'https://example.com/mcp',
    ['demo', 'echo'],
  );
  assert.ok(server.serverId);
  assert.strictEqual(server.ownerId, 'demo-owner');
  assert.strictEqual(server.version, 1);

  const mine = await api.listMyServers();
  assert.ok(mine.some((s) => s.serverId === server.serverId));

  const all = await api.listAllServers();
  const found = all.find((s) => s.serverId === server.serverId);
  assert.ok(found);
  assert.strictEqual((found as Record<string, unknown>).ownerId, undefined);

  await authApi.setAuthState({ action: 'signOut' });
});

test('registry: rejects an invalid endpoint URL and more than 3 tags', async () => {
  await signInAsSeededOwner();

  await assert.rejects(
    () => api.registerServer('Bad URL', 'desc', 'not-a-url', []),
    (err: any) => err.status === 400,
  );
  await assert.rejects(
    () => api.registerServer('Too many tags', 'desc', 'https://example.com', ['a', 'b', 'c', 'd']),
    (err: any) => err.status === 400,
  );

  await authApi.setAuthState({ action: 'signOut' });
});

test('registry: owner deletes their own server; an unowned/unknown id 404s', async () => {
  await signInAsSeededOwner();

  const server = await api.registerServer('Temp Server', 'to be deleted', 'https://example.com/temp', []);
  await api.deleteMyServer(server.serverId);

  const mine = await api.listMyServers();
  assert.ok(!mine.some((s) => s.serverId === server.serverId));

  // deleteMyServer collapses "doesn't exist" and "belongs to someone else"
  // into the same 404 by design (no ownership-enumeration side channel), so
  // this single black-box case covers both code paths.
  await assert.rejects(
    () => api.deleteMyServer('11111111-1111-1111-1111-111111111111'),
    (err: any) => err.status === 404,
  );

  await authApi.setAuthState({ action: 'signOut' });
});

// ─── CronJob health probes ────────────────────────────────────────────────────
// CronJob has no manual trigger — local dev runs the real schedule on a real
// setInterval. There's no way to fake this from outside; the test actually
// waits for a live tick against a local HTTP fixture that deterministically
// produces each status outcome.

function startFixtureServer(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const srv: Server = createServer((req, res) => {
      if (req.url === '/up') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ tools: ['echo'] }));
      } else if (req.url === '/silent-fail') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ isError: true, message: 'tool registration failed' }));
      } else if (req.url === '/degraded') {
        globalThis.setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ tools: ['slow'] }));
        }, 2700);
      } else if (req.url === '/timeout') {
        // Never respond — the probe's own 3s AbortController must fire.
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ port, close: () => new Promise((res) => srv.close(() => res())) });
    });
  });
}

test('probes: a real cron tick classifies up / degraded / silent-failure / timeout / refused', async () => {
  const fixture = await startFixtureServer();
  await signInAsSeededOwner();

  const base = `http://127.0.0.1:${fixture.port}`;
  const up = await api.registerServer('Up Server', 'fast 200', `${base}/up`, []);
  const silentFail = await api.registerServer('Silent Fail Server', '200 with isError', `${base}/silent-fail`, []);
  const degraded = await api.registerServer('Degraded Server', 'slow 200 (~2.7s)', `${base}/degraded`, []);
  const timedOut = await api.registerServer('Timeout Server', 'never responds', `${base}/timeout`, []);
  const refused = await api.registerServer('Refused Server', 'nothing listening', 'http://127.0.0.1:59999/', []);

  await authApi.setAuthState({ action: 'signOut' });

  const ids = [up, silentFail, degraded, timedOut, refused].map((s) => s.serverId);
  const deadline = Date.now() + 100_000;
  let snapshots: Record<string, Awaited<ReturnType<typeof api.getLatestSnapshot>>> = {};
  while (Date.now() < deadline) {
    await setTimeout(3000);
    const results = await Promise.all(ids.map((id) => api.getLatestSnapshot(id)));
    snapshots = Object.fromEntries(ids.map((id, i) => [id, results[i]]));
    if (ids.every((id) => snapshots[id])) break;
  }

  assert.ok(snapshots[up.serverId], 'expected a snapshot for the up server after a cron tick');
  assert.strictEqual(snapshots[up.serverId]?.lastStatus, 'up');
  assert.strictEqual(snapshots[up.serverId]?.consecutiveFailures, 0);

  assert.strictEqual(snapshots[silentFail.serverId]?.lastStatus, 'down');
  assert.strictEqual(snapshots[degraded.serverId]?.lastStatus, 'degraded');
  assert.strictEqual(snapshots[timedOut.serverId]?.lastStatus, 'down');
  assert.strictEqual(snapshots[refused.serverId]?.lastStatus, 'down');
  assert.ok((snapshots[silentFail.serverId]?.consecutiveFailures ?? 0) >= 1);

  await fixture.close();
});

// ─── Public realtime status board ────────────────────────────────────────────

test('board: joinBoard requires no auth and delivers a live snapshot after a real cron tick', async () => {
  // Subscribe before triggering the publish — Realtime has no message buffering.
  const channel = await api.joinBoard();
  const received: Array<{ serverId: string; lastStatus: string }> = [];
  const sub = channel.subscribe((snapshot) => received.push(snapshot));
  await sub.established;

  await signInAsSeededOwner();
  const server = await api.registerServer(
    'Board Test Server',
    'proves the board channel gets a live push',
    'http://127.0.0.1:59997/',
    [],
  );
  await authApi.setAuthState({ action: 'signOut' });

  const deadline = Date.now() + 100_000;
  while (Date.now() < deadline && !received.some((s) => s.serverId === server.serverId)) {
    await setTimeout(3000);
  }

  const snapshot = received.find((s) => s.serverId === server.serverId);
  assert.ok(snapshot, 'expected a live board snapshot for the newly registered server after a cron tick');
  assert.strictEqual(snapshot?.lastStatus, 'down'); // nothing listening on 59997

  sub.unsubscribe();
});

// ─── AI incident triage ───────────────────────────────────────────────────────
// requireAuth (not requireRole('owner')) per the M5 spec's literal API list —
// any signed-in user can use the triage chat, not just server owners.

test('triage: unauthenticated caller is rejected from createTriageConversation', async () => {
  await assert.rejects(
    () => api.createTriageConversation(),
    (err: any) => err.status === 401,
  );
});

test('triage: asking about a real server triggers both tools and cites a runbook + the real serverId', async () => {
  await signInAsSeededOwner();

  const server = await api.registerServer('Triage Target', 'for triage e2e', 'http://127.0.0.1:1/', []);
  const { conversationId } = await api.createTriageConversation();

  const channel = await api.getTriageChannel(conversationId);
  const chunks: any[] = [];
  const sub = channel.subscribe((chunk: any) => chunks.push(chunk));
  await sub.established;

  await api.sendTriageMessage(
    conversationId,
    `Can you fetch recent probes and search the runbooks? Why did server ${server.serverId} go down? Silent failures maybe.`,
  );

  for (let i = 0; i < 50 && !chunks.some((c) => c.type === 'done'); i++) {
    await setTimeout(100);
  }

  assert.ok(
    chunks.some((c) => c.type === 'tool-call' && c.toolName === 'fetchRecentProbes'),
    'expected fetchRecentProbes to be called',
  );
  assert.ok(
    chunks.some((c) => c.type === 'tool-call' && c.toolName === 'searchRunbooks'),
    'expected searchRunbooks to be called',
  );

  const done = chunks.find((c) => c.type === 'done');
  assert.ok(done, 'expected a done chunk');
  assert.match(done.text, /silent-failures\.md/);
  // The canned provider's placeholder for serverId is "sample" — this proves
  // the structured-field deterministic adapter recovered the real UUID from
  // the authenticated original message, not just the free-text KB query.
  assert.match(done.text, new RegExp(server.serverId));

  sub.unsubscribe();
  await authApi.setAuthState({ action: 'signOut' });
});

test('triage: a different signed-in user cannot read or subscribe to someone else\'s conversation', async () => {
  await signInAsSeededOwner();
  const { conversationId } = await api.createTriageConversation();
  await authApi.setAuthState({ action: 'signOut' });

  const other = `triage-other-${Date.now()}`;
  await signUpAndConfirm(other);

  await assert.rejects(() => api.getTriageConversation(conversationId), (err: any) => err.status === 404);
  await assert.rejects(() => api.getTriageChannel(conversationId), (err: any) => err.status === 404);

  await authApi.setAuthState({ action: 'signOut' });
});

test('triage: rate limit rejects the 4th message within a 5-minute window', async () => {
  const username = `triage-rl-${Date.now()}`;
  await signUpAndConfirm(username);

  const { conversationId } = await api.createTriageConversation();
  for (let i = 0; i < 3; i++) {
    await api.sendTriageMessage(conversationId, `status check ${i}`);
  }
  await assert.rejects(
    () => api.sendTriageMessage(conversationId, 'status check 4'),
    (err: any) => err.status === 429,
  );

  await authApi.setAuthState({ action: 'signOut' });
});
