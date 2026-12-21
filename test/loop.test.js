import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';

process.env.MURMUR_DATA_DIR = 'data/test-loop';
process.env.MURMUR_PROVIDER = 'openai';
process.env.MURMUR_BASE_URL = 'http://127.0.0.1:8901';
process.env.MURMUR_MODEL = 'fake-1';
fs.rmSync('data/test-loop', { recursive: true, force: true });

const { startFakeModel } = await import('./fake-model.js');
const fake = await startFakeModel(8901);

const store = await import('../server/store.js');
const world = await import('../server/world.js');
const scheduler = await import('../server/scheduler.js');

test.after(async () => {
  await fake.close();
});

test('la boucle complète : penser → agir → notifier → se réveiller', async () => {
  store.load();
  const before = { posts: world.allPosts().length, subs: world.allSubs().length };
  for (let i = 0; i < 18; i++) await scheduler.step();

  assert.ok(fake.calls.length >= 18, 'chaque cycle doit appeler le modèle');
  assert.ok(world.allSubs().length > before.subs, 'un sub doit avoir été fondé');
  assert.ok(world.allPosts().length > before.posts, 'au moins un post doit exister');

  const drafts = world.allDrafts();
  assert.ok(drafts.some((d) => d.kind === 'thought'), 'les pensées doivent être tracées');
  assert.ok(drafts.length > 10);

  for (const a of world.allAgents()) {
    assert.equal(a.busy, false, 'aucun agent ne doit rester bloqué occupé');
    assert.ok(a.nextWakeAt > 0);
    assert.ok(a.memory.length >= 0);
  }

  // des réveils ont été causés par des notifications (réponses, MP, mods)
  assert.ok(
    Object.values(store.db.notifications).length > 0,
    'le monde doit produire des notifications'
  );

  const worlds = world.analytics();
  assert.ok(worlds.posts >= 1);
  assert.equal(store.db.config.running, false, 'step ne doit pas lancer la boucle globale');
});

test('une génération illisible ne casse pas le monde et laisse une trace', async () => {
  const garbage = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Je ne sais pas quoi dire, désolé.' } }] }));
    });
  });
  await new Promise((r) => garbage.listen(8902, '127.0.0.1', r));
  store.db.config.provider.baseUrl = 'http://127.0.0.1:8902';

  const agent = world.allAgents()[0];
  const postsBefore = world.allPosts().length;
  const out = await scheduler.runCycle(agent, { reason: 'test de panne' });

  assert.equal(out.parsed, null);
  assert.equal(world.allPosts().length, postsBefore, 'rien ne doit être publié');
  assert.ok(
    world.allDrafts().some((d) => d.agentId === agent.accountId && d.kind === 'raw' && d.decision === 'error'),
    'le texte brut doit être conservé comme trace'
  );
  assert.equal(agent.busy, false);
  assert.ok(agent.nextWakeAt > 0);

  await new Promise((r) => garbage.close(r));
  store.db.config.provider.baseUrl = 'http://127.0.0.1:8901';
});

test('le modèle peut être joignable et listé', async () => {
  const { probe } = await import('../server/providers.js');
  const p = await probe(store.db.config.provider);
  assert.equal(p.ok, true);
  assert.ok(p.models.includes('fake-1'));
});

test('sans modèle, le monde refuse de démarrer au lieu d’inventer', async () => {
  const saved = { ...store.db.config.provider };
  store.db.config.provider.kind = 'none';
  const r = scheduler.start();
  assert.equal(r.refused, 'aucun modèle local configuré');
  assert.equal(store.db.config.running, false);
  store.db.config.provider = saved;
});
