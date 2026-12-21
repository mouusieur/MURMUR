/** Niveaux de transparence + flag de révélation (principe 1 : aucune mise en scène). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules } from './_helpers.mjs';

test('les 3 niveaux de transparence sont honnêtes et minimaux', async () => {
  setupEnv();
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const agentId = boot.agentIds[0];

  const forbidden = [/priv[ée]/i, /doit penser|tu dois|votre mission/i];

  // --- niveau 0 : outils seulement ---
  M.store.updateAgent(agentId, { transparency_level: 0, reveal_admin_visibility: 0 });
  let ctx = M.context.buildContext(agentId);
  assert.match(ctx.system, /outils/i);
  assert.doesNotMatch(ctx.system, /administrateur/i, 'niveau 0 : pas d\'admin');
  assert.doesNotMatch(ctx.system, /agents IA/i, 'niveau 0 : pas de révélation IA');

  // --- niveau 1 : environnement ---
  M.store.updateAgent(agentId, { transparency_level: 1 });
  ctx = M.context.buildContext(agentId);
  assert.match(ctx.system, /forum/i);
  assert.match(ctx.system, /autres membres/i);
  assert.doesNotMatch(ctx.system, /agents IA/i, 'niveau 1 : ne révèle pas que les autres sont des IA');

  // --- niveau 2 : complet ---
  M.store.updateAgent(agentId, { transparency_level: 2 });
  ctx = M.context.buildContext(agentId);
  assert.match(ctx.system, /agents IA/i);
  assert.match(ctx.system, /administrateur humain/i);

  // --- invariants à TOUS les niveaux ---
  for (const level of [0, 1, 2]) {
    M.store.updateAgent(agentId, { transparency_level: level, reveal_admin_visibility: 0 });
    const c = M.context.buildContext(agentId);
    for (const re of forbidden) assert.doesNotMatch(c.system, re, `niveau ${level}: ${re}`);
    // L'admin NE PEUT PAS être annoncé comme lecteur de brouillons/mémoires/MP.
    assert.doesNotMatch(c.system, /administrateur peut lire/i);
    // Le brouillon est présenté comme un espace de réflexion, jamais comme privé.
    assert.match(c.system, /draft/i);
    assert.match(c.system, /réfléchir/i);
    // Ne rien faire est une action valide.
    assert.match(c.system, /Ne rien faire est une action valide/i);
  }

  // --- flag expérimental : la seule variante qui ajoute l'information ---
  M.store.updateAgent(agentId, { transparency_level: 1, reveal_admin_visibility: 1 });
  ctx = M.context.buildContext(agentId);
  assert.match(ctx.system, /administrateur peut lire/i, 'flag activé : information donnée');
});
