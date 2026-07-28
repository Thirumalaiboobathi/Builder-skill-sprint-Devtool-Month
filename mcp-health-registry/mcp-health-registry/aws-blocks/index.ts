/**
 * Backend — aws-blocks/index.ts
 *
 * MCP Server Health Registry — Open Project.
 *
 * ─── IMPORTANT ───────────────────────────────────────────────────────────────
 * Do NOT use local files, in-memory arrays, or local databases for persistence.
 * Use Building Blocks for cloud persistence and other common cloud abstractions.
 * They work locally with automatic mocks and deploy to AWS with zero configuration.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { randomUUID } from 'node:crypto';
import {
  Scope,
  ApiNamespace,
  AuthCognito,
  DistributedTable,
  CronJob,
  Realtime,
  KnowledgeBase,
  Agent,
  Logger,
  Metrics,
} from '@aws-blocks/blocks';
import { ApiError, isBlocksError } from '@aws-blocks/core';
import { DistributedTableErrors } from '@aws-blocks/bb-distributed-table';
import { z } from 'zod';

const scope = new Scope('mcp-health');

// ─── Auth ────────────────────────────────────────────────────────────────────
// 'owner' is the only real group. Any authenticated user not in it can sign in
// but cannot register servers. Public reads (status board) never touch auth.
// Group membership is seeded locally by scripts/seed-owner.ts — there is no
// public endpoint that can add a user to 'owner'.
const auth = new AuthCognito(scope, 'auth', {
  passwordPolicy: { minLength: 8 },
  groups: ['owner'] as const,
  selfSignUp: true,
});
export const authApi = auth.createApi();

// ─── Observability ─────────────────────────────────────────────────────────────
const logger = new Logger(scope, 'app', { level: 'info' });
const metrics = new Metrics(scope, 'app-metrics');

// ─── Server registry ─────────────────────────────────────────────────────────
const serverSchema = z.object({
  serverId: z.string(),
  ownerId: z.string(),
  name: z.string().min(1).max(100),
  description: z.string().max(500),
  endpointUrl: z.string().url(),
  tags: z.array(z.string()).max(3),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number(),
});
type McpServer = z.infer<typeof serverSchema>;

const servers = new DistributedTable(scope, 'servers', {
  schema: serverSchema,
  key: { partitionKey: 'serverId' },
  indexes: {
    byOwner: { partitionKey: 'ownerId', sortKey: 'createdAt' },
  },
});

// ─── Probe history + latest snapshot ────────────────────────────────────────
const probeSchema = z.object({
  serverId: z.string(),
  probedAt: z.string(),
  status: z.enum(['up', 'degraded', 'down']),
  latencyMs: z.number(),
  httpCode: z.number().nullable(),
  error: z.string().nullable(),
  probeRun: z.string(),
});
type Probe = z.infer<typeof probeSchema>;

const probes = new DistributedTable(scope, 'probes', {
  schema: probeSchema,
  key: { partitionKey: 'serverId', sortKey: 'probedAt' },
});

const latestSchema = z.object({
  serverId: z.string(),
  lastStatus: z.enum(['up', 'degraded', 'down', 'unknown']),
  lastProbedAt: z.string(),
  consecutiveFailures: z.number(),
  updatedAt: z.string(),
});
type Latest = z.infer<typeof latestSchema>;

const latest = new DistributedTable(scope, 'latest', {
  schema: latestSchema,
  key: { partitionKey: 'serverId' },
});

// ─── Realtime ────────────────────────────────────────────────────────────────
// Single public 'board' channel — every viewer subscribes to the same
// channel. Constructed here because the CronJob probe (below) needs to
// publish into it; the public joinBoard() API method is a thin pass-through.
const rt = new Realtime(scope, 'board', {
  namespaces: {
    status: Realtime.namespace(latestSchema),
  },
});

async function publishLatestSnapshot(record: Latest): Promise<void> {
  await rt.publish('status', 'board', record);
}

// ─── Health probing ──────────────────────────────────────────────────────────
const PROBE_TIMEOUT_MS = 3000;
const DEGRADED_THRESHOLD_MS = 2500;

type ProbeOutcome = { status: Probe['status']; latencyMs: number; httpCode: number | null; error: string | null };

async function probeEndpoint(endpointUrl: string): Promise<ProbeOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  const t0 = Date.now();
  try {
    const res = await fetch(endpointUrl, { signal: controller.signal });
    const latencyMs = Date.now() - t0;

    if (!res.ok) {
      return { status: 'down', latencyMs, httpCode: res.status, error: `HTTP ${res.status}` };
    }

    // Simulate the "silent failure" pattern: HTTP 200 but the JSON-RPC body
    // itself carries isError: true (opentel-mcp's CallToolResult.isError).
    let bodyIsError = false;
    try {
      const body: unknown = await res.clone().json();
      bodyIsError = !!body && typeof body === 'object' && (body as { isError?: unknown }).isError === true;
    } catch {
      // Non-JSON body is fine — not every probe target returns JSON.
    }
    if (bodyIsError) {
      return { status: 'down', latencyMs, httpCode: res.status, error: 'isError' };
    }

    return {
      status: latencyMs >= DEGRADED_THRESHOLD_MS ? 'degraded' : 'up',
      latencyMs,
      httpCode: res.status,
      error: null,
    };
  } catch (e) {
    const latencyMs = Date.now() - t0;
    // Short error name only — never a full stack trace.
    let error = 'unknown';
    if (e instanceof Error) {
      error = e.name === 'AbortError' ? 'timeout' : ((e as { cause?: { code?: string } }).cause?.code ?? e.name);
    }
    return { status: 'down', latencyMs, httpCode: null, error };
  } finally {
    clearTimeout(timer);
  }
}

async function updateLatestSnapshot(serverId: string, status: Probe['status'], probedAt: string): Promise<void> {
  const MAX_ATTEMPTS = 5;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const existing = await latest.get({ serverId });
    const record: Latest = {
      serverId,
      lastStatus: status,
      lastProbedAt: probedAt,
      consecutiveFailures: status === 'up' ? 0 : (existing?.consecutiveFailures ?? 0) + 1,
      updatedAt: new Date().toISOString(),
    };
    try {
      if (!existing) {
        await latest.put(record, { ifNotExists: true });
      } else {
        await latest.put(record, { ifFieldEquals: { updatedAt: existing.updatedAt } });
      }
      await publishLatestSnapshot(record);
      return;
    } catch (e) {
      if (isBlocksError(e, DistributedTableErrors.ConditionalCheckFailed)) continue; // concurrent update — retry
      throw e;
    }
  }
  logger.warn('latest_snapshot_update_contention', { serverId });
}

async function probeSingleServer(server: McpServer, probeRun: string): Promise<void> {
  try {
    const outcome = await probeEndpoint(server.endpointUrl);
    const probe: Probe = {
      serverId: server.serverId,
      probedAt: probeRun,
      status: outcome.status,
      latencyMs: outcome.latencyMs,
      httpCode: outcome.httpCode,
      error: outcome.error,
      probeRun,
    };

    try {
      await probes.put(probe, { ifNotExists: true });
    } catch (e) {
      if (isBlocksError(e, DistributedTableErrors.ConditionalCheckFailed)) {
        // Same scheduled window already recorded — duplicate invocation
        // (EventBridge is at-least-once), not an error.
        logger.info('probe_run_duplicate_skipped', { serverId: server.serverId, probeRun });
        return;
      }
      throw e;
    }

    await updateLatestSnapshot(server.serverId, outcome.status, probeRun);

    logger.info('probe_result', {
      serverId: server.serverId,
      status: outcome.status,
      latencyMs: outcome.latencyMs,
      httpCode: outcome.httpCode,
      probeRun,
    });
    metrics.emit('ProbeResult', 1, { unit: 'Count', dimensions: { status: outcome.status } });
    logger.info('metric_emitted', { name: 'ProbeResult', unit: 'Count', value: 1, dimensions: { status: outcome.status } });
  } catch (e) {
    // One bad server must never stop the sweep for the rest.
    logger.error('probe_server_error', { serverId: server.serverId, probeRun, error: e instanceof Error ? e.name : 'unknown' });
  }
}

new CronJob(scope, 'probe-sweep', {
  schedule: 'rate(1 minute)',
  handler: async (event) => {
    const probeRun = event.scheduledTime;
    const allServers = await Array.fromAsync(servers.scan());

    logger.info('probe_run_started', { probeRun, serverCount: allServers.length });
    await Promise.allSettled(allServers.map((server) => probeSingleServer(server, probeRun)));

    logger.info('probe_run_completed', { probeRun, serverCount: allServers.length });
    metrics.emit('ProbeRunsCompleted', 1, { unit: 'Count' });
    logger.info('metric_emitted', { name: 'ProbeRunsCompleted', unit: 'Count', value: 1 });
  },
});

// ─── Rate limiter ────────────────────────────────────────────────────────────
// Same fixed-window/composite-key/CAS-increment shape as the Level 3 rate
// limiter, generalized over limit/window so callers can pick their own.
const rateLimitSchema = z.object({
  subject: z.string(),
  windowStart: z.number(),
  count: z.number(),
  version: z.number(),
  expiresAt: z.number(),
});

const rateLimits = new DistributedTable(scope, 'rate-limits', {
  schema: rateLimitSchema,
  key: { partitionKey: 'subject', sortKey: 'windowStart' },
  ttl: 'expiresAt',
});

type RateLimitResult = { allowed: true } | { allowed: false; reason: 'limit' | 'contention' };
const RATE_LIMIT_MAX_ATTEMPTS = 5;

async function checkAndIncrement(subjectId: string, operation: string, limit: number, windowMs: number): Promise<RateLimitResult> {
  const subject = `${subjectId}:${operation}`;
  const windowStart = Math.floor(Date.now() / windowMs) * windowMs;

  const reject = (currentCount: number): RateLimitResult => {
    logger.info('rate_limit_rejected', { subject, windowStart, currentCount });
    metrics.emit('RateLimitRejected', 1, { unit: 'Count' });
    logger.info('metric_emitted', { name: 'RateLimitRejected', unit: 'Count', value: 1 });
    return { allowed: false, reason: 'limit' };
  };

  for (let attempt = 0; attempt < RATE_LIMIT_MAX_ATTEMPTS; attempt++) {
    const existing = await rateLimits.get({ subject, windowStart });

    if (!existing) {
      try {
        await rateLimits.put(
          { subject, windowStart, count: 1, version: 1, expiresAt: windowStart + windowMs },
          { ifNotExists: true },
        );
        return { allowed: true };
      } catch (e) {
        if (isBlocksError(e, DistributedTableErrors.ConditionalCheckFailed)) continue; // someone else created it first
        throw e;
      }
    }

    if (existing.count >= limit) return reject(existing.count);

    try {
      await rateLimits.put(
        { ...existing, count: existing.count + 1, version: existing.version + 1 },
        { ifFieldEquals: { version: existing.version } },
      );
      return { allowed: true };
    } catch (e) {
      if (isBlocksError(e, DistributedTableErrors.ConditionalCheckFailed)) continue; // concurrent increment — retry
      throw e;
    }
  }

  return { allowed: false, reason: 'contention' };
}

// ─── Incident triage: knowledge base + agent ────────────────────────────────
const runbooksKb = new KnowledgeBase(scope, 'runbooks', {
  source: './knowledge',
  description: 'Incident-response runbooks for MCP server health probes',
});

const TRIAGE_RATE_LIMIT = 3;
const TRIAGE_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const triageAgent = new Agent(scope, 'triage', {
  systemPrompt: `You are an incident triage assistant for the MCP Server Health
    Registry. When asked about a server's health, ALWAYS call fetchRecentProbes
    first, THEN call searchRunbooks for the failure pattern you see. Cite both
    in your final answer.`,
  toolContextSchema: z.object({
    userId: z.string(),
    originalMessage: z.string(),
  }),
  tools: (tool) => ({
    fetchRecentProbes: tool({
      description: "Fetch and summarize a server's recent probe history.",
      parameters: z.object({
        serverId: z.string().describe('The server ID to look up probe history for'),
        hoursBack: z.number().min(1).max(168).describe('How many hours of history to summarize'),
      }),
      handler: async ({ input, context }) => {
        // DETERMINISTIC ADAPTER, structured-field variant: the canned
        // provider's placeholder for an unconstrained string is "sample",
        // which is never a real serverId (a UUID). Recover the real one by
        // extracting a UUID-shaped substring from the authenticated original
        // message — the same "preserve real intent" principle as
        // searchRunbooks's query fallback, adapted for a structured param
        // instead of free text.
        let serverId = input.serverId;
        if (!UUID_RE.test(serverId)) {
          const extracted = UUID_RE.exec(context.originalMessage)?.[0];
          if (extracted) serverId = extracted;
        }

        const since = new Date(Date.now() - input.hoursBack * 60 * 60 * 1000).toISOString();
        const history = await Array.fromAsync(
          probes.query({ where: { serverId: { equals: serverId }, probedAt: { greaterThan: since } } }),
        );
        history.sort((a, b) => a.probedAt.localeCompare(b.probedAt));

        const statusCounts = { up: 0, degraded: 0, down: 0 };
        let firstFailedAt: string | null = null;
        const latencies: number[] = [];
        for (const p of history) {
          statusCounts[p.status]++;
          latencies.push(p.latencyMs);
          if (p.status !== 'up' && !firstFailedAt) firstFailedAt = p.probedAt;
        }
        latencies.sort((a, b) => a - b);
        const percentile = (p: number) =>
          latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))] : null;

        return {
          serverId,
          totalProbes: history.length,
          statusCounts,
          firstFailedAt,
          latencyP50: percentile(0.5),
          latencyP95: percentile(0.95),
        };
      },
    }),

    searchRunbooks: tool({
      description: 'Search the incident-response runbooks for a known failure pattern.',
      parameters: z.object({
        query: z.string().describe('The failure pattern or symptom to search for'),
      }),
      handler: async ({ input, context }) => {
        const isPlaceholder =
          input.query.length < 6 || /^(sample|test|query|example|placeholder|string)/i.test(input.query);
        const actualQuery = isPlaceholder ? context.originalMessage : input.query;

        logger.info('kb_retrieve_start', { userId: context.userId, queryLength: actualQuery.length, usedFallback: isPlaceholder });
        const t0 = Date.now();
        const results = await runbooksKb.retrieve(actualQuery, { maxResults: 3 });
        const durationMs = Date.now() - t0;
        logger.info('kb_retrieve_done', { userId: context.userId, resultCount: results.length, durationMs });
        metrics.emit('KnowledgeRetrievalLatency', durationMs, { unit: 'Milliseconds' });
        logger.info('metric_emitted', { name: 'KnowledgeRetrievalLatency', unit: 'Milliseconds', value: durationMs });

        return results.map((r) => ({ text: r.text, source: r.source, score: r.score }));
      },
    }),
  }),
});

/** Agent BB does not authorize by ownership on read paths — this does. */
async function verifyTriageConversationOwnership(userId: string, conversationId: string): Promise<void> {
  const owned = await triageAgent.listConversations(userId);
  if (!owned.some((c) => c.conversationId === conversationId)) {
    throw new ApiError('Conversation not found', 404, { name: 'ConversationNotFound' });
  }
}

// ─── API ─────────────────────────────────────────────────────────────────────
export const api = new ApiNamespace(scope, 'api', (context) => ({
  async whoAmI() {
    const user = await auth.requireAuth(context);
    return { userId: user.userId, username: user.username, groups: user.groups };
  },

  async registerServer(name: string, description: string, endpointUrl: string, tags: string[]) {
    const user = await auth.requireRole(context, 'owner');

    try {
      new URL(endpointUrl);
    } catch {
      throw new ApiError('Invalid endpoint URL', 400, { name: 'InvalidEndpointUrl' });
    }
    if (tags.length > 3) {
      throw new ApiError('At most 3 tags allowed', 400, { name: 'TooManyTags' });
    }

    const now = new Date().toISOString();
    const server: McpServer = {
      serverId: randomUUID(),
      ownerId: user.userId,
      name,
      description,
      endpointUrl,
      tags,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    await servers.put(server, { ifNotExists: true });

    logger.info('server_registered', { serverId: server.serverId, ownerId: server.ownerId, name: server.name });
    metrics.emit('ServersRegistered', 1, { unit: 'Count' });
    logger.info('metric_emitted', { name: 'ServersRegistered', unit: 'Count', value: 1 });

    return server;
  },

  async listMyServers() {
    const user = await auth.requireRole(context, 'owner');
    return await Array.fromAsync(
      servers.query({ index: 'byOwner', where: { ownerId: { equals: user.userId } } }),
    );
  },

  /** Public — no auth required. Strips ownerId so anonymous viewers never see who owns what. */
  async listAllServers() {
    const all = await Array.fromAsync(servers.scan());
    return all.map((s) => {
      const { ownerId: _ownerId, ...rest } = s;
      return rest;
    });
  },

  async deleteMyServer(serverId: string) {
    const user = await auth.requireRole(context, 'owner');
    const server = await servers.get({ serverId });
    // Same 404 whether the server doesn't exist or belongs to someone else —
    // don't let a non-owner distinguish "not found" from "not yours".
    if (!server || server.ownerId !== user.userId) {
      throw new ApiError('Server not found', 404, { name: 'ServerNotFound' });
    }
    await servers.delete({ serverId });

    // Cascade: probe history + the latest snapshot are meaningless once the
    // server itself is gone. The status board only ever looks these up by
    // iterating listAllServers(), so an orphan row would just be invisible —
    // but cleaning up is cheap and avoids leaking rows indefinitely.
    const history = await Array.fromAsync(probes.query({ where: { serverId: { equals: serverId } } }));
    if (history.length > 0) {
      await probes.deleteBatch(history.map((p) => ({ serverId: p.serverId, probedAt: p.probedAt })));
    }
    await latest.delete({ serverId });

    logger.info('server_deleted', { serverId, ownerId: user.userId });
    metrics.emit('ServersDeleted', 1, { unit: 'Count' });
    logger.info('metric_emitted', { name: 'ServersDeleted', unit: 'Count', value: 1 });

    return { deleted: true };
  },

  /** Public — status data isn't owner-sensitive, same privacy profile as listAllServers. */
  async getLatestSnapshot(serverId: string) {
    return await latest.get({ serverId });
  },

  /** Public — anyone can watch the status board update live, no sign-in needed. */
  async joinBoard() {
    return await rt.getChannel('status', 'board');
  },

  async createTriageConversation() {
    const user = await auth.requireAuth(context);
    return { conversationId: await triageAgent.createConversationId(user.userId) };
  },

  async getTriageChannel(conversationId: string) {
    const user = await auth.requireAuth(context);
    await verifyTriageConversationOwnership(user.userId, conversationId);
    return await triageAgent.getChannel(conversationId);
  },

  async sendTriageMessage(conversationId: string, message: string) {
    const user = await auth.requireAuth(context);
    await verifyTriageConversationOwnership(user.userId, conversationId);

    const rateLimit = await checkAndIncrement(user.userId, 'sendTriageMessage', TRIAGE_RATE_LIMIT, TRIAGE_RATE_LIMIT_WINDOW_MS);
    if (!rateLimit.allowed) {
      throw new ApiError('Rate limited', 429, { name: 'RateLimited' });
    }

    try {
      await triageAgent.stream(message, {
        conversationId,
        userId: user.userId,
        channelId: conversationId,
        context: { userId: user.userId, originalMessage: message },
      });
    } catch (e) {
      logger.error('agent_error', { userId: user.userId, conversationId, error: e instanceof Error ? e.name : 'unknown' });
      metrics.emit('AgentErrors', 1, { unit: 'Count' });
      logger.info('metric_emitted', { name: 'AgentErrors', unit: 'Count', value: 1 });
      throw e;
    }

    // Never log the message text — only that a message happened.
    logger.info('triage_message', { userId: user.userId, conversationId });
    metrics.emit('TriageMessages', 1, { unit: 'Count' });
    logger.info('metric_emitted', { name: 'TriageMessages', unit: 'Count', value: 1 });

    return { sent: true };
  },

  async getTriageConversation(conversationId: string) {
    const user = await auth.requireAuth(context);
    await verifyTriageConversationOwnership(user.userId, conversationId);
    return await triageAgent.getConversation(conversationId);
  },
}));
