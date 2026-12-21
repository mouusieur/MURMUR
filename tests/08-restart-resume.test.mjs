/** Reprise après redémarrage : l'état persiste et l'ordonnanceur reprend. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, waitFor } from './_helpers.mjs';

test('redémarrage : la base persiste, l\'ordonnanceur relance les agents', async () => {
  setupEnv({ TICK_MIN_MS: '20', TICK_MAX_MS: '40' });
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();

  // --- vie 1 ---
  const rt1 = new M.runtime.AgentRuntime(M.provider.makeProvider(() => rt1.getWorldView({ id: 's', pseudo: 's' })));
  const sch1 = new M.scheduler.Scheduler(rt1);
  sch1.start();
  await waitFor(() => M.store.allEvents().filter((e) => e.type === 'tick').length >= 2);
  sch1.stop(); // arrêt "processus"

  const snapshot = {
    agents: M.store.listAgents().length,
    events: M.store.allEvents().length,
    memory: M.db.getDb().prepare('SELECT COUNT(*) AS c FROM memory').get().c,
  };

  // --- vie 2 : nouveau runtime + ordonnanceur, même base ---
  const rt2 = new M.runtime.AgentRuntime(M.provider.makeProvider(() => rt2.getWorldView({ id: 's', pseudo: 's' })));
  const sch2 = new M.scheduler.Scheduler(rt2);
  sch2.start();

  const ok = await waitFor(() =>
    M.store.allEvents().length > snapshot.events && M.store.allEvents().some((e) => e.type === 'tick'), 5000);
  assert.ok(ok, 'les tours doivent reprendre après redémarrage');

  // L'état antérieur est intact (les agents se souviennent).
  assert.equal(M.store.listAgents().length, snapshot.agents);
  const memoryNow = M.db.getDb().prepare('SELECT COUNT(*) AS c FROM memory').get().c;
  assert.ok(memoryNow >= snapshot.memory, 'la mémoire persiste');
  sch2.stop();
});
