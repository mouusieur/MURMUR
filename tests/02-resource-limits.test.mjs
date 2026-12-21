/** Garde-fous : limite de tokens par heure → l'agent passe son tour, sans crash. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, ScriptedProvider } from './_helpers.mjs';

test('limite de tokens horaire : au-delà, tour passé et journalisé', async () => {
  setupEnv({ TOKEN_HOUR_LIMIT: '250' }); // un tour coûte 200
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const agentId = boot.agentIds[0];

  const provider = new ScriptedProvider([{
    text: '```murmur\n{"actions":[{"tool":"do_nothing","args":{}}]}\n```',
  }]);
  const rt = new M.runtime.AgentRuntime(provider);

  const r1 = await rt.tick(agentId);
  assert.equal(r1.passed, false); // premier tour accepté

  const r2 = await rt.tick(agentId); // dépasserait 250 tokens
  assert.equal(r2.passed, true);

  const events = M.store.allEvents();
  const limited = events.filter((e) => e.type === 'rate_limited');
  assert.equal(limited.length, 1, 'un événement rate_limited attendu');
  assert.equal(limited[0].actor_id, agentId);
  // Le modèle n'a PAS été appelé pour le tour refusé.
  assert.equal(provider.calls, 1);

  const usage = rt.bucketUsage().find((u) => u.agentId === agentId);
  assert.ok(usage.tokens >= 200 && usage.tokens <= 250);
});
