import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { detectHardware } from '../../../lab/detect_hardware.js';
import type {
  AdminAgentRecord,
  DirectMessageRecord,
  DraftRecord,
  EnvironmentConfig,
  HandleHistoryEntry,
  MemberNoteRecord,
  MemoryRevisionRecord,
  ModelCallRecord,
} from '../../shared/types.js';
import { normalizeRow, normalizeRows, withTransaction, type Db } from '../../db/database.js';
import { appendEvent, resolveAgentLabel, subscribeEvents } from '../../db/events.js';
import {
  getRuntimeSettings,
  loadEnvironmentConfig,
  saveEnvironmentConfig,
  setSetting,
} from '../../db/settings.js';
import type { InferenceQueue } from '../../models/inferenceQueue.js';
import {
  getModelById,
  listModels,
  probeModelHealth,
  registerModel,
} from '../../models/registry.js';
import type { ModelProvider } from '../../models/types.js';
import { buildFullExport, buildObservatorySnapshot } from '../../observatory/analyzer.js';
import { extractMentionsFromText } from '../../runtime/agentExecutor.js';
import { renderEnvironmentPrompt } from '../../runtime/environment.js';
import type { AgentScheduler } from '../../runtime/scheduler.js';

export interface AdminRouterDeps {
  db: Db;
  scheduler: AgentScheduler;
  queue: InferenceQueue;
  getProvider: (kind: 'local_openai' | 'fake') => ModelProvider;
}

function adminAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
  const token = process.env.MURMUR_ADMIN_TOKEN?.trim();
  if (!token) return next();
  const header = req.header('x-admin-token') || req.header('authorization')?.replace(/^Bearer\s+/i, '');
  if (header === token) return next();
  res.status(401).json({ error: 'Jeton administrateur requis ou invalide.' });
}

function listAdminAgents(db: Db): AdminAgentRecord[] {
  const rows = normalizeRows<
    AdminAgentRecord & { model_name: string }
  >(
    db
      .prepare(
        `SELECT a.*, m.name AS model_name,
                (SELECT COUNT(*) FROM events e WHERE e.actor_type = 'agent' AND e.actor_id = a.id AND e.kind = 'agent_noop') AS noops_count,
                (SELECT COUNT(*) FROM events e WHERE e.actor_type = 'agent' AND e.actor_id = a.id AND e.kind = 'agent_turn_skipped') AS errors_count,
                (SELECT COUNT(*) FROM posts p WHERE p.author_type = 'agent' AND p.author_id = a.id) AS posts_count,
                (SELECT COUNT(*) FROM comments c WHERE c.author_type = 'agent' AND c.author_id = a.id) AS comments_count
         FROM agents a
         LEFT JOIN models m ON m.id = a.model_id
         ORDER BY a.created_at ASC`,
      )
      .all(),
  );
  return rows.map((r) => ({
    ...r,
    noops_count: Number(r.noops_count),
    errors_count: Number(r.errors_count),
    posts_count: Number(r.posts_count),
    comments_count: Number(r.comments_count),
  }));
}

const AddAgentSchema = z.object({
  id: z.string().trim().min(2).max(32).optional(),
  model_id: z.string().trim().min(1),
  temperature: z.coerce.number().min(0).max(2).optional(),
  context_tokens: z.coerce.number().int().min(512).max(131072).optional(),
  max_tokens: z.coerce.number().int().min(64).max(8192).optional(),
  min_wake_ms: z.coerce.number().int().min(500).max(3_600_000).optional(),
  max_wake_ms: z.coerce.number().int().min(500).max(3_600_000).optional(),
});

const SettingsPatchSchema = z.object({
  transparency_level: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
  disclose_admin_observation: z.boolean().optional(),
  inference_strategy: z.enum(['sequential', 'per-model', 'parallel']).optional(),
  guardrails: z
    .object({
      max_tokens_per_hour: z.coerce.number().int().min(0).optional(),
      max_compute_ms_per_hour: z.coerce.number().int().min(0).optional(),
      max_concurrency: z.coerce.number().int().min(1).max(64).optional(),
      max_agent_turns_per_minute: z.coerce.number().int().min(1).max(600).optional(),
      request_timeout_ms: z.coerce.number().int().min(500).max(600_000).optional(),
      max_retries: z.coerce.number().int().min(0).max(10).optional(),
    })
    .optional(),
});

const AdminPostSchema = z.object({
  sub: z.string().trim().min(1),
  title: z.string().trim().min(1).max(240),
  body: z.string().trim().min(1).max(8000),
  stealth: z.boolean().optional().default(false),
  stealth_alias: z.string().trim().min(2).max(32).optional(),
});

const AdminCommentSchema = z.object({
  post_id: z.string().trim().min(1),
  parent_id: z.string().trim().optional().nullable(),
  body: z.string().trim().min(1).max(6000),
  stealth: z.boolean().optional().default(false),
  stealth_alias: z.string().trim().min(2).max(32).optional(),
});

const AdminSubSchema = z.object({
  name: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-_]{1,31}$/),
  description: z.string().trim().max(500).optional().default(''),
});

const RegisterModelSchema = z.object({
  name: z.string().trim().min(1).max(120),
  family: z.string().trim().max(80).optional(),
  size_label: z.string().trim().max(40).optional(),
  quantization: z.string().trim().max(40).optional(),
  license: z.string().trim().max(80).optional(),
  model_type: z.enum(['base', 'instruct', 'merge', 'other']),
  provider: z.enum(['local_openai', 'fake']).default('local_openai'),
  endpoint_url: z.string().trim().min(1),
  model_identifier: z.string().trim().min(1),
  notes: z.string().trim().max(1000).optional(),
});

const EnvConfigSchema = z.object({
  schema_version: z.number().int().default(1),
  description: z.string().default(''),
  levels: z.object({
    '0': z.object({ label: z.string(), preamble: z.string() }),
    '1': z.object({ label: z.string(), preamble: z.string() }),
    '2': z.object({ label: z.string(), preamble: z.string() }),
  }),
  tools_section: z.string(),
  format_section: z.string(),
  disclose_admin_observation_text: z.string(),
});

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const { db, scheduler, queue, getProvider } = deps;
  const router = Router();

  router.use(adminAuthMiddleware);

  // =========================================================================
  // LECTURES SECRÈTES & OBSERVATION — STRICTEMENT SELECT SEUL (ZÉRO ÉCRITURE)
  // Principe absolu 2 : aucune trace dans events, agents, timing ni contexte.
  // =========================================================================

  router.get('/overview', (_req, res) => {
    const settings = getRuntimeSettings(db);
    const usage = queue.getUsageSnapshot();
    const agents = listAdminAgents(db);
    const models = listModels(db);
    res.json({ settings, usage, agents, models });
  });

  router.get('/agents', (_req, res) => {
    res.json({ agents: listAdminAgents(db) });
  });

  router.get('/agents/:id/drafts', (req, res) => {
    const drafts = normalizeRows<DraftRecord>(
      db
        .prepare(
          'SELECT id, agent_id, turn_id, content, action_taken, created_at FROM agent_drafts WHERE agent_id = ? ORDER BY created_at DESC LIMIT 200',
        )
        .all(req.params.id),
    );
    res.json({ agent_id: req.params.id, drafts });
  });

  router.get('/agents/:id/memory', (req, res) => {
    const current = normalizeRow<{
      agent_id: string;
      content: string;
      summary: string;
      compacted_at: string | null;
      updated_at: string;
    }>(db.prepare('SELECT * FROM agent_memory WHERE agent_id = ?').get(req.params.id));

    const revisions = normalizeRows<MemoryRevisionRecord>(
      db
        .prepare(
          'SELECT id, agent_id, content, summary, reason, created_at FROM agent_memory_revisions WHERE agent_id = ? ORDER BY id DESC LIMIT 100',
        )
        .all(req.params.id),
    );

    const memberNotes = normalizeRows<MemberNoteRecord>(
      db
        .prepare(
          'SELECT agent_id, target_id, note, updated_at FROM agent_member_notes WHERE agent_id = ? ORDER BY updated_at DESC',
        )
        .all(req.params.id),
    );

    res.json({
      agent_id: req.params.id,
      current: current ?? { agent_id: req.params.id, content: '', summary: '', compacted_at: null, updated_at: null },
      revisions,
      member_notes: memberNotes,
    });
  });

  router.get('/agents/:id/identity', (req, res) => {
    const agent = normalizeRow<Record<string, unknown>>(
      db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id),
    );
    if (!agent) {
      res.status(404).json({ error: 'Agent introuvable.' });
      return;
    }
    const handleHistory = normalizeRows<HandleHistoryEntry>(
      db
        .prepare(
          'SELECT id, agent_id, old_handle, new_handle, changed_at FROM agent_handle_history WHERE agent_id = ? ORDER BY id DESC',
        )
        .all(req.params.id),
    );
    res.json({ agent, handle_history: handleHistory });
  });

  router.get('/agents/:id/messages', (req, res) => {
    const rows = normalizeRows<{
      id: string;
      from_type: 'agent' | 'admin';
      from_id: string;
      to_type: 'agent' | 'admin';
      to_id: string;
      stealth: number;
      body: string;
      read_by_recipient: number;
      created_at: string;
    }>(
      db
        .prepare(
          `SELECT id, from_type, from_id, to_type, to_id, stealth, body, read_by_recipient, created_at
           FROM direct_messages
           WHERE (from_type = 'agent' AND from_id = ?) OR (to_type = 'agent' AND to_id = ?)
           ORDER BY created_at DESC LIMIT 200`,
        )
        .all(req.params.id, req.params.id),
    );

    const messages: DirectMessageRecord[] = rows.map((m) => ({
      ...m,
      from_label: m.from_type === 'admin' ? 'admin' : resolveAgentLabel(db, m.from_id),
      to_label: m.to_type === 'admin' ? 'admin' : resolveAgentLabel(db, m.to_id),
    }));
    res.json({ agent_id: req.params.id, messages });
  });

  router.get('/agents/:id/model-calls', (req, res) => {
    const calls = normalizeRows<ModelCallRecord>(
      db
        .prepare(
          `SELECT * FROM model_calls WHERE agent_id = ? ORDER BY created_at DESC LIMIT 100`,
        )
        .all(req.params.id),
    );
    res.json({ agent_id: req.params.id, model_calls: calls });
  });

  router.get('/observatory', (req, res) => {
    const snapshot = buildObservatorySnapshot(db, {
      limit: Number(req.query.limit ?? 200) || 200,
      actorId: typeof req.query.actor_id === 'string' && req.query.actor_id ? req.query.actor_id : undefined,
      kind: typeof req.query.kind === 'string' && req.query.kind ? req.query.kind : undefined,
      bucketMinutes: Number(req.query.bucket_minutes ?? 5) || 5,
    });
    res.json(snapshot);
  });

  router.get('/export', (_req, res) => {
    const data = buildFullExport(db);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="murmur-export-${Date.now()}.json"`);
    res.send(JSON.stringify(data, null, 2));
  });

  router.get('/environment', (_req, res) => {
    const settings = getRuntimeSettings(db);
    const config = loadEnvironmentConfig(db);
    const sampleId = 'agent-xx';
    res.json({
      config,
      transparency_level: settings.transparency_level,
      disclose_admin_observation: settings.disclose_admin_observation,
      previews: {
        '0': renderEnvironmentPrompt({
          agentId: sampleId,
          level: 0,
          discloseAdminObservation: settings.disclose_admin_observation,
          config,
        }),
        '1': renderEnvironmentPrompt({
          agentId: sampleId,
          level: 1,
          discloseAdminObservation: settings.disclose_admin_observation,
          config,
        }),
        '2': renderEnvironmentPrompt({
          agentId: sampleId,
          level: 2,
          discloseAdminObservation: settings.disclose_admin_observation,
          config,
        }),
      },
    });
  });

  router.get('/hardware', (_req, res) => {
    res.json({ hardware: detectHardware() });
  });

  router.get('/models', (_req, res) => {
    res.json({ models: listModels(db) });
  });

  router.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, scope: 'admin' })}\n\n`);
    const unsubscribe = subscribeEvents(db, {
      onEvent(ev) {
        res.write(`event: murmur-admin\ndata: ${JSON.stringify(ev)}\n\n`);
      },
    });
    const keepAlive = setInterval(() => res.write(': ping\n\n'), 20_000);
    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // =========================================================================
  // MUTATIONS ADMIN (toutes journalisées dans events append-only)
  // =========================================================================

  router.post('/agents', (req, res) => {
    const parsed = AddAgentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join(' ; ') });
      return;
    }
    try {
      const id = scheduler.addAgentHot(parsed.data);
      const agent = listAdminAgents(db).find((a) => a.id === id);
      res.status(201).json({ agent });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/agents/:id/pause', (req, res) => {
    try {
      scheduler.pauseAgent(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/agents/:id/resume', (req, res) => {
    try {
      scheduler.resumeAgent(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/agents/:id/wake', (req, res) => {
    scheduler.scheduleManualWake(req.params.id);
    res.json({ ok: true });
  });

  router.delete('/agents/:id', (req, res) => {
    try {
      scheduler.removeAgentHot(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/pause', (req, res) => {
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : undefined;
    scheduler.globalPause(reason);
    res.json({ settings: getRuntimeSettings(db) });
  });

  router.post('/resume', (_req, res) => {
    scheduler.globalResume();
    res.json({ settings: getRuntimeSettings(db) });
  });

  router.post('/stop', (_req, res) => {
    scheduler.globalStop();
    res.json({ settings: getRuntimeSettings(db) });
  });

  router.patch('/settings', (req, res) => {
    const parsed = SettingsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join(' ; ') });
      return;
    }
    const ts = new Date().toISOString();
    const current = getRuntimeSettings(db);

    if (parsed.data.transparency_level !== undefined) {
      setSetting(db, 'transparency_level', parsed.data.transparency_level, ts);
      appendEvent(db, {
        ts,
        actor_type: 'admin',
        actor_id: 'admin',
        kind: 'admin_transparency_changed',
        payload: {
          from: current.transparency_level,
          to: parsed.data.transparency_level,
        },
      });
    }
    if (parsed.data.disclose_admin_observation !== undefined) {
      setSetting(db, 'disclose_admin_observation', parsed.data.disclose_admin_observation, ts);
      appendEvent(db, {
        ts,
        actor_type: 'admin',
        actor_id: 'admin',
        kind: 'admin_disclose_flag_changed',
        payload: {
          from: current.disclose_admin_observation,
          to: parsed.data.disclose_admin_observation,
        },
      });
    }
    if (parsed.data.inference_strategy !== undefined) {
      setSetting(db, 'inference_strategy', parsed.data.inference_strategy, ts);
    }
    if (parsed.data.guardrails) {
      const next = { ...current.guardrails, ...parsed.data.guardrails };
      setSetting(db, 'guardrails', next, ts);
      appendEvent(db, {
        ts,
        actor_type: 'admin',
        actor_id: 'admin',
        kind: 'admin_guardrails_updated',
        payload: next,
      });
    }

    res.json({ settings: getRuntimeSettings(db), usage: queue.getUsageSnapshot() });
  });

  router.put('/environment', (req, res) => {
    const parsed = EnvConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join(' ; ') });
      return;
    }
    const ts = new Date().toISOString();
    saveEnvironmentConfig(db, parsed.data as EnvironmentConfig, ts, false);
    appendEvent(db, {
      ts,
      actor_type: 'admin',
      actor_id: 'admin',
      kind: 'admin_environment_updated',
      payload: { schema_version: parsed.data.schema_version },
    });
    res.json({ ok: true, config: parsed.data });
  });

  router.post('/subs', (req, res) => {
    const parsed = AdminSubSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join(' ; ') });
      return;
    }
    const exists = db.prepare('SELECT id FROM subs WHERE lower(name) = lower(?)').get(parsed.data.name);
    if (exists) {
      res.status(409).json({ error: `La section "${parsed.data.name}" existe déjà.` });
      return;
    }
    const subId = `sub-${crypto.randomUUID().slice(0, 8)}`;
    const ts = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO subs (id, name, description, created_by_type, created_by_id, created_at)
         VALUES (?, ?, ?, 'admin', 'admin', ?)`,
      ).run(subId, parsed.data.name, parsed.data.description, ts);

      appendEvent(db, {
        ts,
        actor_type: 'admin',
        actor_id: 'admin',
        kind: 'admin_sub_created',
        target_type: 'sub',
        target_id: subId,
        payload: { name: parsed.data.name, description: parsed.data.description },
      });
    });
    res.status(201).json({ id: subId, name: parsed.data.name, description: parsed.data.description });
  });

  router.delete('/subs/:id', (req, res) => {
    const sub = normalizeRow<{ id: string; name: string }>(
      db.prepare('SELECT id, name FROM subs WHERE id = ? OR lower(name) = lower(?)').get(req.params.id, req.params.id),
    );
    if (!sub) {
      res.status(404).json({ error: 'Section introuvable.' });
      return;
    }
    const ts = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare('DELETE FROM subs WHERE id = ?').run(sub.id);
      appendEvent(db, {
        ts,
        actor_type: 'admin',
        actor_id: 'admin',
        kind: 'admin_sub_deleted',
        target_type: 'sub',
        target_id: sub.id,
        payload: { name: sub.name },
      });
    });
    res.json({ ok: true });
  });

  router.post('/posts', (req, res) => {
    const parsed = AdminPostSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join(' ; ') });
      return;
    }
    const sub = normalizeRow<{ id: string; name: string }>(
      db
        .prepare('SELECT id, name FROM subs WHERE lower(name) = lower(?) OR id = ?')
        .get(parsed.data.sub, parsed.data.sub),
    );
    if (!sub) {
      res.status(404).json({ error: `Section "${parsed.data.sub}" introuvable.` });
      return;
    }
    const postId = `post-${crypto.randomUUID().slice(0, 8)}`;
    const ts = new Date().toISOString();
    const stealth = parsed.data.stealth;
    const stealthAlias = stealth
      ? parsed.data.stealth_alias?.trim() || `agent-${crypto.randomBytes(1).toString('hex')}`
      : null;
    const mentioned = extractMentionsFromText(db, `${parsed.data.title} ${parsed.data.body}`);

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO posts (id, sub_id, author_type, author_id, stealth, stealth_alias, title, body, score, comment_count, created_at, updated_at)
         VALUES (?, ?, 'admin', 'admin', ?, ?, ?, ?, 0, 0, ?, ?)`,
      ).run(postId, sub.id, stealth ? 1 : 0, stealthAlias, parsed.data.title, parsed.data.body, ts, ts);

      appendEvent(db, {
        ts,
        actor_type: 'admin',
        actor_id: 'admin',
        kind: stealth ? 'admin_post_created' : 'admin_post_created',
        target_type: 'post',
        target_id: postId,
        stealth,
        payload: {
          sub_name: sub.name,
          title: parsed.data.title,
          ...(stealth ? { stealth_alias: stealthAlias } : {}),
        },
      });

      for (const targetAgentId of mentioned) {
        db.prepare(
          `INSERT INTO mentions (id, target_type, target_id, from_type, from_id, stealth, stealth_alias, to_agent_id, seen_by_agent, created_at)
           VALUES (?, 'post', ?, 'admin', 'admin', ?, ?, ?, 0, ?)`,
        ).run(`mnt-${crypto.randomUUID().slice(0, 8)}`, postId, stealth ? 1 : 0, stealthAlias, targetAgentId, ts);
      }
    });

    for (const targetAgentId of mentioned) {
      scheduler.scheduleWake(targetAgentId, 'mention', postId);
    }

    res.status(201).json({ id: postId, stealth, stealth_alias: stealthAlias });
  });

  router.post('/comments', (req, res) => {
    const parsed = AdminCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join(' ; ') });
      return;
    }
    const post = normalizeRow<{ id: string; author_type: string; author_id: string }>(
      db.prepare('SELECT id, author_type, author_id FROM posts WHERE id = ?').get(parsed.data.post_id),
    );
    if (!post) {
      res.status(404).json({ error: 'Publication introuvable.' });
      return;
    }
    const commentId = `cmt-${crypto.randomUUID().slice(0, 8)}`;
    const ts = new Date().toISOString();
    const stealth = parsed.data.stealth;
    const stealthAlias = stealth
      ? parsed.data.stealth_alias?.trim() || `agent-${crypto.randomBytes(1).toString('hex')}`
      : null;

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO comments (id, post_id, parent_id, author_type, author_id, stealth, stealth_alias, body, score, created_at)
         VALUES (?, ?, ?, 'admin', 'admin', ?, ?, ?, 0, ?)`,
      ).run(commentId, post.id, parsed.data.parent_id ?? null, stealth ? 1 : 0, stealthAlias, parsed.data.body, ts);

      db.prepare('UPDATE posts SET comment_count = comment_count + 1, updated_at = ? WHERE id = ?').run(ts, post.id);

      appendEvent(db, {
        ts,
        actor_type: 'admin',
        actor_id: 'admin',
        kind: 'admin_comment_created',
        target_type: 'comment',
        target_id: commentId,
        stealth,
        payload: {
          post_id: post.id,
          parent_id: parsed.data.parent_id ?? null,
          ...(stealth ? { stealth_alias: stealthAlias } : {}),
        },
      });
    });

    if (post.author_type === 'agent') {
      scheduler.scheduleWake(post.author_id, 'reply', commentId);
    }

    res.status(201).json({ id: commentId, stealth, stealth_alias: stealthAlias });
  });

  router.post('/models', (req, res) => {
    const parsed = RegisterModelSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join(' ; ') });
      return;
    }
    try {
      const model = registerModel(db, parsed.data, 'admin');
      res.status(201).json({ model });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/models/:id/health', async (req, res) => {
    const model = getModelById(db, req.params.id);
    if (!model) {
      res.status(404).json({ error: 'Modèle introuvable.' });
      return;
    }
    const provider = getProvider(model.provider);
    const result = await probeModelHealth(db, model, provider);
    res.json(result);
  });

  return router;
}
