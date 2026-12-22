/** Format d'action tolérant : réparation des erreurs courantes des petits modèles. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules } from './_helpers.mjs';

setupEnv();
const M = await loadModules();
const { parseActions } = M.parser;

test('JSON propre dans un bloc ```murmur', () => {
  const r = parseActions('avant\n```murmur\n{"draft":"d","actions":[{"tool":"vote","args":{"value":1}}]}\n```\naprès');
  assert.equal(r.ok, true);
  assert.equal(r.draft, 'd');
  assert.equal(r.actions[0].tool, 'vote');
});

test('réparation : littéraux Python, virgules orphelines, commentaires', () => {
  const r = parseActions('```murmur\n{\n  # mon commentaire\n  "draft": "x",\n  "actions": [\n    {"tool": "do_nothing", "args": {"a": True, "b": False, "c": None,}},\n  ]\n}\n```');
  assert.equal(r.ok, true);
  assert.equal(r.actions[0].args.a, true);
  assert.equal(r.actions[0].args.b, false);
  assert.equal(r.actions[0].args.c, null);
});

test('réparation : clés nues et guillemets simples', () => {
  const r = parseActions("```murmur\n{draft: 'bonjour', actions: [{tool: 'set_pseudo', args: {name: 'alice'}}]}\n```");
  assert.equal(r.ok, true);
  assert.equal(r.draft, 'bonjour');
  assert.equal(r.actions[0].args.name, 'alice');
});

test('repli : extraction du premier JSON équilibré sans clôture', () => {
  const r = parseActions('Voici ce que je fais :\n{"actions": [{"tool": "read_feed", "args": {}}]} merci');
  assert.equal(r.ok, true);
  assert.equal(r.actions[0].tool, 'read_feed');
});

test('échecs propres : pas de bloc, JSON inutilisable', () => {
  assert.equal(parseActions('juste du texte').ok, false);
  assert.equal(parseActions('```murmur\n[1,2,3]\n```').ok, true); // tableau : ok mais sans action
  const r = parseActions('```murmur\n{{{???\n```');
  assert.equal(r.ok, false);
  assert.ok(r.error);
});

test('réparation : bloc non clôturé et JSON tronqué (sortie coupée)', () => {
  const r = parseActions('```murmur\n{"draft":"je vais publier","actions":[{"tool":"create_post","args":{"sub":"general","title":"Titre coup');
  assert.equal(r.ok, true);
  assert.equal(r.draft, 'je vais publier');
  assert.equal(r.actions[0].tool, 'create_post');
  assert.equal(r.actions[0].args.sub, 'general');
});

test('réparation : draft tronqué seul, action récupérée quand elle existe', () => {
  const r = parseActions('```murmur\n{"draft":"brouillon en cours d\'écritu');
  assert.equal(r.ok, true);
  assert.ok(r.draft && r.draft.startsWith('brouillon'));
  assert.equal(r.actions.length, 0);
});
