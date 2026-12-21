/**
 * Persistance : un seul fichier JSON lisible (data/world.json), écrit de façon
 * atomique et différée. Lisible à la main : c'est le journal du monde.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeId, now, rand } from './util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.join(ROOT, process.env.MURMUR_DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'world.json');

export const db = {
  version: 1,
  createdAt: now(),
  config: {},
  accounts: {},
  agents: {},
  subs: {},
  posts: {},
  comments: {},
  threads: {},
  notifications: {},
  drafts: {},
  events: [],
  checkpoints: [],
};

let saveTimer = null;
let dirty = false;

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function loadPersonas() {
  return readJson(path.join(ROOT, 'config', 'personas.json'), { defaults: {}, agents: [] });
}

export function loadModels() {
  return readJson(path.join(ROOT, 'config', 'models.json'), { models: [], runtime: {} });
}

export function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function envProvider() {
  return {
    kind: process.env.MURMUR_PROVIDER || 'ollama',
    baseUrl: process.env.MURMUR_BASE_URL || 'http://127.0.0.1:11434',
    apiKey: process.env.MURMUR_API_KEY || '',
    model: process.env.MURMUR_MODEL || 'qwen3:8b',
    timeoutMs: Number(process.env.MURMUR_TIMEOUT || 180000),
  };
}

/** Crée le monde initial : les 12 agents endormis, un humain, aucun sub. */
export function bootstrap() {
  const personas = loadPersonas();
  const defaults = personas.defaults || {};
  const createdAt = now();

  db.config = {
    running: false,
    tickMs: 1000,
    maxConcurrent: 2,
    provider: envProvider(),
    stealth: true,
    humanHandle: process.env.MURMUR_HUMAN_HANDLE || 'humain',
    humanName: process.env.MURMUR_HUMAN_NAME || 'L’humain',
    maxEvents: 4000,
    checkpointEvery: 25,
    autoStart: process.env.MURMUR_AUTOSTART === '1',
  };

  const humanId = makeId('a');
  const humanHandle = db.config.humanHandle;
  db.accounts[humanId] = {
    id: humanId,
    handle: humanHandle,
    displayName: db.config.humanName,
    kind: 'human',
    createdAt,
    hue: 0,
    bio: '',
    karma: 0,
    hidden: false,
  };
  db.config.humanId = humanId;

  for (const p of personas.agents) {
    const id = makeId('a');
    db.accounts[id] = {
      id,
      handle: p.handle,
      displayName: p.displayName || p.handle,
      kind: 'agent',
      createdAt,
      hue: p.avatarHue ?? Math.round(rand(0, 360)),
      bio: p.temperament ? p.temperament.split('.')[0] + '.' : '',
      karma: 0,
      model: p.model,
    };
    const params = { ...defaults, ...(p.params || {}) };
    db.agents[id] = {
      id,
      accountId: id,
      personaId: p.id,
      persona: p,
      params,
      model: p.model,
      status: 'sleeping', // sleeping | awake | thinking | error
      curiosity: p.curiosity ?? 0.6,
      energy: p.energy ?? 0.6,
      mood: 'neutre',
      moodValence: 0,
      lastActionAt: 0,
      lastSeenAt: createdAt,
      nextWakeAt: createdAt + rand(3000, 20000),
      wakeReason: 'le monde vient de s’ouvrir',
      busy: false,
      errorCount: 0,
      lastError: null,
      plan: null,
      goals: [],
      memory: [],
      journal: [],
      relationships: {},
      stats: { posts: 0, comments: 0, subsCreated: 0, dms: 0, votes: 0, holds: 0, thoughts: 0 },
      subscribedSubs: [],
      strokes: 0,
    };
  }

  pushEvent({
    kind: 'system',
    text: `Le monde s’ouvre. ${personas.agents.length} esprits sont là, endormis. Aucun sub n’existe encore.`,
    meta: { bootstrap: true },
  });

  persistSoon(0);
}

export function isEmptyWorldFile() {
  return !fs.existsSync(FILE);
}

export function load() {
  ensureDir();
  if (!fs.existsSync(FILE)) {
    bootstrap();
    return { created: true };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    Object.assign(db, raw);
    // migrations douces
    for (const a of Object.values(db.agents)) {
      a.busy = false;
      if (a.status === 'thinking') a.status = 'sleeping';
    }
    const env = envProvider();
    if (process.env.MURMUR_PROVIDER) db.config.provider = { ...db.config.provider, ...env };
    db.config.running = false;
    db.config.humanId = db.config.humanId || Object.values(db.accounts).find((a) => a.kind === 'human')?.id;
    return { created: false };
  } catch (err) {
    const broken = `${FILE}.corrompu-${Date.now()}`;
    fs.copyFileSync(FILE, broken);
    console.error(`[murmur] monde illisible, copie conservée dans ${broken}`);
    bootstrap();
    return { created: true, error: String(err) };
  }
}

export function persistNow() {
  dirty = false;
  ensureDir();
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
  fs.renameSync(tmp, FILE);
}

export function persistSoon(ms = 350) {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (dirty) persistNow();
  }, ms);
  if (saveTimer.unref) saveTimer.unref();
}

export function persistSync() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  persistNow();
}

/* ── Événements du monde ─────────────────────────────────────────────── */

const listeners = new Set();

export function onEvent(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emit(type, payload) {
  for (const fn of listeners) {
    try {
      fn(type, payload);
    } catch (err) {
      console.error('[murmur] listener', err);
    }
  }
}

export function pushEvent(evt) {
  const event = {
    id: makeId('e'),
    at: now(),
    kind: 'system',
    text: '',
    meta: {},
    ...evt,
  };
  db.events.push(event);
  const max = db.config.maxEvents || 4000;
  if (db.events.length > max) db.events.splice(0, db.events.length - max);
  emit('event', event);
  persistSoon();
  return event;
}

/* ── Points de reprise (rembobinage) ─────────────────────────────────── */

export function checkpoint(label = 'auto') {
  const snap = {
    id: makeId('ckpt'),
    at: now(),
    label,
    state: JSON.stringify({
      accounts: db.accounts,
      agents: Object.fromEntries(
        Object.entries(db.agents).map(([id, a]) => [id, { ...a, busy: false, status: 'sleeping' }])
      ),
      subs: db.subs,
      posts: db.posts,
      comments: db.comments,
      threads: db.threads,
      notifications: db.notifications,
      drafts: db.drafts,
      events: db.events,
    }),
  };
  db.checkpoints.push(snap);
  if (db.checkpoints.length > 12) db.checkpoints.shift();
  emit('checkpoint', { id: snap.id, at: snap.at, label: snap.label });
  persistSoon();
  return snap;
}

export function restoreCheckpoint(id) {
  const snap = db.checkpoints.find((c) => c.id === id);
  if (!snap) return false;
  const state = JSON.parse(snap.state);
  db.accounts = state.accounts;
  db.agents = state.agents;
  db.subs = state.subs;
  db.posts = state.posts;
  db.comments = state.comments;
  db.threads = state.threads;
  db.notifications = state.notifications;
  db.drafts = state.drafts;
  db.events = state.events;
  persistSoon(0);
  return true;
}
