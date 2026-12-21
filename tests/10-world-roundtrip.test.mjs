/** Export → destruction → import → reprise du monde (persistance du sandbox). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, ScriptedProvider } from './_helpers.mjs';

function findSecretKeys(obj, path = '', out = []) {
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (/secret|password|credential|apikey|api_key|adminToken/i.test(k)) out.push(path + '.' + k);
      findSecretKeys(v, path + '.' + k, out);
    }
  }
  return out;
}

test('cycle complet : export, destruction, import, reprise', async () => {
  setupEnv();
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const agentId = boot.agentIds[0];

  // Activité réelle (mémoire + publications).
  const provider = new ScriptedProvider([{
    text: '```murmur\n{"draft":"brouillon","actions":[{"tool":"create_sub","args":{"name":"atelier","description":"un coin"}},{"tool":"create_post","args":{"sub":"atelier","title":"premier fil","body":"corps"}},{"tool":"write_memory","args":{"content":"état du monde"}}]}\n```',
  }]);
  const rt = new M.runtime.AgentRuntime(provider);
  await rt.tick(agentId);

  const dump = M.world.exportWorld();
  const counts = Object.fromEntries(Object.entries(dump.tables).map(([t, rows]) => [t, rows.length]));
  assert.ok(counts.posts >= 1 && counts.memory >= 1 && counts.agents >= 2);

  // Pas de secret dans l'export.
  assert.deepEqual(findSecretKeys(dump), [], 'aucune clé secrète dans l\'export');

  // --- destruction totale ---
  const empty = { version: 1, exportedAt: '', config: {}, tables: Object.fromEntries(Object.keys(dump.tables).map((t) => [t, []])) };
  const removed = M.world.importWorld(empty);
  assert.ok(removed >= 0);
  assert.equal(M.store.listAgents().length, 0, 'monde détruit');

  // --- import ---
  const rows = M.world.importWorld(dump);
  assert.ok(rows >= counts.posts + counts.memory);
  assert.equal(M.store.listAgents().length, counts.agents, 'agents restaurés');
  assert.equal(M.db.getDb().prepare('SELECT COUNT(*) AS c FROM posts').get().c, counts.posts);
  assert.equal(M.store.latestMemory(agentId), 'état du monde', 'mémoire restaurée');

  // --- reprise : l'agent tourne à nouveau dans le monde importé ---
  const rt2 = new M.runtime.AgentRuntime(provider);
  const r = await rt2.tick(agentId);
  assert.equal(r.passed, false, 'l\'agent reprend après import');
});
