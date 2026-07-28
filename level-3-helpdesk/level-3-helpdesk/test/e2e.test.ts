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
import { installCookieJar, isServerRunning } from '@aws-blocks/blocks/utils';
import { __resetConnectionsForTest } from '@aws-blocks/bb-realtime/mock-middleware';
import type { api as ApiType, authApi as AuthApiType } from 'aws-blocks';

installCookieJar();

let server: ChildProcess | null = null;
let api: typeof ApiType;
let authApi: typeof AuthApiType;
type Ticket = Awaited<ReturnType<typeof ApiType.listOpenTickets>>[number];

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
  const path = join(process.cwd(), '.bb-data', 'help-desk-auth', 'last-code.json');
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
 * already up would be invisible to it. So agent-role tests sign in as the
 * 'helpdesk' identity that scripts/seed-agent.ts provisions *before* the
 * server starts, rather than promoting a fresh user mid-test.
 */
async function signInAsSeededAgent(): Promise<void> {
  const state = await authApi.setAuthState({ action: 'signIn', username: 'helpdesk', password: 'Demo1234!' });
  assert.strictEqual(
    state.state,
    'signedIn',
    "Expected the seeded 'helpdesk' agent user to exist — run `npx tsx scripts/seed-agent.ts` (and restart the dev server) before running tests.",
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

// ─── Tickets ────────────────────────────────────────────────────────────────────

test('tickets: customer creates a ticket and sees it in their own list', async () => {
  const customer = `cust-a-${Date.now()}`;
  await signUpAndConfirm(customer);

  const ticket = await api.createTicket('Cannot log in', 'MFA code rejected repeatedly', 'high');
  assert.strictEqual(ticket.customerId, customer);
  assert.strictEqual(ticket.status, 'open');
  assert.strictEqual(ticket.source, 'portal');
  assert.strictEqual(ticket.version, 1);
  assert.ok(ticket.ticketId);

  const mine = await api.listMyTickets();
  assert.ok(mine.some((t) => t.ticketId === ticket.ticketId));

  await authApi.setAuthState({ action: 'signOut' });
});

test("tickets: a different customer does not see another customer's tickets", async () => {
  const customer = `cust-b-${Date.now()}`;
  await signUpAndConfirm(customer);

  const mine = await api.listMyTickets();
  assert.strictEqual(mine.length, 0);

  await authApi.setAuthState({ action: 'signOut' });
});

test('tickets: non-agent customer is rejected from listOpenTickets', async () => {
  const customer = `cust-c-${Date.now()}`;
  await signUpAndConfirm(customer);

  await assert.rejects(
    () => api.listOpenTickets(),
    (err: any) => err.status === 403 || err.message.includes('403') || err.message.includes('group'),
  );

  await authApi.setAuthState({ action: 'signOut' });
});

test('tickets: agent sees open tickets and updates status with version bump', async () => {
  const customer = `cust-d-${Date.now()}`;
  await signUpAndConfirm(customer);
  const ticket = await api.createTicket('Billing question', 'Invoice date looks wrong', 'medium');
  await authApi.setAuthState({ action: 'signOut' });

  await signInAsSeededAgent();

  const open = await api.listOpenTickets();
  assert.ok(open.some((t) => t.ticketId === ticket.ticketId));

  const updated = await api.updateTicketStatus(ticket.ticketId, 'inProgress');
  assert.strictEqual(updated.status, 'inProgress');
  assert.strictEqual(updated.version, 2);

  await authApi.setAuthState({ action: 'signOut' });
});

// ─── Realtime ─────────────────────────────────────────────────────────────────

test('realtime: ticket creation publishes a live snapshot to the agent channel', async () => {
  // Subscribe before triggering the publish — Realtime has no message buffering.
  await signInAsSeededAgent();
  const channel = await api.joinAgentChannel();
  const received: Ticket[] = [];
  const sub = channel.subscribe((snapshot) => { received.push(snapshot); });
  await sub.established;
  await authApi.setAuthState({ action: 'signOut' });

  const customer = `cust-e-${Date.now()}`;
  await signUpAndConfirm(customer);
  const ticket = await api.createTicket('Realtime check', 'Does the snapshot arrive live?', 'low');
  await authApi.setAuthState({ action: 'signOut' });

  for (let i = 0; i < 30 && !received.some((t) => t.ticketId === ticket.ticketId); i++) {
    await setTimeout(100);
  }
  const snapshot = received.find((t) => t.ticketId === ticket.ticketId);
  assert.ok(snapshot, 'expected a live snapshot for the newly created ticket');
  assert.strictEqual(snapshot?.status, 'open');
  assert.strictEqual(snapshot?.subject, 'Realtime check');

  sub.unsubscribe();
});

// ─── Help doc staging ─────────────────────────────────────────────────────────

test('staging: non-agent customer is rejected from stageHelpDoc', async () => {
  const customer = `cust-f-${Date.now()}`;
  await signUpAndConfirm(customer);

  await assert.rejects(
    () => api.stageHelpDoc('notes.md', Buffer.from('# hi').toString('base64')),
    (err: any) => err.status === 403 || err.message.includes('403') || err.message.includes('group'),
  );

  await authApi.setAuthState({ action: 'signOut' });
});

test('staging: agent stages a valid .md doc and can list and delete it', async () => {
  await signInAsSeededAgent();

  const content = '# Reset your password\n\nSee the help center.';
  const result = await api.stageHelpDoc('reset-password.md', Buffer.from(content).toString('base64'));
  assert.ok(result.key.startsWith('help-staging/'));
  assert.strictEqual(result.contentType, 'text/markdown');
  assert.strictEqual(result.size, Buffer.byteLength(content));

  const docs = await api.listStagedDocs();
  assert.ok(docs.some((d) => d.path === result.key));

  await api.deleteStagedDoc(result.key);
  const afterDelete = await api.listStagedDocs();
  assert.ok(!afterDelete.some((d) => d.path === result.key));

  await authApi.setAuthState({ action: 'signOut' });
});

test('staging: rejects a non .md/.txt extension', async () => {
  await signInAsSeededAgent();

  await assert.rejects(
    () => api.stageHelpDoc('image.png', Buffer.from('fake image bytes').toString('base64')),
    (err: any) => err.status === 400,
  );

  await authApi.setAuthState({ action: 'signOut' });
});

test('staging: rejects a file over the 128 KB limit', async () => {
  await signInAsSeededAgent();

  const oversized = Buffer.alloc(128 * 1024 + 1, 'a');
  await assert.rejects(
    () => api.stageHelpDoc('big.txt', oversized.toString('base64')),
    (err: any) => err.status === 400,
  );

  await authApi.setAuthState({ action: 'signOut' });
});

test('staging: rejects content with a null byte (not text)', async () => {
  await signInAsSeededAgent();

  const binary = Buffer.concat([Buffer.from('hello'), Buffer.from([0]), Buffer.from('world')]);
  await assert.rejects(
    () => api.stageHelpDoc('binary.txt', binary.toString('base64')),
    (err: any) => err.status === 400,
  );

  await authApi.setAuthState({ action: 'signOut' });
});

// ─── Support agent ────────────────────────────────────────────────────────────
// The local canned provider triggers a tool call when the message contains a
// word from the tool's (possibly camelCase-split) name — "search"/"help"/
// "docs" for searchHelpDocs, "create"/"ticket" for createTicket — and always
// synthesizes the fixed placeholder "sample" for every string parameter.

test('agent chat: corpus question triggers searchHelpDocs and cites a .md source', async () => {
  const customer = `cust-chat-a-${Date.now()}`;
  await signUpAndConfirm(customer);

  const { conversationId } = await api.createConversation();
  const channel = await api.getChatChannel(conversationId);
  const chunks: any[] = [];
  const sub = channel.subscribe((chunk: any) => chunks.push(chunk));
  await sub.established;

  await api.sendMessage(
    conversationId,
    'Can you search the help docs? What kind of MFA does the Nallamai portal support?',
  );

  for (let i = 0; i < 50 && !chunks.some((c) => c.type === 'done'); i++) {
    await setTimeout(100);
  }

  const toolCall = chunks.find((c) => c.type === 'tool-call' && c.toolName === 'searchHelpDocs');
  assert.ok(toolCall, 'expected searchHelpDocs to be called');
  // The canned provider always synthesizes "sample" as the tool input — proof
  // the deterministic adapter substituted the real question is that the
  // *result* is grounded in the actual corpus fact, not a "sample" search.
  assert.strictEqual(toolCall.input.query, 'sample');

  const done = chunks.find((c) => c.type === 'done');
  assert.ok(done, 'expected a done chunk');
  assert.match(done.text, /account-access\.md/);

  sub.unsubscribe();
  await authApi.setAuthState({ action: 'signOut' });
});

test('agent chat: escalation request creates a ticket visible in listMyTickets', async () => {
  const customer = `cust-chat-b-${Date.now()}`;
  await signUpAndConfirm(customer);

  const { conversationId } = await api.createConversation();
  const channel = await api.getChatChannel(conversationId);
  const chunks: any[] = [];
  const sub = channel.subscribe((chunk: any) => chunks.push(chunk));
  await sub.established;

  await api.sendMessage(
    conversationId,
    'Please create a support ticket to escalate my login issue, I cannot sign in at all.',
  );

  for (let i = 0; i < 50 && !chunks.some((c) => c.type === 'done'); i++) {
    await setTimeout(100);
  }

  const toolCall = chunks.find((c) => c.type === 'tool-call' && c.toolName === 'createTicket');
  assert.ok(toolCall, 'expected createTicket to be called');

  const mine = await api.listMyTickets();
  const created = mine.find((t) => t.source === 'assistant');
  assert.ok(created, 'expected a ticket created via the assistant tool');
  // The placeholder-detection adapter should have replaced the canned
  // "sample" subject/description with the customer's real message.
  assert.notStrictEqual(created?.subject, 'sample');
  assert.match(created!.description, /login issue/);

  sub.unsubscribe();
  await authApi.setAuthState({ action: 'signOut' });
});

test('agent chat: customer B cannot read customer A conversation', async () => {
  const customerA = `cust-chat-c-${Date.now()}`;
  await signUpAndConfirm(customerA);
  const { conversationId } = await api.createConversation();
  await authApi.setAuthState({ action: 'signOut' });

  const customerB = `cust-chat-d-${Date.now()}`;
  await signUpAndConfirm(customerB);
  await assert.rejects(
    () => api.getConversation(conversationId),
    (err: any) => err.status === 404,
  );
  await assert.rejects(
    () => api.getChatChannel(conversationId),
    (err: any) => err.status === 404,
  );

  await authApi.setAuthState({ action: 'signOut' });
});

test('agent chat: rate limit rejects the 6th message in a window, accepts again in the next', async () => {
  const customer = `cust-chat-e-${Date.now()}`;
  await signUpAndConfirm(customer);
  const { conversationId } = await api.createConversation();

  for (let i = 0; i < 5; i++) {
    await api.sendMessage(conversationId, `message ${i}`);
  }
  await assert.rejects(
    () => api.sendMessage(conversationId, 'message 6'),
    (err: any) => err.status === 429,
  );

  // Prove rollover for real rather than trusting code review: wait for the
  // fixed 60s window to actually turn over, then confirm a fresh window
  // accepts again.
  const msUntilNextWindow = 60_000 - (Date.now() % 60_000) + 500;
  await setTimeout(msUntilNextWindow);
  await assert.doesNotReject(() => api.sendMessage(conversationId, 'message after rollover'));

  await authApi.setAuthState({ action: 'signOut' });
});
