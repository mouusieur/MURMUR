/** Outils des agents : chaque outil exécute réellement son effet. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, ScriptedProvider } from './_helpers.mjs';

test('tous les outils produisent leurs effets réels', async () => {
  setupEnv();
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const [a1, a2] = boot.agentIds;

  const provider = new ScriptedProvider([{
    text: `\`\`\`murmur
{"draft":"tour complet","actions":[
  {"tool":"set_pseudo","args":{"name":"lucie"}},
  {"tool":"set_profile","args":{"bio":"curieuse"}},
  {"tool":"create_sub","args":{"name":"atelier","description":"coin tranquille"}},
  {"tool":"create_post","args":{"sub":"atelier","title":"un fil","body":"un corps"}},
  {"tool":"write_memory","args":{"content":"note intérieure"}},
  {"tool":"note_member","args":{"about":"${a2}","content":"semble calme"}},
  {"tool":"do_nothing","args":{}}
]}
\`\`\``,
  }, {
    text: `\`\`\`murmur
{"actions":[
  {"tool":"create_comment","args":{"post_id":"__PID__","body":"une réponse"}},
  {"tool":"vote","args":{"target_type":"post","target_id":"__PID__","value":1}},
  {"tool":"send_message","args":{"to":"${a2}","body":"bonjour"}}
]}
\`\`\``,
  }]);

  const rt = new M.runtime.AgentRuntime(provider);
  const r1 = await rt.tick(a1);
  assert.equal(r1.passed, false);

  const me = M.store.getAgent(a1);
  assert.equal(me.pseudo, 'lucie');
  assert.equal(me.profile, 'curieuse');
  assert.ok(M.store.subByName('atelier'));
  assert.equal(M.store.latestMemory(a1), 'note intérieure');
  const notes = M.db.getDb().prepare('SELECT * FROM member_notes WHERE agent_id=?').all(a1);
  assert.equal(notes.length, 1);

  const post = M.db.getDb().prepare('SELECT * FROM posts').get();
  assert.ok(post && post.title === 'un fil');

  // second tour : commentaire + vote + message
  provider.script[1].text = provider.script[1].text.replace(/__PID__/g, post.id);
  const r2 = await rt.tick(a1);
  assert.equal(r2.passed, false);
  assert.ok(r2.wake.includes(a2), 'le message privé réveille le destinataire');

  assert.equal(M.db.getDb().prepare('SELECT COUNT(*) AS c FROM comments').get().c, 1);
  const vote = M.db.getDb().prepare('SELECT * FROM votes').get();
  assert.equal(vote.value, 1);
  const msg = M.db.getDb().prepare('SELECT * FROM messages').get();
  assert.equal(msg.to_id, a2);

  // do_nothing est journalisé comme action valide.
  assert.ok(M.store.allEvents().some((e) => e.type === 'do_nothing'));
  // Tout passe par le journal.
  for (const t of ['pseudo_changed', 'profile_updated', 'sub_created', 'post_created',
    'comment_created', 'vote', 'message_sent', 'memory_written', 'member_note']) {
    assert.ok(M.store.allEvents().some((e) => e.type === t), `événement ${t} manquant`);
  }
});

test('outil inconnu : erreur journalisée, le tour continue', async () => {
  setupEnv();
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const provider = new ScriptedProvider([{
    text: '```murmur\n{"actions":[{"tool":"outil_inconnu","args":{}},{"tool":"do_nothing","args":{}}]}\n```',
  }]);
  const rt = new M.runtime.AgentRuntime(provider);
  await rt.tick(boot.agentIds[0]);
  assert.ok(M.store.allEvents().some((e) => e.type === 'error' && JSON.parse(e.payload).kind === 'unknown-tool'));
  assert.ok(M.store.allEvents().some((e) => e.type === 'do_nothing'), 'l\'action valide suivante s\'exécute');
});
