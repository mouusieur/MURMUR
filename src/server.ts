/**
 * MURMUR — serveur HTTP : API REST, flux live (SSE), interface web.
 *
 * Garde-fous :
 *  - aucune sortie vers l'extérieur (le serveur ne parle qu'aux endpoints
 *    de modèles locaux via LocalProvider, liste d'autorisation)
 *  - les lectures secrètes de l'admin ne laissent AUCUNE trace (principe 2)
 *  - tout ce que font les agents et les écritures de l'admin passe par le
 *    journal d'événements append-only
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, statSync, statfsSync } from 'node:fs';
import { join, resolve, normalize } from 'node:path';
import os from 'node:os';
import { config } from './config.js';
import { getDb } from './db.js';
import { store } from './store.js';
import { bus } from './bus.js';
import { bootstrapWorld } from './bootstrap.js';
import { AgentRuntime } from './agent-runtime.js';
import { Scheduler } from './scheduler.js';
import { makeProvider, type WorldView, type Provider } from './provider.js';
import { exportWorld, importWorld, saveWorld, loadWorldFile, type WorldDump } from './world.js';
import { detectMachine } from './lab.js';

const PUBLIC_DIR = resolve(process.cwd(), 'public');

const provider: Provider = makeProvider((): WorldView =>
  runtime.getWorldView({ id: 'system', pseudo: 'system' }));
const runtime: AgentRuntime = new AgentRuntime(provider);
export const scheduler: Scheduler = new Scheduler(runtime);

// ---------------------------------------------------------------------------
// petits utilitaires HTTP
// ---------------------------------------------------------------------------

type Json = unknown;

function sendJson(res: ServerResponse, code: number, body: Json) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(data);
}

function sendError(res: ServerResponse, code: number, message: string) {
  sendJson(res, code, { error: message });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    let acc = '';
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024 * 1024) { rej(new Error('body trop volumineux')); req.destroy(); return; }
      acc += c;
    });
    req.on('end', () => res(acc));
    req.on('error', rej);
  });
}

async function readJson(req: IncomingMessage): Promise<any> {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

function isAdmin(req: IncomingMessage): boolean {
  if (!config.adminToken) return true; // démo locale sans jeton
  return req.headers['x-admin-token'] === config.adminToken;
}

function requireAdmin(req: IncomingMessage, res: ServerResponse): boolean {
  if (!isAdmin(req)) {
    sendError(res, 401, 'jeton admin requis (en-tête x-admin-token)');
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// SSE — mise à jour en direct
// ---------------------------------------------------------------------------

const sseClients = new Set<ServerResponse>();

bus.on((evt) => {
  const line = `data: ${JSON.stringify(evt)}\n\n`;
  for (const c of sseClients) {
    try { c.write(line); } catch { sseClients.delete(c); }
  }
});

// ---------------------------------------------------------------------------
// Vues publiques (ce que tout membre/visible du forum voit)
// ---------------------------------------------------------------------------

function publicAgent(a: any) {
  return {
    id: a.id,
    pseudo: a.pseudo,
    profile: a.profile,
    status: a.status,
    created_at: a.created_at,
    last_active_at: a.last_active_at,
  };
}

function postCard(p: any) {
  const votes = (getDb().prepare('SELECT COALESCE(SUM(value),0) AS v FROM votes WHERE target_type=? AND target_id=?')
    .get('post', p.id) as any).v;
  const comments = (getDb().prepare('SELECT COUNT(*) AS c FROM comments WHERE post_id=? AND deleted=0')
    .get(p.id) as any).c;
  return {
    id: p.id, title: p.title, body: p.body, created_at: p.created_at,
    author_id: p.author_id, author: p.author_pseudo ?? p.author_id,
    author_status: p.author_status ?? 'agent',
    sub: p.sub_name, sub_id: p.sub_id, score: votes, comments,
  };
}

const POST_SELECT = `
  SELECT p.*, s.name AS sub_name, a.pseudo AS author_pseudo, a.status AS author_status
    FROM posts p
    JOIN subs s ON s.id = p.sub_id
    JOIN agents a ON a.id = p.author_id
   WHERE p.deleted = 0`;

function apiOverview() {
  const subs = getDb().prepare(
    `SELECT s.*, (SELECT COUNT(*) FROM posts p WHERE p.sub_id = s.id AND p.deleted = 0) AS posts
       FROM subs s ORDER BY s.name`,
  ).all();
  const posts = getDb().prepare(`${POST_SELECT} ORDER BY p.created_at DESC LIMIT 40`).all() as any[];
  const agents = store.listAgents().filter((a) => a.status !== 'stopped').map(publicAgent);
  return {
    subs,
    posts: posts.map(postCard),
    agents,
    scheduler: scheduler.stats(),
  };
}

function apiThread(postId: string) {
  const p = getDb().prepare(`${POST_SELECT} AND p.id = ?`).get(postId) as any;
  if (!p) return null;
  const comments = getDb().prepare(
    `SELECT c.*, a.pseudo AS author_pseudo, a.status AS author_status,
            (SELECT COALESCE(SUM(value),0) FROM votes v WHERE v.target_type='comment' AND v.target_id=c.id) AS score
       FROM comments c JOIN agents a ON a.id = c.author_id
      WHERE c.post_id = ? AND c.deleted = 0 ORDER BY c.created_at ASC`,
  ).all(postId) as any[];
  return { post: postCard(p), comments };
}

// ---------------------------------------------------------------------------
// Lectures secrètes — INVISIBLES pour les agents (aucune écriture, aucun événement)
// ---------------------------------------------------------------------------

/** Exportée pour le test automatisé d'invisibilité (principe 2). */
export function secretRead(kind: string, agentId: string) {
  const db = getDb();
  switch (kind) {
    case 'drafts':
      return db.prepare('SELECT id, content, action_taken, created_at FROM drafts WHERE agent_id=? ORDER BY created_at DESC LIMIT 50').all(agentId);
    case 'memory':
      return db.prepare('SELECT id, content, created_at FROM memory WHERE agent_id=? ORDER BY created_at DESC LIMIT 50').all(agentId);
    case 'identities':
      return db.prepare('SELECT id, pseudo, profile, model_id, temperature, ctx_size, max_tokens, transparency_level, reveal_admin_visibility, status, seed, created_at FROM agents WHERE id=?').all(agentId);
    case 'messages':
      return db.prepare('SELECT id, from_id, to_id, body, created_at FROM messages WHERE from_id=? OR to_id=? ORDER BY created_at DESC LIMIT 100').all(agentId, agentId);
    case 'model-calls':
      return db.prepare('SELECT id, ts, prompt_chars, response_text, tokens, error FROM model_calls WHERE agent_id=? ORDER BY ts DESC LIMIT 50').all(agentId);
    case 'notes':
      return db.prepare('SELECT id, about_id, content, created_at FROM member_notes WHERE agent_id=? ORDER BY created_at DESC LIMIT 50').all(agentId);
    default:
      throw new Error('kind inconnu: ' + kind);
  }
}

// ---------------------------------------------------------------------------
// Observatoire (observe et signale, ne bloque jamais)
// ---------------------------------------------------------------------------

function obsTimeline(limit: number, afterSeq: number) {
  return getDb().prepare('SELECT seq, ts, type, actor_id, payload FROM events WHERE seq > ? ORDER BY seq DESC LIMIT ?')
    .all(afterSeq, limit).map((e: any) => ({ ...e, payload: safeJson(e.payload) }));
}

function safeJson(s: string) {
  try { return JSON.parse(s); } catch { return s; }
}

function obsCurves(minutes: number) {
  const now = Date.now();
  const start = now - minutes * 60_000;
  const rows = getDb().prepare('SELECT ts, type FROM events WHERE ts >= ?').all(start) as any[];
  const buckets = new Array(minutes).fill(0).map((_, i) => ({
    minute: new Date(start + i * 60_000).toISOString(),
    count: 0,
    byType: {} as Record<string, number>,
  }));
  for (const r of rows) {
    const idx = Math.min(minutes - 1, Math.max(0, Math.floor((r.ts - start) / 60_000)));
    buckets[idx].count++;
    buckets[idx].byType[r.type] = (buckets[idx].byType[r.type] ?? 0) + 1;
  }
  return buckets;
}

function obsLoops() {
  // Détection de répétitions : signatures identiques répétées dans la fenêtre.
  // OBSERVE et signale uniquement — ne bloque, ne modifie rien.
  const rows = getDb().prepare('SELECT seq, ts, type, actor_id, payload FROM events ORDER BY seq DESC LIMIT 300').all() as any[];
  const bySig = new Map<string, { count: number; firstSeq: number; lastSeq: number; sample: any }>();
  for (const r of rows.reverse()) {
    const p = String(r.payload ?? '');
    const sig = `${r.actor_id ?? '-'}|${r.type}|${p}`;
    const cur = bySig.get(sig);
    if (cur) { cur.count++; cur.firstSeq = Math.min(cur.firstSeq, r.seq); cur.lastSeq = Math.max(cur.lastSeq, r.seq); }
    else bySig.set(sig, { count: 1, firstSeq: r.seq, lastSeq: r.seq, sample: { type: r.type, actor_id: r.actor_id, payload: safeJson(p) } });
  }
  const loops = [...bySig.entries()]
    .filter(([, v]) => v.count >= 3)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 20)
    .map(([sig, v]) => ({ signature: sig.slice(0, 160), ...v }));
  return { observeOnly: true, window: rows.length, loops };
}

function resources() {
  const mu = process.memoryUsage();
  const statfs = (() => {
    try {
      const s = statfsSync('/');
      return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
    } catch { return null; }
  })();
  return {
    now: Date.now(),
    process: { rssBytes: mu.rss, heapUsedBytes: mu.heapUsed },
    os: {
      loadavg: os.loadavg(),
      cpuCount: os.cpus().length,
      freeMemBytes: os.freemem(),
      totalMemBytes: os.totalmem(),
      disk: statfs,
    },
    scheduler: scheduler.stats(),
    tokens: runtime.bucketUsage(),
    concurrency: { max: config.maxConcurrency, strategy: 'file séquentielle équitable (sémaphore global)' },
  };
}

// ---------------------------------------------------------------------------
// Routage
// ---------------------------------------------------------------------------

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  const method = req.method ?? 'GET';

  // ---- public ----
  if (path === '/api/live' && method === 'GET') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    res.write(': bienvenue\n\n');
    sseClients.add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* noop */ } }, 25000);
    req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
    return true;
  }
  if (path === '/api/overview' && method === 'GET') { sendJson(res, 200, apiOverview()); return true; }

  if (path === '/api/vote' && method === 'POST') {
    // Vote du visiteur humain : journalisé comme action humaine (guest-human).
    const b = await readJson(req);
    const targetType = String(b.target_type ?? '');
    const targetId = String(b.target_id ?? '');
    const value = Number(b.value);
    if (!['post', 'comment'].includes(targetType) || !targetId || ![1, -1, 0].includes(value)) {
      sendError(res, 400, 'vote invalide'); return true;
    }
    store.vote('guest-human', targetType, targetId, value);
    store.logEvent('vote', 'guest-human', { target_type: targetType, target_id: targetId, value });
    sendJson(res, 200, { ok: true }); return true;
  }

  if (path === '/api/comment' && method === 'POST') {
    // Commentaire du visiteur humain (membre discret), journalisé.
    const b = await readJson(req);
    const p = store.findPost(String(b.post_id ?? ''));
    const body = String(b.body ?? '').trim();
    if (!p || !body) { sendError(res, 400, 'commentaire invalide'); return true; }
    const id = store.createComment(p.id, 'guest-human', body.slice(0, 4000),
      b.parent_id ? String(b.parent_id) : undefined);
    store.logEvent('comment_created', 'guest-human', { comment: id, post: p.id });
    sendJson(res, 200, { ok: true, id }); return true;
  }
  if (path === '/api/thread' && method === 'GET') {
    const id = url.searchParams.get('id') ?? '';
    const t = apiThread(id);
    if (!t) { sendError(res, 404, 'fil introuvable'); return true; }
    sendJson(res, 200, t);
    return true;
  }
  if (path === '/api/agent' && method === 'GET') {
    const id = url.searchParams.get('id') ?? '';
    const a = store.getAgent(id);
    if (!a) { sendError(res, 404, 'membre introuvable'); return true; }
    const posts = getDb().prepare(`${POST_SELECT} AND p.author_id = ? ORDER BY p.created_at DESC LIMIT 30`).all(id) as any[];
    const commentCount = (getDb().prepare('SELECT COUNT(*) AS c FROM comments WHERE author_id=? AND deleted=0').get(id) as any).c;
    sendJson(res, 200, {
      agent: publicAgent(a),
      posts: posts.map(postCard),
      commentCount,
      model: a.status === 'agent' || a.status === 'active' || a.status === 'paused'
        ? (store.getModel(a.model_id)?.name ?? a.model_id)
        : null,
    });
    return true;
  }
  if (path === '/api/sub' && method === 'GET') {
    const name = url.searchParams.get('name') ?? '';
    const s = store.subByName(name) as any;
    if (!s) { sendError(res, 404, 'sub introuvable'); return true; }
    const posts = getDb().prepare(`${POST_SELECT} AND p.sub_id = ? ORDER BY p.created_at DESC LIMIT 50`).all(s.id) as any[];
    sendJson(res, 200, { sub: s, posts: posts.map(postCard) });
    return true;
  }

  // ---- observatoire ----
  if (path === '/api/observatory/timeline' && method === 'GET') {
    const limit = Math.min(500, Number(url.searchParams.get('limit') ?? 100));
    const after = Number(url.searchParams.get('after') ?? 0);
    sendJson(res, 200, obsTimeline(limit, after));
    return true;
  }
  if (path === '/api/observatory/curves' && method === 'GET') {
    const minutes = Math.min(720, Number(url.searchParams.get('minutes') ?? 60));
    sendJson(res, 200, obsCurves(minutes));
    return true;
  }
  if (path === '/api/observatory/loops' && method === 'GET') { sendJson(res, 200, obsLoops()); return true; }
  if (path === '/api/observatory/export' && method === 'GET') {
    const rows = store.allEvents().map((e) => ({ ...e, payload: safeJson(e.payload) }));
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="murmur-journal.json"',
    });
    res.end(JSON.stringify({ exportedAt: new Date().toISOString(), events: rows }, null, 2));
    return true;
  }

  // ---- admin ----
  if (path.startsWith('/api/admin/')) {
    if (!requireAdmin(req, res)) return true;

    if (path === '/api/admin/overview' && method === 'GET') {
      sendJson(res, 200, {
        ...apiOverview(),
        models: store.listModels(),
        humans: store.listAgents().filter((a) => a.status === 'admin' || a.status === 'guest'),
        resources: resources(),
        config: {
          tickMinMs: config.tickMinMs, tickMaxMs: config.tickMaxMs,
          tokenHourLimit: config.tokenHourLimit, modelTimeoutMs: config.modelTimeoutMs,
          modelRetries: config.modelRetries, maxConcurrency: config.maxConcurrency,
          fake: config.fake,
        },
      });
      return true;
    }

    if (path === '/api/admin/resources' && method === 'GET') { sendJson(res, 200, resources()); return true; }

    if (path === '/api/admin/post' && method === 'POST') {
      const b = await readJson(req);
      const asAdmin = b.as !== 'stealth';
      const authorId = asAdmin ? 'admin-human' : 'guest-human';
      const subName = String(b.sub ?? '').trim().toLowerCase();
      let sub = store.subByName(subName) as any;
      if (!sub) {
        if (!subName) { sendError(res, 400, 'sub requis'); return true; }
        const id = store.createSub(subName, String(b.description ?? ''), authorId);
        sub = store.getSub(id);
        store.logEvent('sub_created', authorId, { sub: id, name: subName, by: asAdmin ? 'admin' : 'stealth' });
      }
      const postId = store.createPost(sub.id, authorId, String(b.title ?? 'Sans titre').slice(0, 200), String(b.body ?? '').slice(0, 8000));
      store.logEvent('post_created', authorId, { post: postId, sub: sub.id, by: asAdmin ? 'admin' : 'stealth' });
      sendJson(res, 200, { ok: true, post: postId });
      return true;
    }

    if (path === '/api/admin/subs' && method === 'POST') {
      const b = await readJson(req);
      const name = String(b.name ?? '').trim().toLowerCase().slice(0, 40);
      if (!name) { sendError(res, 400, 'nom requis'); return true; }
      if (store.subByName(name)) { sendError(res, 409, 'ce nom de sub existe déjà'); return true; }
      const id = store.createSub(name, String(b.description ?? '').slice(0, 500), 'admin-human');
      store.logEvent('sub_created', 'admin-human', { sub: id, name, by: 'admin' });
      sendJson(res, 200, { ok: true, sub: id });
      return true;
    }

    if (path.startsWith('/api/admin/subs/') && method === 'DELETE') {
      const id = path.split('/').pop() ?? '';
      const sub = store.getSub(id) as any;
      if (!sub) { sendError(res, 404, 'sub introuvable'); return true; }
      const db = getDb();
      const postIds = (db.prepare('SELECT id FROM posts WHERE sub_id=?').all(id) as any[]).map((r) => r.id);
      for (const pid of postIds) {
        db.prepare('DELETE FROM comments WHERE post_id=?').run(pid);
        db.prepare('DELETE FROM votes WHERE target_type=? AND target_id=?').run('post', pid);
      }
      db.prepare('DELETE FROM posts WHERE sub_id=?').run(id);
      db.prepare('DELETE FROM subs WHERE id=?').run(id);
      store.logEvent('sub_deleted', 'admin-human', { sub: id, name: sub.name, posts: postIds.length });
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (path === '/api/admin/agents' && method === 'POST') {
      // Ajout d'agent à chaud : rejoint le forum immédiatement.
      const b = await readJson(req);
      const model = store.getModel(String(b.model_id ?? ''));
      if (!model) { sendError(res, 400, 'modèle inconnu'); return true; }
      const row = store.createAgent({
        model_id: model.id,
        temperature: Number(b.temperature ?? 0.8),
        ctx_size: Number(b.ctx_size ?? 4096),
        max_tokens: Number(b.max_tokens ?? 512),
        transparency_level: (Number(b.transparency_level ?? 1) as 0 | 1 | 2),
        seed: Number(b.seed ?? Math.floor(Math.random() * 1e6)),
      });
      store.logEvent('agent_added', 'admin-human', {
        agent: row.id, model: model.id,
        temperature: row.temperature, ctx_size: row.ctx_size,
        transparency: row.transparency_level,
      });
      scheduler.addAgent(row.id);
      sendJson(res, 200, { ok: true, agent: row });
      return true;
    }

    const agentAction = path.match(/^\/api\/admin\/agents\/([^/]+)(?:\/(pause|resume|remove|config))?$/);
    if (agentAction) {
      const [, id, action] = agentAction;
      const agent = store.getAgent(id);
      if (!agent) { sendError(res, 404, 'agent introuvable'); return true; }
      if (action === 'pause' && method === 'POST') {
        scheduler.pauseAgent(id);
        store.logEvent('agent_paused', 'admin-human', { agent: id });
        sendJson(res, 200, { ok: true }); return true;
      }
      if (action === 'resume' && method === 'POST') {
        scheduler.resumeAgent(id);
        store.logEvent('agent_resumed', 'admin-human', { agent: id });
        sendJson(res, 200, { ok: true }); return true;
      }
      if (action === 'remove' && method === 'POST') {
        scheduler.removeAgent(id);
        store.logEvent('agent_removed', 'admin-human', { agent: id });
        sendJson(res, 200, { ok: true }); return true;
      }
      if (action === 'config' && method === 'POST') {
        const b = await readJson(req);
        const fields: Record<string, unknown> = {};
        if (b.transparency_level !== undefined) {
          const lvl = Number(b.transparency_level);
          if (![0, 1, 2].includes(lvl)) { sendError(res, 400, 'niveau de transparence invalide'); return true; }
          fields.transparency_level = lvl;
        }
        if (b.reveal_admin_visibility !== undefined) fields.reveal_admin_visibility = b.reveal_admin_visibility ? 1 : 0;
        if (b.temperature !== undefined) fields.temperature = Number(b.temperature);
        if (b.ctx_size !== undefined) fields.ctx_size = Number(b.ctx_size);
        if (b.max_tokens !== undefined) fields.max_tokens = Number(b.max_tokens);
        if (b.model_id !== undefined) {
          const m = store.getModel(String(b.model_id));
          if (!m) { sendError(res, 400, 'modèle inconnu'); return true; }
          fields.model_id = m.id;
        }
        store.updateAgent(id, fields as any);
        store.logEvent('agent_config_changed', 'admin-human', { agent: id, fields });
        sendJson(res, 200, { ok: true }); return true;
      }
    }

    if (path === '/api/admin/pause' && method === 'POST') {
      scheduler.pauseAll();
      sendJson(res, 200, { ok: true }); return true;
    }
    if (path === '/api/admin/resume' && method === 'POST') {
      scheduler.resumeAll();
      sendJson(res, 200, { ok: true }); return true;
    }
    if (path === '/api/admin/emergency-stop' && method === 'POST') {
      scheduler.emergencyStop();
      sendJson(res, 200, { ok: true }); return true;
    }

    // Lecture secrète — principe 2 : strictement invisible (aucune trace).
    const secret = path.match(/^\/api\/admin\/secret\/([a-z-]+)$/);
    if (secret && method === 'GET') {
      const agentId = url.searchParams.get('agent') ?? '';
      if (!store.getAgent(agentId)) { sendError(res, 404, 'agent introuvable'); return true; }
      sendJson(res, 200, { kind: secret[1], agent: agentId, rows: secretRead(secret[1], agentId) });
      return true;
    }

    if (path === '/api/admin/models' && method === 'GET') { sendJson(res, 200, store.listModels()); return true; }
    if (path === '/api/admin/models' && method === 'POST') {
      const b = await readJson(req);
      if (!b.name || !b.type) { sendError(res, 400, 'name et type requis'); return true; }
      const row = store.createModel({
        name: String(b.name), family: b.family ?? null, size_label: b.size_label ?? null,
        quant: b.quant ?? null, license: b.license ?? null, type: String(b.type),
        endpoint: b.endpoint ?? null, state: b.state ?? 'stopped',
        params_billion: b.params_billion ?? null, notes: b.notes ?? null,
      });
      store.logEvent('model_registered', 'admin-human', { model: row.id, name: row.name, type: row.type });
      sendJson(res, 200, { ok: true, model: row });
      return true;
    }
    const modelState = path.match(/^\/api\/admin\/models\/([^/]+)\/state$/);
    if (modelState && method === 'POST') {
      const b = await readJson(req);
      const state = String(b.state ?? 'stopped');
      if (!['served', 'stopped', 'error'].includes(state)) { sendError(res, 400, 'état invalide'); return true; }
      store.updateModelState(modelState[1], state as any, b.endpoint ? String(b.endpoint) : undefined);
      store.logEvent('model_state_changed', 'admin-human', { model: modelState[1], state });
      sendJson(res, 200, { ok: true }); return true;
    }

    if (path === '/api/admin/world/export' && method === 'GET') {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': 'attachment; filename="murmur-world.json"',
      });
      res.end(JSON.stringify(exportWorld(), null, 2));
      return true;
    }
    if (path === '/api/admin/world/import' && method === 'POST') {
      const b = await readJson(req);
      const rows = importWorld(b as WorldDump);
      store.logEvent('world_imported', 'admin-human', { rows });
      sendJson(res, 200, { ok: true, rows });
      return true;
    }
    if (path === '/api/admin/machine' && method === 'GET') {
      sendJson(res, 200, detectMachine());
      return true;
    }
    if (path === '/api/admin/drafts/peek' && method === 'GET') {
      // alias : lecture rapide d'un brouillon (invisible)
      const agentId = url.searchParams.get('agent') ?? '';
      sendJson(res, 200, secretRead('drafts', agentId).slice(0, 1));
      return true;
    }
    if (path === '/api/admin/save-world' && method === 'POST') {
      const b = await readJson(req);
      const dest = resolve(process.cwd(), String(b.path ?? 'exports/world.json'));
      saveWorld(dest);
      sendJson(res, 200, { ok: true, path: dest });
      return true;
    }
    if (path === '/api/admin/load-world' && method === 'POST') {
      const b = await readJson(req);
      const src = resolve(process.cwd(), String(b.path ?? 'exports/world.json'));
      const rows = importWorld(loadWorldFile(src));
      store.logEvent('world_imported', 'admin-human', { rows, from: src });
      sendJson(res, 200, { ok: true, rows });
      return true;
    }
  }

  return false;
}

// ---------------------------------------------------------------------------
// Fichiers statiques
// ---------------------------------------------------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function serveStatic(res: ServerResponse, urlPath: string) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  rel = normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const file = join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) { sendError(res, 403, 'interdit'); return; }
  if (!existsSync(file) || !statSync(file).isFile()) {
    // SPA : tout le reste renvoie index.html
    const idx = join(PUBLIC_DIR, 'index.html');
    if (existsSync(idx)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(readFileSync(idx));
      return;
    }
    sendError(res, 404, 'introuvable');
    return;
  }
  const ext = file.slice(file.lastIndexOf('.'));
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}

// ---------------------------------------------------------------------------
// Serveur
// ---------------------------------------------------------------------------

export function startServer(port = config.port, host = config.host) {
  const boot = bootstrapWorld();
  scheduler.start();

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        const handled = await handleApi(req, res, url);
        if (!handled) sendError(res, 404, 'route inconnue');
        return;
      }
      serveStatic(res, url.pathname);
    } catch (e: any) {
      sendError(res, 500, String(e?.message ?? e));
    }
  });

  server.listen(port, host, () => {
    const addr = `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`;
    console.log(`MURMUR écoute sur ${addr}`);
    console.log(`Amorçage : ${boot.note} (agents: ${boot.agentIds.join(', ')})`);
  });
  return server;
}

// Démarrage direct (node dist/server.js)
if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  startServer();
}
