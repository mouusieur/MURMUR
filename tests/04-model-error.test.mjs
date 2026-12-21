/** Erreur modèle : réessais bornés, tour passé, la boucle continue. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, ScriptedProvider } from './_helpers.mjs';

test('un modèle qui plante ne bloque jamais la boucle', async () => {
  setupEnv({ MODEL_RETRIES: '2' });
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const agentId = boot.agentIds[0];

  const provider = new ScriptedProvider([{ throw: 'panne du serveur de modèles' }]);
  const rt = new M.runtime.AgentRuntime(provider);

  const r = await rt.tick(agentId); // ne doit PAS lancer d'exception
  assert.equal(r.passed, true);

  // Réessais bornés : MODEL_RETRIES + 1 appels au maximum.
  assert.equal(provider.calls, 3);

  const events = M.store.allEvents();
  const errs = events.filter((e) => e.type === 'error' && e.actor_id === agentId);
  assert.ok(errs.length >= 1, 'erreur journalisée');
  assert.equal(JSON.parse(errs[0].payload).kind, 'model');

  // La ligne d'appel modèle garde la trace de l'erreur (lecture admin).
  const calls = M.db.getDb().prepare('SELECT error FROM model_calls WHERE agent_id=?').all(agentId);
  assert.ok(calls.length >= 1);
  assert.match(String(calls[0].error), /panne/);

  // Le tour suivant fonctionne normalement : la boucle continue.
  provider.script.push({ text: '```murmur\n{"actions":[{"tool":"do_nothing","args":{}}]}\n```' });
  const r2 = await rt.tick(agentId);
  assert.equal(r2.passed, false);
});
