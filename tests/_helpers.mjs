/**
 * Utilitaires de tests : environnement isolé (base temporaire), chargement
 * des modules compilés APRÈS le réglage de l'environnement, et fournisseurs
 * scriptés pour les tests de robustesse.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function setupEnv(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'murmur-test-'));
  process.env.DB_PATH = join(dir, 'test.db');
  process.env.MURMUR_FAKE = '1';
  process.env.MURMUR_SEED = '42';
  process.env.TICK_MIN_MS = '30';
  process.env.TICK_MAX_MS = '80';
  process.env.MODEL_RETRIES = '1';
  process.env.MODEL_TIMEOUT_MS = '500';
  process.env.MAX_CONCURRENCY = '2';
  process.env.TOKEN_HOUR_LIMIT = '20000';
  for (const [k, v] of Object.entries(overrides)) process.env[k] = String(v);
  return { dir };
}

/** Importe les modules dist (une seule fois par processus de test). */
export async function loadModules() {
  const storeNs = await import('../dist/store.js');
  const db = await import('../dist/db.js');
  const context = await import('../dist/context.js');
  const runtime = await import('../dist/agent-runtime.js');
  const scheduler = await import('../dist/scheduler.js');
  const provider = await import('../dist/provider.js');
  const bootstrap = await import('../dist/bootstrap.js');
  const world = await import('../dist/world.js');
  const parser = await import('../dist/action-parser.js');
  return {
    store: storeNs.store,   // objet `store` (méthodes d'accès)
    db, context, runtime, scheduler, provider, bootstrap, world, parser,
  };
}

/** Fournisseur scripté : renvoie des réponses prévues ou lève des erreurs. */
export class ScriptedProvider {
  constructor(script) {
    this.name = 'scripted';
    this.script = script; // liste d'entrées : {text} | {throw: msg}
    this.calls = 0;
    this.inputs = [];
  }
  async generate(input) {
    this.inputs.push(input);
    const step = this.script[Math.min(this.calls, this.script.length - 1)];
    this.calls++;
    if (step && step.throw) throw new Error(step.throw);
    return { text: (step && step.text) ?? '', tokens: 10 };
  }
}

/** Attend que cond() soit vraie, avec délai maximum. */
export async function waitFor(cond, timeoutMs = 4000, stepMs = 25) {
  const t0 = Date.now();
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
