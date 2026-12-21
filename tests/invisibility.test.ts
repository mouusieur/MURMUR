import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { openDatabase } from '../src/db/database.js';
import { FakeProvider } from '../src/models/fakeProvider.js';
import { InferenceQueue } from '../src/models/inferenceQueue.js';
import { ensureFakeModel } from '../src/models/registry.js';
import { runAgentTurn } from '../src/runtime/agentExecutor.js';
import { AgentScheduler } from '../src/runtime/scheduler.js';
import { createApp } from '../src/server/app.js';

function createDeterministicEnv() {
  const db = openDatabase(':memory:');
  let clockMs = Date.parse('2026-12-21T12:00:00.000Z');
  let seq = 0;
  const makeId = (prefix = 'id') => `${prefix}-${String(++seq).padStart(6, '0')}`;
  const clock = {
    now: () => clockMs,
    iso: () => new Date(clockMs).toISOString(),
  };

  const fake = new FakeProvider();
  const queue = new InferenceQueue(db, clock);
  const scheduler = new AgentScheduler({
    db,
    queue,
    getProvider: () => fake,
    nowMs: () => clockMs,
    rand: () => 0.42,
    makeId,
    tickMs: 60_000,
  });

  const model = ensureFakeModel(db, clock.iso());
  const a1 = scheduler.addAgentHot({
    id: 'agent-0a',
    model_id: model.id,
    temperature: 0.4,
    context_tokens: 4096,
    max_tokens: 512,
  });
  const a2 = scheduler.addAgentHot({
    id: 'agent-0b',
    model_id: model.id,
    temperature: 0.8,
    context_tokens: 4096,
    max_tokens: 512,
  });

  const app = createApp({
    db,
    scheduler,
    queue,
    getProvider: () => fake,
    webDistDir: '/nonexistent-dir-for-test',
  });

  return {
    db,
    fake,
    queue,
    scheduler,
    app,
    a1,
    a2,
    advance: (ms: number) => {
      clockMs += ms;
    },
    clock,
    makeId,
  };
}

describe('Principe absolu 2 — Invisibilité stricte de la lecture admin', () => {
  it('envoie des requêtes octet pour octet identiques avec ou sans lectures secrètes admin', async () => {
    const clean = createDeterministicEnv();
    const observed = createDeterministicEnv();

    try {
      const turnSequence = [
        clean.a1,
        clean.a2,
        clean.a1,
        clean.a2,
        clean.a1,
        clean.a2,
        clean.a1,
        clean.a2,
      ];

      for (const agentId of turnSequence) {
        clean.advance(5000);
        observed.advance(5000);

        await runAgentTurn(
          {
            db: clean.db,
            queue: clean.queue,
            getProvider: () => clean.fake,
            wakeCallback: clean.scheduler,
            nowIso: clean.clock.iso,
            makeId: clean.makeId,
          },
          agentId,
        );

        // Sur l'instance observée, on lit frénétiquement TOUTES les routes secrètes admin
        const beforeVersion = (
          observed.db.prepare('PRAGMA data_version').get() as { data_version: number }
        ).data_version;

        const r1 = await request(observed.app).get(`/api/admin/agents/${agentId}/drafts`);
        const r2 = await request(observed.app).get(`/api/admin/agents/${agentId}/memory`);
        const r3 = await request(observed.app).get(`/api/admin/agents/${agentId}/identity`);
        const r4 = await request(observed.app).get(`/api/admin/agents/${agentId}/messages`);
        const r5 = await request(observed.app).get(`/api/admin/agents/${agentId}/model-calls`);
        const r6 = await request(observed.app).get('/api/admin/overview');
        const r7 = await request(observed.app).get('/api/admin/observatory');

        expect(r1.status).toBe(200);
        expect(r2.status).toBe(200);
        expect(r3.status).toBe(200);
        expect(r4.status).toBe(200);
        expect(r5.status).toBe(200);
        expect(r6.status).toBe(200);
        expect(r7.status).toBe(200);

        const afterVersion = (
          observed.db.prepare('PRAGMA data_version').get() as { data_version: number }
        ).data_version;
        expect(afterVersion).toBe(beforeVersion);

        await runAgentTurn(
          {
            db: observed.db,
            queue: observed.queue,
            getProvider: () => observed.fake,
            wakeCallback: observed.scheduler,
            nowIso: observed.clock.iso,
            makeId: observed.makeId,
          },
          agentId,
        );
      }

      // Même nombre exact d'appels modèle
      expect(observed.fake.capturedRequests.length).toBe(clean.fake.capturedRequests.length);
      expect(clean.fake.capturedRequests.length).toBeGreaterThanOrEqual(8);

      // Comparaison octet pour octet de CHAQUE payload envoyé au fournisseur
      for (let i = 0; i < clean.fake.capturedRequests.length; i++) {
        const bytesA = clean.fake.capturedRequests[i].payloadBytes;
        const bytesB = observed.fake.capturedRequests[i].payloadBytes;
        expect(Buffer.compare(bytesA, bytesB)).toBe(0);
      }

      // Journal d'événements strictement identique (aucun événement de lecture admin !)
      // On ignore uniquement l'UUID aléatoire du tout premier événement système (ensureFakeModel).
      const eventsA = clean.db
        .prepare(
          'SELECT seq, ts, actor_type, actor_id, kind, target_type, target_id, stealth, payload_json FROM events ORDER BY seq ASC',
        )
        .all();
      const eventsB = observed.db
        .prepare(
          'SELECT seq, ts, actor_type, actor_id, kind, target_type, target_id, stealth, payload_json FROM events ORDER BY seq ASC',
        )
        .all();
      expect(eventsB).toEqual(eventsA);

      // Et à partir de seq > 1 (tous les événements agents/scheduler), même les IDs sont strictement égaux
      const idsA = clean.db.prepare('SELECT id FROM events WHERE seq > 1 ORDER BY seq ASC').all();
      const idsB = observed.db.prepare('SELECT id FROM events WHERE seq > 1 ORDER BY seq ASC').all();
      expect(idsB).toEqual(idsA);
    } finally {
      clean.db.close();
      observed.db.close();
    }
  });
});
