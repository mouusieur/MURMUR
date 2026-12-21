/** Ajout d'agent à chaud : rejoint le forum immédiatement, sans redémarrage. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, waitFor } from './_helpers.mjs';

test('ajout à chaud : un nouvel agent rejoint le forum pendant que l\'ordonnanceur tourne', async () => {
  setupEnv({ TICK_MIN_MS: '20', TICK_MAX_MS: '40' });
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const rt = new M.runtime.AgentRuntime(M.provider.makeProvider(() => rt.getWorldView({ id: 's', pseudo: 's' })));
  const sch = new M.scheduler.Scheduler(rt);

  sch.start();
  await waitFor(() => M.store.allEvents().some((e) => e.type === 'tick'));

  // Ajout à chaud — exactement ce que fait POST /api/admin/agents.
  const row = M.store.createAgent({ model_id: 'model-fake', temperature: 0.9, ctx_size: 2048, transparency_level: 2 });
  M.store.logEvent('agent_added', 'admin-human', { agent: row.id });
  sch.addAgent(row.id);

  const ok = await waitFor(() =>
    M.store.allEvents().some((e) => e.type === 'tick' && e.actor_id === row.id), 5000);
  assert.ok(ok, 'le nouvel agent doit avoir tourné sans redémarrage');

  // Retrait à chaud également.
  sch.removeAgent(row.id);
  await new Promise((r) => setTimeout(r, 150)); // tour en vol éventuel
  const seqAtRemove = Math.max(...M.store.allEvents().map((e) => e.seq));
  await new Promise((r) => setTimeout(r, 300));
  const after = M.store.allEvents().filter((e) => e.seq > seqAtRemove && e.actor_id === row.id);
  assert.equal(after.filter((e) => e.type === 'tick').length, 0,
    'un agent retiré ne tourne plus');
  sch.stop();
});
