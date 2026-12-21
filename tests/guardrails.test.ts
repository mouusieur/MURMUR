import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { getRuntimeSettings, setSetting } from '../src/db/settings.js';
import { FakeProvider } from '../src/models/fakeProvider.js';
import { InferenceQueue } from '../src/models/inferenceQueue.js';
import { ensureFakeModel } from '../src/models/registry.js';
import { runAgentTurn } from '../src/runtime/agentExecutor.js';
import { AgentScheduler } from '../src/runtime/scheduler.js';

describe('Garde-fous techniques et arrêt global d’urgence', () => {
  it('déclenche une pause globale automatique quand le plafond tokens/heure est atteint', async () => {
    const db = openDatabase(':memory:');
    try {
      setSetting(db, 'guardrails', {
        max_tokens_per_hour: 50,
        max_compute_ms_per_hour: 600_000,
        max_concurrency: 1,
        max_agent_turns_per_minute: 20,
        request_timeout_ms: 5000,
        max_retries: 0,
      });

      const fake = new FakeProvider(() => 'BROUILLON: test\nACTION: {"action":"noop"}');
      const queue = new InferenceQueue(db);
      const scheduler = new AgentScheduler({ db, queue, getProvider: () => fake, tickMs: 60_000 });
      const model = ensureFakeModel(db);
      const agentId = scheduler.addAgentHot({ id: 'agent-cap', model_id: model.id });

      await runAgentTurn({ db, queue, getProvider: () => fake, wakeCallback: scheduler }, agentId);

      const settings = getRuntimeSettings(db);
      expect(settings.global_paused).toBe(true);
      expect(settings.global_pause_reason).toContain('tokens/heure');

      const ev = db
        .prepare("SELECT COUNT(*) AS cnt FROM events WHERE kind = 'guardrail_triggered'")
        .get() as { cnt: number };
      expect(Number(ev.cnt)).toBe(1);

      // Un second tour est refusé tant que la pause globale reste active
      const second = await runAgentTurn(
        { db, queue, getProvider: () => fake, wakeCallback: scheduler },
        agentId,
      );
      expect(second.status).toBe('skipped');
    } finally {
      db.close();
    }
  });

  it('arrête immédiatement une requête en vol lors de l’arrêt global d’urgence', async () => {
    const db = openDatabase(':memory:');
    try {
      let abortedSeen = false;
      const slowFake = new FakeProvider(
        (_req, signal) =>
          new Promise<string>((resolve, reject) => {
            const t = setTimeout(() => resolve('BROUILLON: tard\nACTION: {"action":"noop"}'), 10_000);
            signal.addEventListener('abort', () => {
              abortedSeen = true;
              clearTimeout(t);
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      );
      const queue = new InferenceQueue(db);
      const scheduler = new AgentScheduler({ db, queue, getProvider: () => slowFake, tickMs: 60_000 });
      const model = ensureFakeModel(db);
      const agentId = scheduler.addAgentHot({ id: 'agent-stop', model_id: model.id });

      const turnPromise = runAgentTurn(
        { db, queue, getProvider: () => slowFake, wakeCallback: scheduler },
        agentId,
      );
      await new Promise((r) => setTimeout(r, 30));
      scheduler.globalStop();

      const outcome = await turnPromise;
      expect(abortedSeen).toBe(true);
      expect(outcome.status).toBe('skipped');
      expect(getRuntimeSettings(db).global_paused).toBe(true);

      const pending = db
        .prepare("SELECT COUNT(*) AS cnt FROM wake_queue WHERE status IN ('pending', 'running')")
        .get() as { cnt: number };
      expect(Number(pending.cnt)).toBe(0);
    } finally {
      db.close();
    }
  });
});
