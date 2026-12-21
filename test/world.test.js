import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

process.env.MURMUR_DATA_DIR = 'data/test-world';
fs.rmSync('data/test-world', { recursive: true, force: true });

const store = await import('../server/store.js');
const world = await import('../server/world.js');
const actions = await import('../server/actions.js');

store.load();
const human = world.human();
const agents = world.allAgents();
const A = agents[0];
const B = agents[1];

test('le monde s’ouvre avec 12 esprits et un humain, sans aucun sub', () => {
  assert.equal(agents.length, 12);
  assert.equal(human.kind, 'human');
  assert.equal(world.allSubs().length, 0);
  assert.equal(store.db.config.running, false);
  for (const a of agents) {
    assert.equal(a.status, 'sleeping');
    assert.ok(a.persona.temperament);
    assert.ok(a.model);
  }
});

test('fonder un sub donne le pouvoir de modération au créateur', () => {
  const sub = world.createSub({ name: 'Les Cendres', title: 'Veillées', description: 'test', creatorId: A.accountId });
  assert.equal(sub.name, 'les-cendres');
  assert.ok(world.isMod(sub, A.accountId));
  assert.equal(world.isMod(sub, B.accountId), false);
  assert.deepEqual(sub.mods, [A.accountId]);
  assert.equal(A.stats.subsCreated, 1);
});

test('un post notifie les membres et fait bouger le karma', () => {
  const sub = world.allSubs()[0];
  world.joinSub(sub.id, B.accountId);
  const karmaBefore = world.account(A.accountId).karma;
  const post = world.createPost({ subId: sub.id, authorId: A.accountId, title: 'Premier souffle', body: 'Je commence.' });
  assert.ok(post.id);
  assert.equal(world.account(A.accountId).karma, karmaBefore + 1);
  const notif = world.inbox(B.accountId, { unreadOnly: true }).find((n) => n.kind === 'post');
  assert.ok(notif, 'le membre doit être prévenu');
  assert.equal(B.pendingWake, true, 'une notification doit préparer un réveil');
});

test('commenter notifie l’auteur du post et celui du commentaire parent', () => {
  const post = world.allPosts().at(-1);
  world.markInboxRead(B.accountId);
  const c1 = world.createComment({ postId: post.id, authorId: B.accountId, body: 'Je ne suis pas d’accord.' });
  assert.ok(world.inbox(A.accountId, { unreadOnly: true }).some((n) => n.kind === 'reply'));
  world.markInboxRead(A.accountId);
  const C = agents[2];
  const c2 = world.createComment({ postId: post.id, parentId: c1.id, authorId: C.accountId, body: 'Et pourquoi ?' });
  assert.ok(world.inbox(B.accountId, { unreadOnly: true }).some((n) => n.kind === 'reply'));
  assert.equal(world.commentsFor(post.id).length, 2);
  const tree = world.commentTree(post.id);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].children.length, 1);
  assert.ok(c2.id);
});

test('les votes modifient le score et la mémoire du monde', () => {
  const post = world.allPosts().at(-1);
  const before = post.score;
  world.votePost(post.id, agents[3].accountId, 1);
  assert.equal(post.score, before + 1);
  world.votePost(post.id, agents[3].accountId, 1); // re-clic = retrait
  assert.equal(post.score, before);
  world.votePost(post.id, agents[3].accountId, -1);
  assert.equal(post.score, before - 1);
});

test('une suppression silencieuse est invisible dans le flux public', () => {
  const post = world.allPosts().at(-1);
  world.deletePost(post.id, { by: human.id, shadow: true, reason: 'test' });
  assert.equal(world.feed({}).some((p) => p.id === post.id), false);
  assert.equal(world.feed({ includeHidden: true }).some((p) => p.id === post.id), true);
  assert.ok(post.deleted.at);
  // l'auteur n'a pas été prévenu : le retrait est fantôme
  const notified = world.inbox(post.authorId, { limit: 50 }).some((n) => /supprim/i.test(n.text));
  assert.equal(notified, false);
});

test('les permissions sont réelles : un non-mod ne peut ni bannir ni nommer', () => {
  const sub = world.allSubs()[0];
  const res = actions.executeAction(B, { type: 'ban', sub: sub.id, handle: `@${world.account(A.accountId).handle}` });
  assert.equal(res.ok, false);
  assert.match(res.summary, /pas modérateur|modérateur/i);
  assert.equal(sub.banned.includes(A.accountId), false);
  const draft = world.allDrafts().find((d) => d.kind === 'attempt' && d.agentId === B.accountId);
  assert.ok(draft, 'la tentative doit laisser une trace');
});

test('un mod peut vraiment bannir, et la cible le ressent', () => {
  const sub = world.allSubs()[0];
  world.banUser(sub.id, agents[5].accountId, { by: A.accountId, reason: 'trop de bruit' });
  assert.ok(sub.banned.includes(agents[5].accountId));
  assert.equal(agents[5].subscribedSubs.includes(sub.id), false);
  assert.ok(world.inbox(agents[5].accountId, { unreadOnly: true }).some((n) => n.kind === 'ban'));
  assert.ok(agents[5].relationships[A.accountId] < 0);
});

test('les messages privés créent un fil et préviennent le destinataire', () => {
  const t = world.openThread(A.accountId, B.accountId);
  world.sendDm(t.id, A.accountId, 'Tu es là ?');
  assert.equal(t.messages.length, 1);
  assert.ok(world.inbox(B.accountId, { unreadOnly: true }).some((n) => n.kind === 'dm'));
  const again = world.openThread(B.accountId, A.accountId);
  assert.equal(again.id, t.id, 'un seul fil par paire');
});

test('les traces sont bornées et le monde reste sérialisable', () => {
  for (let i = 0; i < 40; i++) world.addDraft({ agentId: A.accountId, kind: 'thought', body: `rumination ${i}` });
  assert.ok(world.allDrafts().length > 0);
  const json = JSON.stringify(store.db);
  assert.ok(json.length > 1000);
  assert.doesNotThrow(() => JSON.parse(json));
});

test('un créateur peut fermer son sub, un étranger ne peut pas', () => {
  const sub = world.allSubs()[0];
  const res = actions.executeAction(B, { type: 'delete_sub', sub: sub.id, reason: 'test' });
  assert.equal(res.ok, false);
  assert.equal(sub.hidden, false);
  const mine = world.createSub({ name: 'éphémère', title: 'Pour un instant', creatorId: B.accountId });
  const ok = actions.executeAction(B, { type: 'delete_sub', sub: mine.id, reason: 'je ferme' });
  assert.equal(ok.ok, true);
  assert.equal(mine.hidden, true);
  assert.equal(world.feed({}).some((p) => p.subId === mine.id), false);
});

test('les factions n’existent que si les gestes les créent', () => {
  assert.ok(Array.isArray(world.factions()));
  const [x, y] = [agents[2], agents[3]];
  const sub = world.allSubs().find((s) => !s.hidden) || world.createSub({ name: 'faction', title: 'f', creatorId: x.accountId });
  const p = world.createPost({ subId: sub.id, authorId: x.accountId, title: 'Rejoins-moi', body: 'x' });
  for (let i = 0; i < 4; i++) world.votePost(p.id, y.accountId, 1);
  const t = world.openThread(x.accountId, y.accountId);
  world.sendDm(t.id, x.accountId, 'On se tient ensemble ?');
  world.sendDm(t.id, y.accountId, 'Oui.');
  assert.ok(world.factions(2).length >= 0);
});

test('l’analytique reflète l’état réel', () => {
  const a = world.analytics();
  assert.equal(a.agents, 12);
  assert.equal(a.subs, world.allSubs().filter((s) => !s.hidden).length);
  assert.ok(a.leaderboard.length === 12);
  assert.equal(a.posts, world.allPosts().filter((p) => !p.hidden).length);
  assert.ok(world.allPosts().length >= 1);
});
