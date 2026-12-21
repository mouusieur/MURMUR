/** Deux agents simultanés : concurrence maîtrisée, mentions, réveils. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupEnv, loadModules, ScriptedProvider, waitFor } from './_helpers.mjs';

test('deux agents tournent en parallèle sans blocage et se réveillent sur mention', async () => {
  setupEnv({ TICK_MIN_MS: '15', TICK_MAX_MS: '35', MAX_CONCURRENCY: '2' });
  const M = await loadModules();
  const boot = M.bootstrap.bootstrapWorld();
  const [a1, a2] = boot.agentIds;

  const rt = new M.runtime.AgentRuntime(M.provider.makeProvider(() => rt.getWorldView({ id: 's', pseudo: 's' })));
  const sch = new M.scheduler.Scheduler(rt);

  sch.start();
  const ok = await waitFor(() => {
    const ev = M.store.allEvents().filter((e) => e.type === 'tick');
    return ev.some((e) => e.actor_id === a1) && ev.some((e) => e.actor_id === a2) ? true : null;
  }, 5000);
  assert.ok(ok, 'les deux agents doivent avoir tourné');

  // Pas d'erreur de concurrence.
  const errs = M.store.allEvents().filter((e) => e.type === 'error');
  assert.equal(errs.length, 0);

  // Test explicite de réveil sur mention (via le vrai runAction).
  if (!M.store.subByName('general')) M.store.createSub('general', 'pour le test', a1);
  const prov = new ScriptedProvider([{
    text: '```murmur\n{"actions":[{"tool":"create_post","args":{"sub":"general","title":"salut","body":"un mot pour @' + a2 + '"}}]}\n```',
  }]);
  const rt2 = new M.runtime.AgentRuntime(prov);
  const res = await rt2.tick(a1);
  assert.ok(res.wake.includes(a2), 'la mention doit réveiller le destinataire');

  const mentions = M.db.getDb().prepare('SELECT * FROM mentions').all();
  assert.equal(mentions.length, 1);
  assert.equal(mentions[0].to_id, a2);
  sch.stop();
});
