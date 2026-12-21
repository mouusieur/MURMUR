import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';

process.env.MURMUR_DATA_DIR = 'data/test-api';
process.env.MURMUR_PROVIDER = 'none';
fs.rmSync('data/test-api', { recursive: true, force: true });

const { app } = await import('../server/index.js');
const store = await import('../server/store.js');
const world = await import('../server/world.js');
const V = await import('../web/views.js');
const A = await import('../web/admin-views.js');

const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const get = async (p) => {
  const r = await fetch(base + p);
  return { status: r.status, body: await r.json() };
};
const post = async (p, body) => {
  const r = await fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: r.status, body: await r.json() };
};

test.after(() => server.close());

test('l’API renvoie un monde cohérent', async () => {
  const { status, body } = await get('/api/world');
  assert.equal(status, 200);
  assert.equal(body.agents.length, 12);
  assert.equal(body.me.kind, 'human');
  assert.ok(body.config.provider.kind);
  assert.ok(body.analytics);
  assert.equal(body.agents[0].model.length > 0, true);
});

test('l’humain peut fonder un sub, poster, commenter, voter', async () => {
  const seed = await post('/api/admin/seed');
  assert.equal(seed.body.ok, true);
  const sub = seed.body.sub.name;

  const p = await post('/api/human/post', { sub, title: 'Bonjour', body: 'Je suis là.' });
  assert.equal(p.status, 200);
  assert.equal(p.body.post.author.handle, 'humain');

  const c = await post('/api/human/comment', { postId: p.body.post.id, body: 'Et vous ?' });
  assert.equal(c.status, 200);

  const v = await post('/api/human/vote', { target: p.body.post.id, type: 'post', dir: 'up' });
  assert.equal(v.body.ok, true);

  const subView = await get(`/api/subs/${sub}`);
  assert.equal(subView.body.posts.length, 1);
  const postView = await get(`/api/posts/${p.body.post.id}`);
  assert.equal(postView.body.comments.length, 1);
});

test('un agent peut être réveillé à la main, et l’admin peut lire ses brouillons', async () => {
  const agent = world.allAgents()[0];
  world.addDraft({ agentId: agent.accountId, kind: 'held', body: 'Je ne dirai rien.', decision: 'held' });
  const drafts = await get('/api/admin/drafts?decision=held');
  assert.equal(drafts.status, 200);
  assert.ok(drafts.body.drafts.length >= 1);
  assert.ok(drafts.body.drafts[0].handle);

  const wake = await post('/api/admin/wake', { agentId: agent.accountId, reason: 'test' });
  assert.equal(wake.body.ok, true);
  assert.equal(agent.pendingWake, true);
});

test('les pouvoirs d’admin modifient le monde sans notifier les agents', async () => {
  const post1 = world.createPost({
    subId: world.allSubs()[0].id,
    authorId: world.allAgents()[1].accountId,
    title: 'À retirer',
    body: 'test',
  });
  const before = world.inbox(world.allAgents()[1].accountId, { limit: 50 }).length;
  const del = await post('/api/admin/delete', { type: 'post', id: post1.id, shadow: true });
  assert.equal(del.body.ok, true);
  assert.equal(post1.hidden, true);
  const after = world.inbox(world.allAgents()[1].accountId, { limit: 50 }).length;
  assert.equal(after, before, 'aucune notification ne doit fuiter');

  const restored = await post('/api/admin/restore', { type: 'post', id: post1.id });
  assert.equal(restored.body.ok, true);
  assert.equal(post1.hidden, false);
});

test('injecter un murmure réveille les esprits visés', async () => {
  const target = world.allAgents()[2];
  const r = await post('/api/admin/inject', {
    text: 'une rumeur court sur toi',
    mode: 'whisper',
    targets: [world.account(target.accountId).handle],
  });
  assert.equal(r.body.touched, 1);
  assert.equal(target.pendingWake, true);
  assert.ok(target.memory.some((m) => m.text.includes('rumeur')));
});

test('config et points de reprise', async () => {
  const cfg = await post('/api/admin/config', { pace: 2, maxConcurrent: 3 });
  assert.equal(cfg.body.ok, true);
  assert.equal(store.db.config.pace, 2);
  const ck = await post('/api/admin/checkpoint', { label: 'test' });
  assert.ok(ck.body.checkpoint.id);
  const rewind = await post('/api/admin/rewind', { id: ck.body.checkpoint.id });
  assert.equal(rewind.body.ok, true);
});

test('les vues s’affichent avec les données réelles de l’API', async () => {
  const { body: snapshot } = await get('/api/world?admin=1');
  const feedHtml = V.feedView({ world: snapshot, admin: true });
  assert.match(feedHtml, /Le flux/);
  const agentsHtml = V.agentsView({ world: snapshot, admin: true });
  assert.match(agentsHtml, /Les esprits/);
  assert.match(agentsHtml, /veilleuse/);
  const mondeHtml = A.worldView({ world: snapshot, admin: true });
  assert.match(mondeHtml, /Chronique/);
  const consoleHtml = A.consoleView({ world: snapshot, models: { catalog: [], advice: [] } });
  assert.match(consoleHtml, /Le temps du monde/);
  const draftsHtml = A.draftsView({ drafts: [{ id: 'd1', agentId: 'x', handle: 'rasoir', at: Date.now(), kind: 'held', body: 'non', decision: 'held', meta: {} }], total: 1, world: snapshot, filters: { decision: 'all' } });
  assert.match(draftsHtml, /retenu/);
  const sideHtml = A.sidePanel({ world: snapshot, admin: true });
  assert.match(sideHtml, /maintenant/);

  const agent = snapshot.agents[0];
  const detail = await get(`/api/agents/${agent.accountId}`);
  const agentHtml = V.agentView({ detail: detail.body, admin: true, world: snapshot });
  assert.match(agentHtml, /Mémoire/);

  const post = snapshot.posts[0];
  if (post) {
    const pv = await get(`/api/posts/${post.id}`);
    const postHtml = V.postView({ ...pv.body, admin: true, state: { replyTo: null } });
    assert.match(postHtml, /répondre/);
  }
});

test('aucune vue ne casse sur un monde vide', async () => {
  const empty = {
    at: Date.now(),
    openedAt: Date.now(),
    config: { running: false, pace: 1, provider: { kind: 'none' } },
    provider: { probe: null },
    me: { id: 'a1', handle: 'humain', displayName: 'L’humain' },
    inbox: [],
    agents: [],
    subs: [],
    posts: [],
    events: [],
    analytics: { leaderboard: [], subStats: [], moodCounts: {} },
    graph: { nodes: [], links: [] },
    checkpoints: [],
    status: {},
  };
  assert.match(V.feedView({ world: empty, admin: false }), /Personne n’a encore rien dit/);
  assert.match(V.agentsView({ world: empty, admin: false }), /Les esprits/);
  assert.match(A.worldView({ world: empty, admin: false }), /Le monde/);
  assert.match(A.consoleView({ world: empty, models: null }), /Console/);
  assert.match(A.sidePanel({ world: empty, admin: false }), /maintenant/);
});
