/** Arrêt global : plus aucun tour après l'arrêt d'urgence. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, waitFor } from './_helpers.mjs';

test("arrêt d'urgence : le flux d'agents s'arrête immédiatement", async () => {
  setupEnv({ TICK_MIN_MS: '20', TICK_MAX_MS: '40' });
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const rt = new M.runtime.AgentRuntime(M.provider.makeProvider(() => rt.getWorldView({ id: 's', pseudo: 's' })));
  const sch = new M.scheduler.Scheduler(rt);

  sch.start();
  await waitFor(() => M.store.allEvents().filter((e) => e.type === 'tick').length >= 2);

  sch.emergencyStop();
  await new Promise((r) => setTimeout(r, 120)); // laisser un éventuel tour en vol se terminer
  const seqAtStop = Math.max(...M.store.allEvents().map((e) => e.seq));
  assert.equal(sch.stats().scheduled, 0, 'plus aucun agent planifié');

  await new Promise((r) => setTimeout(r, 400));
  const after = M.store.allEvents().filter((e) => e.seq > seqAtStop);
  assert.equal(after.filter((e) => e.type === 'tick').length, 0,
    'aucun tour ne doit avoir lieu après l\'arrêt d\'urgence');
  assert.ok(M.store.allEvents().some((e) => e.type === 'emergency_stop'));

  // Reprise possible explicitement.
  sch.resumeAll();
  const resumed = await waitFor(() => M.store.allEvents().filter((e) => e.type === 'tick').length > 2, 3000);
  assert.ok(resumed, 'la reprise après arrêt doit relancer les tours');
  sch.stop();
});
