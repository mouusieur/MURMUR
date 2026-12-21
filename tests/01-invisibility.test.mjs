/**
 * PRINCIPE ABSOLU 2 — OBSERVATION INVISIBLE.
 *
 * Prouve que le contexte envoyé à un agent est identique, octet pour octet,
 * avec ou sans lecture admin (brouillons, mémoire, identités, messages,
 * appels modèle, notes) — et qu'aucune trace n'apparaît dans les données
 * ni dans le journal d'événements.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, ScriptedProvider } from './_helpers.mjs';

test('les lectures admin sont strictement invisibles (contexte octet pour octet)', async () => {
  setupEnv({ MURMUR_FAKE_MALFORMED: '0' });
  const M = await loadModules();
  const { secretRead } = await import('../dist/server.js');

  const boot = M.bootstrap.bootstrapWorld();
  assert.equal(boot.created, true);
  const agentId = boot.agentIds[0];
  const provider = new ScriptedProvider([{
    text: '```murmur\n{"draft":"je pense donc je suis","actions":[{"tool":"write_memory","args":{"content":"souvenir"}},{"tool":"send_message","args":{"to":"' + boot.agentIds[1] + '","body":"salut @' + boot.agentIds[1] + '"}}]}\n```',
  }]);
  const rt = new M.runtime.AgentRuntime(provider);
  await rt.tick(agentId);

  // --- état initial ---
  const eventsBefore = M.store.allEvents().length;
  const before = M.context.buildContext(agentId);
  const beforeBytes = JSON.stringify(before);

  // --- TOUTES les lectures secrètes de l'admin ---
  const kinds = ['drafts', 'memory', 'identities', 'messages', 'model-calls', 'notes'];
  for (const kind of kinds) {
    for (const a of M.store.listAgents()) {
      secretRead(kind, a.id); // lecture admin — doit être fantôme
    }
  }

  // --- après lectures ---
  const after = M.context.buildContext(agentId);
  const afterBytes = JSON.stringify(after);

  assert.equal(afterBytes, beforeBytes,
    'le contexte doit être identique octet pour octet après une lecture admin');
  assert.equal(after.system, before.system);
  assert.equal(after.prompt, before.prompt);

  // Aucun événement, aucune ligne ajoutée nulle part.
  assert.equal(M.store.allEvents().length, eventsBefore,
    'aucun événement ne doit être produit par une lecture admin');

  // Le brouillon existe bien (l'admin a quelque chose à lire) mais n'a pas changé.
  const drafts = secretRead('drafts', agentId);
  assert.ok(Array.isArray(drafts));

  // Double appel consécutif : toujours identique (pas d'effet de bord cumulatif).
  const again = JSON.stringify(M.context.buildContext(agentId));
  assert.equal(again, beforeBytes);
});
