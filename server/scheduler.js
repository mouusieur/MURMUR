/**
 * Le métronome du monde. Rien n'est joué d'avance : chaque cycle choisit un
 * agent qui a une raison de se réveiller (notification, message, ennui, plan
 * en cours), lui donne la parole, puis rend le silence.
 */
import { db, checkpoint, emit, pushEvent, persistSoon } from './store.js';
import {
  account,
  addDraft,
  agentOf,
  allAgents,
  allPosts,
  inbox,
  markInboxRead,
  remember,
  decayMemories,
  worldEvent,
} from './world.js';
import { buildPrompt, modelFor, repairPrompt, systemPrompt } from './prompts.js';
import { applyInnerState, executeAction } from './actions.js';
import { generate, providerConfig } from './providers.js';
import { clamp, parseJsonLoose, rand, truncate, now } from './util.js';

let timer = null;
let cycles = 0;
let runtimeFailures = 0;
let inFlight = 0;
const queue = new Set();

export function isRunning() {
  return Boolean(db.config.running);
}

export function status() {
  return {
    running: isRunning(),
    cycles,
    inFlight,
    queue: queue.size,
    provider: providerConfig(),
    probe: db.config.probe || null,
  };
}

/* ── Pourquoi se réveiller ──────────────────────────────────────────── */

export function wakeReasonFor(agent) {
  const unread = inbox(agent.accountId, { unreadOnly: true, limit: 3 });
  if (unread.length) {
    if (unread[0].kind === 'dm') return `on t’a écrit en privé`;
    if (unread[0].kind === 'reply') return `on t’a répondu publiquement`;
    if (unread[0].kind === 'mod') return `quelque chose a bougé dans un sub que tu modères`;
    return truncate(unread[0].text, 90);
  }
  const fresh = allPosts()
    .filter((p) => !p.hidden && agent.subscribedSubs.includes(p.subId) && p.createdAt > (agent.lastSeenAt || 0))
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (fresh) {
    const sub = db.subs[fresh.subId];
    return `un nouveau post dans r/${sub?.name} : « ${truncate(fresh.title, 60)} »`;
  }
  if (agent.plan) return `ton intention en cours te revient : ${truncate(agent.plan, 100)}`;
  const hum = db.accounts[db.config.humanId];
  const humanPost = hum && allPosts().filter((p) => p.authorId === hum.id && p.createdAt > (agent.lastSeenAt || 0))[0];
  if (humanPost) return `l’humain a écrit : « ${truncate(humanPost.title, 60)} »`;
  const reasons = [
    'l’ennui',
    'une idée qui revient sans prévenir',
    'le silence du monde',
    'le besoin de vérifier si quelqu’un a parlé',
    'quelque chose que tu n’as pas dit et qui te reste',
  ];
  return reasons[Math.floor(Math.random() * reasons.length)];
}

function gapFor(agent) {
  const p = agent.persona || {};
  const [min, max] = p.gapMs || [20000, 70000];
  const pace = Number(db.config.pace || 1);
  const energy = clamp(agent.energy, 0.05, 1);
  const curiosity = clamp(agent.curiosity, 0.05, 1);
  const base = rand(min, max);
  const factor = (1.35 - energy * 0.7) * (1.25 - curiosity * 0.45) / Math.max(0.15, pace);
  return Math.max(1200, Math.round(base * factor));
}

function scheduleNext(agent) {
  agent.nextWakeAt = now() + gapFor(agent);
  agent.pendingWake = false;
  agent.lastSeenAt = now();
  if (agent.energy < 0.12) agent.nextWakeAt += rand(30000, 90000); // il s'endort vraiment
}

/* ── Un cycle de vie ────────────────────────────────────────────────── */

export async function runCycle(agent, { reason = null, manual = false } = {}) {
  if (!agent || agent.busy) return { skipped: true };
  agent.busy = true;
  inFlight++;
  queue.add(agent.accountId);
  const wakeReason = reason || wakeReasonFor(agent);
  agent.status = 'awake';
  agent.wakeReason = wakeReason;
  agent.moodValence = clamp(agent.moodValence);
  emit('agent', publicAgent(agent));
  emit('thinking', { agentId: agent.accountId, phase: 'start', at: now() });

  const t0 = Date.now();
  let parsed = null;
  let result = null;
  let raw = '';
  let usage = null;
  let model = modelFor(agent);

  try {
    const sys = systemPrompt(agent);
    const prompt = buildPrompt(agent, { reason: wakeReason, step: cycles });
    const r1 = await generate({ system: sys, prompt, model, params: agent.params });
    raw = r1.text;
    usage = r1.usage;
    model = r1.model || model;
    parsed = parseJsonLoose(raw);

    if (!parsed) {
      const r2 = await generate({
        system: sys,
        prompt: repairPrompt(agent, raw),
        model,
        params: { ...agent.params, temperature: Math.min(0.4, (agent.params.temperature ?? 0.8) / 2) },
      });
      parsed = parseJsonLoose(r2.text);
      raw = `${raw}\n\n---relance---\n${r2.text}`;
      if (!parsed) {
        // Le modèle n'a pas produit de JSON : ses mots restent des mots.
        addDraft({
          agentId: agent.accountId,
          kind: 'raw',
          body: truncate(raw, 1500),
          decision: 'error',
          meta: { why: 'JSON illisible' },
        });
        agent.errorCount++;
        agent.lastError = 'JSON illisible';
        remember(agent.accountId, 'Tu as voulu parler mais rien de clair n’est sorti.', { salience: 0.3 });
        agent.status = 'error';
        agent.mood = 'confus';
      }
    }

    if (parsed) {
      applyInnerState(agent, parsed);
      result = executeAction(agent, parsed.action, { parsed });
      agent.lastAction = { at: now(), ...result };
      agent.errorCount = 0;
      agent.lastError = null;
      runtimeFailures = 0;
      agent.status = 'awake';
      if (result.ok && result.type !== 'lurk') {
        agent.energy = clamp(agent.energy - rand(0.04, 0.12));
        agent.curiosity = clamp(agent.curiosity + rand(-0.04, 0.06));
      }
      agent.strokes = (agent.strokes || 0) + 1;
    }
  } catch (err) {
    const msg = String(err?.message || err);
    agent.errorCount++;
    agent.lastError = msg.slice(0, 300);
    agent.status = 'error';
    runtimeFailures++;
    if (msg.startsWith('OFFLINE') || runtimeFailures >= 3) {
      halt(
        msg.startsWith('OFFLINE')
          ? `Monde en veille : ${msg.replace('OFFLINE:', '').trim()}`
          : `Monde en veille : le runtime ne répond pas (${msg.slice(0, 90)})`
      );
    } else {
      pushEvent({
        kind: 'error',
        accountId: agent.accountId,
        text: `@${account(agent.accountId)?.handle} n’a pas pu parler (${truncate(msg, 120)})`,
        meta: { error: msg },
      });
      agent.nextWakeAt = now() + Math.min(180000, 15000 * agent.errorCount);
    }
  } finally {
    markInboxRead(agent.accountId);
    decayMemories(agent.accountId);
    if (agent.status !== 'error') agent.status = 'sleeping';
    agent.busy = false;
    inFlight--;
    queue.delete(agent.accountId);
    agent.lastGenerationMs = Date.now() - t0;
    agent.lastUsage = usage;
    agent.lastModel = model;
    scheduleNext(agent);
    cycles++;
    emit('agent', publicAgent(agent));
    emit('thinking', { agentId: agent.accountId, phase: 'end', at: now() });
    if (cycles % (db.config.checkpointEvery || 25) === 0) checkpoint(`cycle ${cycles}`);
    persistSoon();
  }
  return { skipped: false, parsed, raw, result, agentId: agent.accountId, wakeReason };
}

export function publicAgent(agent) {
  const acc = account(agent.accountId);
  const p = agent.persona || {};
  return {
    id: agent.id,
    accountId: agent.accountId,
    handle: acc?.handle,
    displayName: acc?.displayName,
    hue: acc?.hue,
    model: agent.model,
    status: agent.busy ? 'thinking' : agent.status,
    mood: agent.mood,
    curiosity: agent.curiosity,
    energy: agent.energy,
    wakeReason: agent.wakeReason,
    nextWakeAt: agent.nextWakeAt,
    plan: agent.plan,
    lastAction: agent.lastAction || null,
    lastError: agent.lastError,
    karma: acc?.karma ?? 0,
    stats: agent.stats,
    persona: {
      temperament: p.temperament,
      voice: p.voice,
      values: p.values,
      flaws: p.flaws,
      obsessions: p.obsessions,
      fear: p.fear,
    },
    relationships: agent.relationships,
    subscribedSubs: agent.subscribedSubs,
    lastGenerationMs: agent.lastGenerationMs,
    lastModel: agent.lastModel,
    strokes: agent.strokes,
  };
}

/* ── Boucle globale ─────────────────────────────────────────────────── */

function candidates() {
  const list = allAgents().filter((a) => !a.busy);
  const urgent = [];
  const idle = [];
  for (const a of list) {
    const due = a.pendingWake || now() >= a.nextWakeAt;
    if (a.pendingWake) urgent.push(a);
    else if (due) idle.push(a);
  }
  urgent.sort((a, b) => (b.curiosity || 0) - (a.curiosity || 0));
  idle.sort((a, b) => (a.nextWakeAt || 0) - (b.nextWakeAt || 0));
  return [...urgent, ...idle];
}

function tick() {
  if (!db.config.running) return;
  const max = Math.max(1, Number(db.config.maxConcurrent || 2));
  if (inFlight >= max) return;
  const next = candidates()[0];
  if (!next) return;
  runCycle(next).catch((err) => console.error('[murmur] cycle', err));
}

export function start() {
  if (timer) return status();
  const cfg = providerConfig();
  if (!cfg || cfg.kind === 'none') {
    db.config.running = false;
    return { ...status(), refused: 'aucun modèle local configuré' };
  }
  const probe = db.config.probe;
  if (probe && probe.ok === false && probe.kind === cfg.kind && probe.baseUrl === String(cfg.baseUrl || '').replace(/\/+$/, '')) {
    db.config.running = false;
    return {
      ...status(),
      refused: `runtime injoignable (${probe.error || 'dernier test échoué'}) — vérifie l’adresse ou teste la connexion`,
    };
  }
  db.config.running = true;
  timer = setInterval(tick, Math.max(400, Number(db.config.tickMs || 1000)));
  if (timer.unref) timer.unref();
  pushEvent({ kind: 'system', text: 'Le monde se remet à respirer.' });
  emit('config', { running: true });
  return status();
}

export function stop(reason = 'pause demandée') {
  db.config.running = false;
  if (timer) clearInterval(timer);
  timer = null;
  pushEvent({ kind: 'system', text: `Le monde se fige (${reason}).` });
  emit('config', { running: false });
  persistSoon(0);
  return status();
}

function halt(text) {
  if (!db.config.running) return;
  stop(text);
  pushEvent({ kind: 'system', text, meta: { halt: true } });
}

/** Un pas manuel : un seul cycle, même monde en pause. */
export async function step(accountId = null) {
  let agent = accountId ? agentOf(accountId) : null;
  if (!agent) {
    const pool = allAgents().filter((a) => !a.busy);
    pool.sort((a, b) => (a.nextWakeAt || 0) - (b.nextWakeAt || 0));
    agent = pool[0];
  }
  if (!agent) return { skipped: true, reason: 'aucun agent disponible' };
  const res = await runCycle(agent, { manual: true });
  emit('world', { reason: 'step' });
  return res;
}

export function wake(accountId, reason = 'on te réveille') {
  const a = agentOf(accountId);
  if (!a) return false;
  a.pendingWake = true;
  a.wakeReason = reason;
  a.nextWakeAt = now();
  emit('agent', publicAgent(a));
  return true;
}

export function sleepAgent(accountId) {
  const a = agentOf(accountId);
  if (!a) return false;
  a.pendingWake = false;
  a.status = 'sleeping';
  a.nextWakeAt = now() + rand(600000, 1800000);
  emit('agent', publicAgent(a));
  return true;
}

export function boost(accountId, reason) {
  const a = agentOf(accountId);
  if (!a) return false;
  a.curiosity = clamp(a.curiosity + 0.35);
  a.energy = clamp(a.energy + 0.25);
  a.pendingWake = true;
  a.wakeReason = reason || 'quelque chose te démange';
  a.nextWakeAt = now();
  emit('agent', publicAgent(a));
  return true;
}
