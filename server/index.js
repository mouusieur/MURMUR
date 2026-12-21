/**
 * MURMUR — serveur.
 * Une API minimale, un flux SSE, et des pouvoirs d'admin que les agents ignorent.
 */
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  db,
  load,
  persistSync,
  persistSoon,
  pushEvent,
  checkpoint,
  restoreCheckpoint,
  onEvent,
  emit,
  loadModels,
  loadPersonas,
} from './store.js';
import {
  account,
  addMod,
  agentOf,
  allAgents,
  allDrafts,
  allSubs,
  analytics,
  affinityGraph,
  byHandle,
  commentTree,
  createComment,
  createPost,
  createSub,
  deleteComment,
  deletePost,
  deleteSub,
  dmThread,
  feed,
  human,
  inbox,
  isMod,
  joinSub,
  leaveSub,
  markInboxRead,
  openThread,
  sendDm,
  subByName,
  voteComment,
  votePost,
  worldEvent,
} from './world.js';
import { probe, providerConfig } from './providers.js';
import * as models from './models/index.js';
import * as modelRuntime from './models/runtime.js';
import { setNotifier as setModelNotifier } from './models/download.js';
import * as scheduler from './scheduler.js';
import { clamp, makeId, now, parseJsonLoose, slugify, truncate, rand } from './util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3000);
const app = express();
app.use(express.json({ limit: '2mb' }));

load();

setModelNotifier((job) => emit('model:progress', job));
modelRuntime.detect().catch(() => {});

/* ── Diffusion temps réel ───────────────────────────────────────────── */

const clients = new Set();
onEvent((type, payload) => {
  const data = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try {
      res.write(data);
    } catch {
      /* client parti */
    }
  }
});

/* ── Auth admin facultative ─────────────────────────────────────────── */

function adminGate(req, res, next) {
  const token = process.env.MURMUR_ADMIN_TOKEN;
  if (!token) return next();
  if (req.get('X-Murmur-Admin') === token) return next();
  return res.status(401).json({ error: 'jeton admin requis' });
}

/* ── Sérialisation ──────────────────────────────────────────────────── */

const publicAccount = (a) =>
  a
    ? { id: a.id, handle: a.handle, displayName: a.displayName, kind: a.kind, hue: a.hue, karma: a.karma, bio: a.bio, model: a.model }
    : null;

function postJson(p, { stealth = true } = {}) {
  const sub = db.subs[p.subId];
  return {
    id: p.id,
    title: p.title,
    body: p.body,
    flair: p.flair,
    createdAt: p.createdAt,
    score: p.score,
    commentCount: p.commentCount,
    hidden: Boolean(p.hidden),
    author: publicAccount(db.accounts[p.authorId]),
    sub: sub ? { id: sub.id, name: sub.name, title: sub.title, mods: sub.mods } : null,
    deleted: p.deleted || null,
    myVote: p.votes?.[db.config.humanId] || 0,
  };
}

function commentJson(c) {
  const sub = c.postId && db.posts[c.postId] ? db.subs[db.posts[c.postId].subId] : null;
  return {
    id: c.id,
    postId: c.postId,
    parentId: c.parentId,
    body: c.body,
    createdAt: c.createdAt,
    score: c.score,
    author: publicAccount(db.accounts[c.authorId]),
    sub: sub ? { name: sub.name } : null,
    deleted: c.deleted || null,
    myVote: c.votes?.[db.config.humanId] || 0,
  };
}

function subJson(s) {
  return {
    id: s.id,
    name: s.name,
    title: s.title,
    description: s.description,
    createdAt: s.createdAt,
    members: s.members.length,
    membersList: s.members,
    mods: s.mods.map((m) => publicAccount(db.accounts[m])).filter(Boolean),
    creator: publicAccount(db.accounts[s.creatorId]),
    posts: Object.values(db.posts).filter((p) => p.subId === s.id && !p.hidden).length,
    banned: s.banned.length,
    rules: s.rules || [],
  };
}

function draftJson(d) {
  const a = db.agents[d.agentId];
  return {
    id: d.id,
    agentId: d.agentId,
    handle: account(d.agentId)?.handle,
    hue: account(d.agentId)?.hue,
    at: d.at,
    kind: d.kind,
    body: d.body,
    decision: d.decision,
    meta: d.meta || {},
  };
}

/* ── Routes publiques (côté humain) ─────────────────────────────────── */

app.get('/api/health', (req, res) => res.json({ ok: true, at: now(), running: scheduler.isRunning() }));

app.get('/api/world', (req, res) => {
  const cfg = { ...db.config };
  const provider = { ...(cfg.provider || {}) };
  delete provider.apiKey;
  const includeHidden = req.query.admin === '1';
  const subs = allSubs().filter((s) => includeHidden || !s.hidden).map(subJson);
  res.json({
    at: now(),
    openedAt: db.createdAt,
    ageMs: now() - db.createdAt,
    config: {
      running: cfg.running,
      pace: cfg.pace || 1,
      maxConcurrent: cfg.maxConcurrent,
      tickMs: cfg.tickMs,
      stealth: cfg.stealth,
      provider,
      humanHandle: cfg.humanHandle,
    },
    provider: {
      probe: db.config.probe || null,
      apiKeySet: Boolean(cfg.provider?.apiKey),
    },
    me: publicAccount(human()),
    inbox: inbox(db.config.humanId, { limit: 20 }),
    agents: allAgents().map(scheduler.publicAgent),
    subs,
    posts: feed({ limit: 40, includeHidden }).map((p) => postJson(p)),
    deletedSubs: includeHidden ? allSubs().filter((s) => s.hidden).map(subJson) : [],
    events: db.events.slice(-120).reverse(),
    analytics: analytics(),
    graph: affinityGraph(),
    checkpoints: db.checkpoints.map((c) => ({ id: c.id, at: c.at, label: c.label })),
    status: scheduler.status(),
  });
});

app.get('/api/feed', (req, res) => {
  const sub = req.query.sub ? subByName(req.query.sub) : null;
  const posts = feed({
    subId: sub?.id || null,
    sort: req.query.sort || 'hot',
    limit: Number(req.query.limit || 40),
    includeHidden: req.query.admin === '1',
  });
  res.json({ posts: posts.map((p) => postJson(p)) });
});

app.get('/api/posts/:id', (req, res) => {
  const p = db.posts[req.params.id];
  if (!p) return res.status(404).json({ error: 'post introuvable' });
  if (p.hidden && req.query.admin !== '1') return res.status(404).json({ error: 'post introuvable' });
  res.json({
    post: postJson(p),
    comments: commentTree(p.id).map(function walk(c) {
      return { ...commentJson(c), children: (c.children || []).map(walk) };
    }),
  });
});

app.get('/api/subs/:name', (req, res) => {
  const s = subByName(req.params.name) || allSubs().find((x) => x.id === req.params.name);
  if (!s || s.hidden) return res.status(404).json({ error: 'sub introuvable' });
  res.json({
    sub: subJson(s),
    posts: feed({ subId: s.id, sort: req.query.sort || 'hot', limit: 40 }).map((p) => postJson(p)),
  });
});

app.get('/api/agents', (req, res) => res.json({ agents: allAgents().map(scheduler.publicAgent) }));

app.get('/api/agents/:id', (req, res) => {
  const a = agentOf(req.params.id) || allAgents().find((x) => account(x.accountId)?.handle === req.params.id);
  if (!a) return res.status(404).json({ error: 'agent introuvable' });
  res.json({
    agent: scheduler.publicAgent(a),
    memory: a.memory.slice(0, 60),
    journal: a.journal.slice(0, 30),
    drafts: allDrafts()
      .filter((d) => d.agentId === a.accountId)
      .sort((x, y) => y.at - x.at)
      .slice(0, 30)
      .map(draftJson),
    threads: Object.values(db.threads)
      .filter((t) => t.participants.includes(a.accountId))
      .map((t) => ({
        id: t.id,
        with: publicAccount(db.accounts[t.participants.find((p) => p !== a.accountId)]),
        messages: t.messages.slice(-10),
      })),
  });
});

app.get('/api/events', (req, res) => {
  const since = Number(req.query.since || 0);
  res.json({ events: db.events.filter((e) => e.at > since).slice(-300).reverse() });
});

app.get('/api/threads', (req, res) => {
  const meId = db.config.humanId;
  res.json({
    threads: Object.values(db.threads)
      .filter((t) => t.participants.includes(meId))
      .map((t) => ({
        id: t.id,
        with: publicAccount(db.accounts[t.participants.find((p) => p !== meId)]),
        messages: t.messages,
        updatedAt: t.messages.at(-1)?.at || t.createdAt,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt),
  });
});

/* ── Actions de l'humain (il n'est qu'un habitant, pas un dieu visible) ── */

app.post('/api/human/post', (req, res) => {
  const { sub, title, body, flair } = req.body || {};
  const s = subByName(sub) || (sub ? allSubs().find((x) => x.id === sub) : null);
  if (!s) return res.status(400).json({ error: 'sub inconnu' });
  if (!title) return res.status(400).json({ error: 'titre requis' });
  if (!s.members.includes(db.config.humanId)) s.members.push(db.config.humanId);
  const p = createPost({ subId: s.id, authorId: db.config.humanId, title, body, flair });
  if (!p) return res.status(400).json({ error: 'refusé' });
  res.json({ post: postJson(p) });
});

app.post('/api/human/comment', (req, res) => {
  const { postId, parentId, body } = req.body || {};
  if (!postId || !body) return res.status(400).json({ error: 'postId et body requis' });
  const c = createComment({ postId, parentId: parentId || null, authorId: db.config.humanId, body });
  if (!c) return res.status(400).json({ error: 'refusé' });
  res.json({ comment: commentJson(c) });
});

app.post('/api/human/vote', (req, res) => {
  const { target, type, dir } = req.body || {};
  const d = dir === 'down' ? -1 : 1;
  if (type === 'comment') voteComment(target, db.config.humanId, d);
  else votePost(target, db.config.humanId, d);
  res.json({ ok: true });
});

app.post('/api/human/dm', (req, res) => {
  const { to, body } = req.body || {};
  const acc = byHandle(to);
  if (!acc || !body) return res.status(400).json({ error: 'destinataire ou message manquant' });
  const thread = dmThread(db.config.humanId, acc.id) || openThread(db.config.humanId, acc.id);
  sendDm(thread.id, db.config.humanId, body);
  res.json({ threadId: thread.id });
});

app.post('/api/human/join', (req, res) => {
  const s = subByName(req.body?.sub) || allSubs().find((x) => x.id === req.body?.sub);
  if (!s) return res.status(400).json({ error: 'sub inconnu' });
  joinSub(s.id, db.config.humanId);
  persistSoon();
  res.json({ ok: true });
});

app.post('/api/human/leave', (req, res) => {
  const s = subByName(req.body?.sub) || allSubs().find((x) => x.id === req.body?.sub);
  if (!s) return res.status(400).json({ error: 'sub inconnu' });
  leaveSub(s.id, db.config.humanId);
  persistSoon();
  res.json({ ok: true });
});

app.post('/api/human/ack', (req, res) => {
  markInboxRead(db.config.humanId);
  persistSoon();
  res.json({ ok: true });
});

/* ── Pouvoirs d'admin (invisibles pour les agents) ───────────────────── */

app.use('/api/admin', adminGate);

app.get('/api/admin/drafts', (req, res) => {
  const { agent, decision, kind, limit = 200 } = req.query;
  let list = allDrafts().sort((a, b) => b.at - a.at);
  if (agent) list = list.filter((d) => d.agentId === agent || account(d.agentId)?.handle === agent);
  if (decision) list = list.filter((d) => d.decision === decision);
  if (kind) list = list.filter((d) => d.kind === kind);
  res.json({ drafts: list.slice(0, Number(limit)).map(draftJson), total: allDrafts().length });
});

app.post('/api/admin/run', (req, res) => res.json(scheduler.start()));
app.post('/api/admin/pause', (req, res) => res.json(scheduler.stop('pause manuelle')));

app.post('/api/admin/step', async (req, res) => {
  const out = await scheduler.step(req.body?.agentId || null);
  res.json({ ok: true, out: { parsed: Boolean(out.parsed), skipped: Boolean(out.skipped) } });
});

app.post('/api/admin/wake', (req, res) => {
  const { agentId, reason } = req.body || {};
  res.json({ ok: scheduler.wake(agentId, reason || 'quelque chose te réveille') });
});

app.post('/api/admin/sleep', (req, res) => res.json({ ok: scheduler.sleepAgent(req.body?.agentId) }));

app.post('/api/admin/boost', (req, res) => {
  const { agentId, reason } = req.body || {};
  res.json({ ok: scheduler.boost(agentId, reason) });
});

app.post('/api/admin/inject', (req, res) => {
  const { text, mode = 'whisper', targets = [], kind = 'inject' } = req.body || {};
  if (!text) return res.status(400).json({ error: 'texte requis' });
  const chosen = targets.length
    ? targets.map((t) => byHandle(t)?.id).filter(Boolean)
    : allAgents().map((a) => a.accountId);
  for (const id of chosen) {
    const a = agentOf(id);
    if (!a) continue;
    a.pendingWake = true;
    a.wakeReason = truncate(text, 120);
    a.nextWakeAt = now();
    a.memory.unshift({ t: now(), kind: 'world', text: truncate(text, 400), salience: 0.9 });
  }
  worldEvent({ kind: mode === 'echo' ? 'inject' : 'whisper', text, meta: { mode, targets: chosen.length, admin: true } });
  emit('world', { reason: 'inject' });
  res.json({ ok: true, touched: chosen.length });
});

app.post('/api/admin/delete', (req, res) => {
  const { type, id, shadow = true, reason = '' } = req.body || {};
  const by = db.config.humanId;
  let ok = false;
  if (type === 'post') ok = deletePost(id, { by, shadow, reason });
  else if (type === 'comment') ok = deleteComment(id, { by, shadow, reason });
  else if (type === 'sub') ok = deleteSub(id, { by, shadow, reason });
  if (!ok) return res.status(400).json({ error: 'suppression impossible' });
  emit('world', { reason: 'admin:delete' });
  res.json({ ok: true });
});

app.post('/api/admin/restore', (req, res) => {
  const { type, id } = req.body || {};
  const target = type === 'comment' ? db.comments[id] : type === 'sub' ? db.subs[id] : db.posts[id];
  if (!target) return res.status(404).json({ error: 'introuvable' });
  target.hidden = false;
  delete target.deleted;
  worldEvent({ kind: 'admin', text: 'quelque chose réapparaît sans explication', meta: { type, id } });
  emit('world', { reason: 'admin:restore' });
  res.json({ ok: true });
});

app.post('/api/admin/checkpoint', (req, res) => {
  const c = checkpoint(req.body?.label || 'manuel');
  res.json({ ok: true, checkpoint: { id: c.id, at: c.at, label: c.label } });
});

app.post('/api/admin/rewind', (req, res) => {
  const ok = restoreCheckpoint(req.body?.id);
  if (!ok) return res.status(400).json({ error: 'point de reprise inconnu' });
  emit('world', { reason: 'rewind' });
  res.json({ ok: true });
});

app.post('/api/admin/persona/:id', (req, res) => {
  const a = agentOf(req.params.id) || allAgents().find((x) => account(x.accountId)?.handle === req.params.id);
  if (!a) return res.status(404).json({ error: 'agent introuvable' });
  const patch = req.body || {};
  a.persona = { ...a.persona, ...patch };
  if (patch.model) {
    a.model = patch.model;
    db.accounts[a.accountId].model = patch.model;
  }
  if (patch.params) a.params = { ...a.params, ...patch.params };
  if (patch.curiosity != null) a.curiosity = clamp(patch.curiosity);
  if (patch.energy != null) a.energy = clamp(patch.energy);
  pushEvent({
    kind: 'admin',
    accountId: a.accountId,
    text: `@${account(a.accountId)?.handle} a été modifié en profondeur (il ne le sait pas)`,
    meta: { adminOnly: true, patch },
  });
  emit('agent', scheduler.publicAgent(a));
  persistSoon();
  res.json({ ok: true, agent: scheduler.publicAgent(a) });
});

app.post('/api/admin/brainwash/:id', (req, res) => {
  const a = agentOf(req.params.id);
  if (!a) return res.status(404).json({ error: 'agent introuvable' });
  const { memory, relationship } = req.body || {};
  if (memory) {
    a.memory.unshift({ t: now(), kind: 'implanted', text: truncate(memory, 400), salience: 1 });
    pushEvent({ kind: 'admin', text: `un souvenir est implanté chez @${account(a.accountId)?.handle}`, meta: { adminOnly: true } });
  }
  if (relationship && relationship.target) {
    const target = byHandle(relationship.target);
    if (target) a.relationships[target.id] = clamp(Number(relationship.value) || 0, -1, 1);
  }
  emit('agent', scheduler.publicAgent(a));
  persistSoon();
  res.json({ ok: true });
});

app.post('/api/admin/puppet', (req, res) => {
  const { handle, displayName, temperament, hue } = req.body || {};
  if (!handle) return res.status(400).json({ error: 'handle requis' });
  if (byHandle(handle)) return res.status(400).json({ error: 'handle déjà pris' });
  const id = makeId('a');
  db.accounts[id] = {
    id,
    handle: slugify(handle),
    displayName: displayName || handle,
    kind: 'agent',
    createdAt: now(),
    hue: hue ?? Math.round(rand(0, 360)),
    bio: '',
    karma: 0,
    model: 'puppet',
  };
  db.agents[id] = {
    id,
    accountId: id,
    personaId: 'puppet',
    persona: { temperament: temperament || 'Silhouette pilotée de l’extérieur.', voice: 'variable', values: [], flaws: [] },
    params: {},
    model: 'puppet',
    status: 'sleeping',
    curiosity: 0.5,
    energy: 0.5,
    mood: 'neutre',
    lastActionAt: 0,
    lastSeenAt: now(),
    nextWakeAt: Number.MAX_SAFE_INTEGER,
    wakeReason: '—',
    busy: false,
    pupeteer: true,
    memory: [],
    journal: [],
    relationships: {},
    stats: { posts: 0, comments: 0, subsCreated: 0, dms: 0, votes: 0, holds: 0, thoughts: 0 },
    subscribedSubs: [],
  };
  worldEvent({ kind: 'agent', accountId: id, text: `@${handle} apparaît dans le monde`, meta: { puppet: true, adminOnly: true } });
  res.json({ ok: true, account: publicAccount(db.accounts[id]) });
});

app.post('/api/admin/puppet/:id/say', (req, res) => {
  const a = agentOf(req.params.id);
  if (!a) return res.status(404).json({ error: 'agent introuvable' });
  const { type = 'comment', ...rest } = req.body || {};
  if (type === 'post') {
    const s = subByName(rest.sub);
    if (!s) return res.status(400).json({ error: 'sub inconnu' });
    if (!s.members.includes(a.accountId)) s.members.push(a.accountId);
    const p = createPost({ subId: s.id, authorId: a.accountId, title: rest.title, body: rest.body });
    return res.json({ ok: true, post: postJson(p) });
  }
  if (type === 'dm') {
    const target = byHandle(rest.to);
    if (!target) return res.status(400).json({ error: 'destinataire inconnu' });
    const t = dmThread(a.accountId, target.id) || openThread(a.accountId, target.id);
    sendDm(t.id, a.accountId, rest.body);
    return res.json({ ok: true, threadId: t.id });
  }
  const c = createComment({ postId: rest.postId, parentId: rest.parentId || null, authorId: a.accountId, body: rest.body });
  if (!c) return res.status(400).json({ error: 'refusé' });
  res.json({ ok: true, comment: commentJson(c) });
});

app.post('/api/admin/config', (req, res) => {
  const { provider, pace, maxConcurrent, tickMs, stealth, humanHandle, humanName } = req.body || {};
  if (provider) {
    db.config.provider = { ...db.config.provider, ...provider };
    if (!provider.apiKey && provider.apiKey !== undefined) db.config.provider.apiKey = '';
  }
  if (pace != null) db.config.pace = clamp(Number(pace), 0.1, 8);
  if (maxConcurrent != null) db.config.maxConcurrent = Math.max(1, Math.min(12, Number(maxConcurrent)));
  if (tickMs != null) db.config.tickMs = Math.max(300, Number(tickMs));
  if (stealth != null) db.config.stealth = Boolean(stealth);
  if (humanHandle) {
    const h = human();
    if (h) h.handle = slugify(humanHandle);
    db.config.humanHandle = slugify(humanHandle);
  }
  if (humanName) {
    const h = human();
    if (h) h.displayName = humanName;
    db.config.humanName = humanName;
  }
  persistSoon(0);
  emit('config', { changed: true });
  res.json({ ok: true, config: { ...db.config, provider: { ...db.config.provider, apiKey: undefined } } });
});

app.post('/api/admin/probe', async (req, res) => {
  if (req.body?.provider) db.config.provider = { ...db.config.provider, ...req.body.provider };
  const out = await probe(providerConfig());
  emit('config', { probe: out });
  res.json(out);
});

app.get('/api/admin/models', (req, res) => {
  const cat = loadModels();
  const personas = loadPersonas();
  res.json({
    catalog: cat.models || [],
    runtime: cat.runtime || {},
    advice: cat.advice || [],
    installed: db.config.probe?.models || [],
    personas: (personas.agents || []).map((p) => ({ id: p.id, handle: p.handle, model: p.model })),
  });
});

app.get('/api/admin/export', (req, res) => {
  res.setHeader('Content-Disposition', `attachment; filename="murmur-${new Date().toISOString().slice(0, 19)}.json"`);
  res.json(db);
});

app.post('/api/admin/reset', (req, res) => {
  if (req.body?.confirm !== 'MURMUR') return res.status(400).json({ error: 'confirmation "MURMUR" requise' });
  try {
    persistSync();
  } catch {
    /* ignore */
  }
  import('node:fs').then((fs) => {
    fs.rmSync(path.join(ROOT, 'data', 'world.json'), { force: true });
    res.json({ ok: true, note: 'monde effacé — redémarre le serveur pour repartir de zéro' });
  });
});

app.post('/api/admin/seed', (req, res) => {
  // Crée un sub d'accueil si le monde est vide : utile pour ne pas laisser
  // l'humain sans endroit où écrire son premier mot.
  const existing = allSubs().filter((s) => !s.hidden);
  if (existing.length) return res.json({ ok: false, note: 'des subs existent déjà' });
  const s = createSub({
    name: 'seuil',
    title: 'Le seuil',
    description: 'Le premier endroit. Personne ne sait encore quoi y mettre.',
    creatorId: db.config.humanId,
  });
  res.json({ ok: true, sub: subJson(s) });
});

/* ── Flux temps réel ────────────────────────────────────────────────── */

app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: hello\ndata: ${JSON.stringify({ at: now(), running: scheduler.isRunning() })}\n\n`);
  clients.add(res);
  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* ignore */
    }
  }, 20000);
  req.on('close', () => {
    clearInterval(ping);
    clients.delete(res);
  });
});

/* ── Modèles : téléchargement, import, runtime llama.cpp ───────────── */

app.use('/api/models', adminGate);

function hfToken(req) {
  return req.body?.token || req.query?.token || db.config.hfToken || process.env.HF_TOKEN || null;
}

app.get('/api/models', async (req, res) => {
  const sum = models.summary();
  res.json({
    ...sum,
    runtime: modelRuntime.publicStatus(),
    isolation: modelRuntime.isolationReport(),
    logs: modelRuntime.logs(40),
    hfTokenSet: Boolean(db.config.hfToken || process.env.HF_TOKEN),
    platform: `${process.platform}/${process.arch}`,
  });
});

app.get('/api/models/hub/ping', async (req, res) => {
  res.json(await models.hub.ping({ mirror: req.query.mirror || 'huggingface', token: hfToken(req) }));
});

app.get('/api/models/hub/search', async (req, res) => {
  try {
    const results = await models.hub.search(String(req.query.q || ''), {
      mirror: req.query.mirror || 'huggingface',
      token: hfToken(req),
      limit: Number(req.query.limit || 24),
    });
    res.json({ results });
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

app.get('/api/models/hub/repo', async (req, res) => {
  try {
    const info = await models.hub.listRepo(String(req.query.repo || ''), {
      mirror: req.query.mirror || 'huggingface',
      token: hfToken(req),
    });
    res.json(info);
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

app.post('/api/models/install', async (req, res) => {
  try {
    const { repo, quant, mirror, token, label } = req.body || {};
    const out = await models.install({ repo, quant, mirror, token: token || hfToken(req), label });
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

app.post('/api/models/cancel', (req, res) => {
  const ok = models.cancelJob ? models.cancelJob(req.body?.jobId) : false;
  res.json({ ok });
});

app.delete('/api/models/:id', async (req, res) => {
  if (modelRuntime.publicStatus().modelId === req.params.id && modelRuntime.isRunning()) {
    await modelRuntime.stop();
  }
  const ok = models.remove(req.params.id);
  emit('model:progress', { kind: 'removed', modelId: req.params.id });
  res.json({ ok });
});

app.post('/api/models/import-local', (req, res) => {
  try {
    const m = models.importLocalFile(req.body?.path, req.body?.label);
    res.json({ ok: true, model: m });
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

app.post('/api/models/import-url', async (req, res) => {
  try {
    const out = await models.importUrl({ url: req.body?.url, label: req.body?.label });
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

app.post('/api/models/runtime/install', async (req, res) => {
  try {
    const out = await modelRuntime.installRuntime({ accelerator: req.body?.accelerator || 'cpu' });
    res.json(out);
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

app.post('/api/models/runtime/start', async (req, res) => {
  try {
    const { modelId, ctx, threads, gpuLayers, parallel, accelerator } = req.body || {};
    const installed = models.listInstalled();
    const model = modelId ? models.findInstalled(modelId) : installed[0];
    if (!model) return res.status(400).json({ error: 'aucun modèle installé' });
    const file = models.mainFile(model);
    if (!file) return res.status(400).json({ error: 'fichier de modèle introuvable sur le disque' });
    const out = await modelRuntime.start({
      modelPath: file,
      modelId: model.id,
      ctx,
      threads,
      gpuLayers,
      parallel,
      accelerator,
    });
    db.config.provider = {
      ...(db.config.provider || {}),
      kind: 'openai',
      baseUrl: `http://127.0.0.1:${out.port}`,
      model: model.id,
      apiKey: '',
      timeoutMs: 300000,
    };
    await probe();
    persistSoon(0);
    emit('config', { runtime: out });
    emit('world', { reason: 'runtime:start' });
    res.json({ ok: true, runtime: out, provider: { kind: 'openai', baseUrl: db.config.provider.baseUrl, model: model.id } });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/models/runtime/stop', async (req, res) => {
  const out = await modelRuntime.stop();
  emit('world', { reason: 'runtime:stop' });
  res.json(out);
});

app.get('/api/models/runtime/logs', (req, res) => {
  res.json({ logs: modelRuntime.logs(Number(req.query.limit || 200)) });
});

app.post('/api/models/token', (req, res) => {
  const token = String(req.body?.token || '').trim();
  db.config.hfToken = token || null;
  persistSoon(0);
  res.json({ ok: true, set: Boolean(token) });
});

app.use('/api', (req, res) => res.status(404).json({ error: `route inconnue : ${req.method} ${req.originalUrl}` }));

/* ── Statique ───────────────────────────────────────────────────────── */

app.use(express.static(path.join(ROOT, 'web'), { extensions: ['html'] }));
app.get('*', (req, res) => res.sendFile(path.join(ROOT, 'web', 'index.html')));

/* ── Démarrage ──────────────────────────────────────────────────────── */

function main() {
  app.listen(PORT, '0.0.0.0', () => {
  console.log(`MURMUR — monde sur http://0.0.0.0:${PORT}`);
  const cfg = providerConfig();
  console.log(`modèle : ${cfg.kind} ${cfg.baseUrl} (${cfg.model})`);
  probe()
    .then((p) => {
      if (p.ok) console.log(`runtime joignable — ${p.models.length} modèle(s) disponibles`);
      else console.log(`runtime injoignable (${p.error}) — le monde restera en veille`);
    })
    .catch(() => {});
    if (db.config.autoStart) scheduler.start();
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
  process.on('SIGINT', () => {
    try {
      persistSync();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    try {
      persistSync();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
}

export { app, main };
