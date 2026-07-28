/**
 * End-to-end tests — tests the API via direct imports (same typed client the frontend uses).
 *
 * Run:  npm run test:e2e
 *
 * Structure:
 *   - Setup (starts dev server, imports client) — don't touch
 *   - Auth tests
 *   - CRUD tests
 *   - Per-user isolation tests
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { installCookieJar, isServerRunning } from '@aws-blocks/blocks/utils';
import type { api as ApiType, authApi as AuthApiType } from 'aws-blocks';

// Install cookie jar before importing the API client — Node's fetch doesn't
// persist cookies between requests, which breaks authenticated API calls.
installCookieJar();

let server: ChildProcess | null = null;
let api: typeof ApiType;
let authApi: typeof AuthApiType;

const userA = { username: `alice-${Date.now()}@example.com`, password: 'TestPass123!' };
const userB = { username: `bob-${Date.now()}@example.com`, password: 'TestPass123!' };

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
});

// ─── Auth ─────────────────────────────────────────────────────────────────────

test('auth: starts signed out', async () => {
  const state = await authApi.getAuthState();
  assert.strictEqual(state.state, 'signedOut');
});

test('auth: sign up creates account and signs in', async () => {
  const state = await authApi.setAuthState({
    action: 'signUp',
    username: userA.username,
    password: userA.password,
  });
  assert.strictEqual(state.state, 'signedIn');
  assert.strictEqual(state.user?.username, userA.username);
});

test('auth: unauthenticated access is rejected', async () => {
  await authApi.setAuthState({ action: 'signOut' });

  await assert.rejects(
    () => api.listBookmarks(),
    (err: any) => err.message.includes('Authentication') || err.message.includes('Session') || err.message.includes('401'),
  );

  // Sign back in as user A for the CRUD tests below
  await authApi.setAuthState({
    action: 'signIn',
    username: userA.username,
    password: userA.password,
  });
});

// ─── CRUD ─────────────────────────────────────────────────────────────────────

test('bookmarks: create rejects an invalid URL', async () => {
  await assert.rejects(() => api.createBookmark({ url: 'not-a-url', title: 'Bad', tag: 'x' }));
});

test('bookmarks: create', async () => {
  const bookmark = await api.createBookmark({
    url: 'https://example.com',
    title: 'Example',
    tag: 'reference',
  });
  assert.strictEqual(bookmark.url, 'https://example.com');
  assert.strictEqual(bookmark.title, 'Example');
  assert.strictEqual(bookmark.tag, 'reference');
  assert.strictEqual(bookmark.userId, userA.username);
  assert.ok(bookmark.bookmarkId);
  assert.ok(bookmark.createdAt);
});

test('bookmarks: list (only own)', async () => {
  const list = await api.listBookmarks();
  assert.ok(list.length >= 1);
  assert.ok(list.every((b) => b.userId === userA.username));
});

test('bookmarks: delete', async () => {
  const created = await api.createBookmark({
    url: 'https://to-delete.example.com',
    title: 'Temp',
    tag: 'temp',
  });

  await api.deleteBookmark(created.bookmarkId);

  const after = await api.listBookmarks();
  assert.ok(!after.some((b) => b.bookmarkId === created.bookmarkId));
});

// ─── Per-user isolation ────────────────────────────────────────────────────────

test('isolation: user B cannot see user A bookmarks', async () => {
  const aliceBookmark = await api.createBookmark({
    url: 'https://alice-private.example.com',
    title: 'Alice private',
    tag: 'private',
  });

  await authApi.setAuthState({
    action: 'signUp',
    username: userB.username,
    password: userB.password,
  });

  const bobList = await api.listBookmarks();
  assert.ok(!bobList.some((b) => b.bookmarkId === aliceBookmark.bookmarkId));
  assert.ok(bobList.every((b) => b.userId === userB.username));

  // Bob attempts to delete Alice's bookmark by guessing the bookmarkId.
  // Because deleteBookmark scopes the key to the caller's own userId, this
  // is a no-op against Bob's (empty) partition — it must not touch Alice's item.
  await api.deleteBookmark(aliceBookmark.bookmarkId);

  await authApi.setAuthState({
    action: 'signIn',
    username: userA.username,
    password: userA.password,
  });

  const aliceListAfter = await api.listBookmarks();
  assert.ok(aliceListAfter.some((b) => b.bookmarkId === aliceBookmark.bookmarkId));
});
