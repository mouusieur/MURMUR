import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { FakeProvider } from '../src/models/fakeProvider.js';
import { InferenceQueue } from '../src/models/inferenceQueue.js';
import { ensureFakeModel } from '../src/models/registry.js';
import { runAgentTurn } from '../src/runtime/agentExecutor.js';
import { AgentScheduler } from '../src/runtime/scheduler.js';

describe('Ordonnanceur, résilience, ajout à chaud et reprise après redémarrage', () => {
  it('gère une erreur modèle puis une réponse mal formée sans bloquer la boucle', async () => {
    const db = openDatabase(':memory:');
    try {
      let mode: 'throw' | 'malformed' | 'ok' = 'throw';
      const fake = new FakeProvider(() => {
        if (mode === 'throw') throw new Error('Crash serveur local simulé');
        if (mode === 'malformed') return '<<< sortie totalement cassée >>>';
        return 'BROUILLON: reprise\nACTION: {"action":"noop"}';
      });
      const queue = new InferenceQueue(db);
      const scheduler = new AgentScheduler({ db, queue, getProvider: () => fake, tickMs: 60_000 });
      const model = ensureFakeModel(db);
      const id = scheduler.addAgentHot({ id: 'agent-err', model_id: model.id });

      const r1 = await runAgentTurn({ db, queue, getProvider: () => fake, wakeCallback: scheduler }, id);
      expect(r1.status).toBe('error');

      mode = 'malformed';
      const r2 = await runAgentTurn({ db, queue, getProvider: () => fake, wakeCallback: scheduler }, id);
      expect(r2.status).toBe('error');

      mode = 'ok';
      const r3 = await runAgentTurn({ db, queue, getProvider: () => fake, wakeCallback: scheduler }, id);
      expect(r3.status).toBe('noop');

      const skippedEvents = db
        .prepare("SELECT COUNT(*) AS cnt FROM events WHERE kind = 'agent_turn_skipped'")
        .get() as { cnt: number };
      expect(Number(skippedEvents.cnt)).toBe(2);
    } finally {
      db.close();
    }
  });

  it('supporte deux agents simultanés, l’ajout à chaud et l’immutabilité du journal append-only', async () => {
    const db = openDatabase(':memory:');
    try {
      const fake = new FakeProvider();
      const queue = new InferenceQueue(db);
      const scheduler = new AgentScheduler({
        db,
        queue,
        getProvider: () => fake,
        tickMs: 60_000,
      });
      const model = ensureFakeModel(db);

      const a1 = scheduler.addAgentHot({ id: 'agent-s1', model_id: model.id, temperature: 0.3, initial_delay_ms: 0 });
      const a2 = scheduler.addAgentHot({ id: 'agent-s2', model_id: model.id, temperature: 0.9, initial_delay_ms: 0 });

      const outcomes = await scheduler.tick();
      expect(outcomes.length).toBe(2);

      // Ajout à chaud d'un 3e agent sans redémarrer
      const a3 = scheduler.addAgentHot({ id: 'agent-s3', model_id: model.id, temperature: 0.5, initial_delay_ms: 0 });
      const nextOutcomes = await scheduler.tick();
      expect(nextOutcomes.some((o) => o.agentId === a3)).toBe(true);
      expect([a1, a2, a3].length).toBe(3);

      // Déclencheur append-only : UPDATE et DELETE interdits sur events
      expect(() => db.prepare("UPDATE events SET kind = 'hacked' WHERE seq = 1").run()).toThrow(
        /append-only/,
      );
      expect(() => db.prepare('DELETE FROM events WHERE seq = 1').run()).toThrow(/append-only/);
    } finally {
      db.close();
    }
  });

  it('reprend proprement la file après redémarrage sur base SQLite persistée', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'murmur-restart-'));
    const dbPath = path.join(tmpDir, 'test.db');

    try {
      const db1 = openDatabase(dbPath);
      const fake1 = new FakeProvider();
      const queue1 = new InferenceQueue(db1);
      const sched1 = new AgentScheduler({ db: db1, queue: queue1, getProvider: () => fake1, tickMs: 60_000 });
      const model = ensureFakeModel(db1);
      const agentId = sched1.addAgentHot({ id: 'agent-r1', model_id: model.id, initial_delay_ms: 0 });
      // Simule un crash en laissant une tâche bloquée en 'running'
      db1.prepare("UPDATE wake_queue SET status = 'running' WHERE agent_id = ?").run(agentId);
      db1.close();

      // Redémarrage propre sur le même fichier SQLite
      const db2 = openDatabase(dbPath);
      const fake2 = new FakeProvider(() => 'BROUILLON: après reprise\nACTION: {"action":"noop"}');
      const queue2 = new InferenceQueue(db2);
      const sched2 = new AgentScheduler({ db: db2, queue: queue2, getProvider: () => fake2, tickMs: 60_000 });
      sched2.recover();

      const pendingCount = db2
        .prepare("SELECT COUNT(*) AS cnt FROM wake_queue WHERE agent_id = ? AND status = 'pending'")
        .get(agentId) as { cnt: number };
      expect(Number(pendingCount.cnt)).toBeGreaterThanOrEqual(1);

      const outcomes = await sched2.tick();
      expect(outcomes.length).toBe(1);
      expect(outcomes[0].agentId).toBe(agentId);
      db2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
