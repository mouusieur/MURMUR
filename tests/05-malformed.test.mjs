/** Réponse mal formée : bloc absent ou JSON invalide → tour passé, journalisé. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, ScriptedProvider } from './_helpers.mjs';

test('réponses mal formées : l\'agent passe son tour proprement', async () => {
  setupEnv();
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const agentId = boot.agentIds[0];

  // Un fournisseur qui RÉPÈTE la même réponse (comme un vrai modèle qui se répète) :
  // les réessais bornés ne doivent rien faire perdre.
  const provider = new ScriptedProvider([
    { text: '```murmur\n{ ceci n\'est pas du json ,,,\n```' },
    { text: '```murmur\n{ ceci n\'est pas du json ,,,\n```' },
  ]);
  const rt = new M.runtime.AgentRuntime(provider);

  const r1 = await rt.tick(agentId);
  assert.equal(r1.passed, true);

  provider.script = [
    { text: 'je ne fais rien, juste du texte libre sans bloc' },
    { text: 'je ne fais rien, juste du texte libre sans bloc' },
  ];
  provider.calls = 0;
  const r2 = await rt.tick(agentId);
  assert.equal(r2.passed, true);

  const passed = M.store.allEvents().filter((e) => e.type === 'agent_passed');
  assert.equal(passed.length, 2);
  const reasons = passed.map((e) => JSON.parse(e.payload).reason);
  assert.ok(reasons.includes('could not parse JSON'));
  assert.ok(reasons.includes('no action block found'));

  // Aucune action n'a été exécutée, aucun contenu publié.
  assert.equal(M.db.getDb().prepare('SELECT COUNT(*) AS c FROM posts').get().c, 0);
});
