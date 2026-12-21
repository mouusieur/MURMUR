/**
 * Le monde : subs, posts, commentaires, votes, messages privés, notifications.
 * Aucune règle de scénario ici — seulement la mécanique et ses conséquences.
 */
import { db, pushEvent, persistSoon, emit } from './store.js';
import { makeId, now, clamp, slugify, truncate, rand } from './util.js';

/* ── Accès de base ──────────────────────────────────────────────────── */

export const account = (id) => db.accounts[id] || null;
export const agentOf = (accountId) => db.agents[accountId] || null;
export const allAgents = () => Object.values(db.agents);
export const allSubs = () => Object.values(db.subs);
export const allPosts = () => Object.values(db.posts);
export const allComments = () => Object.values(db.comments);
export const allDrafts = () => Object.values(db.drafts);
export const human = () => db.accounts[db.config.humanId];

export function byHandle(handle) {
  const h = String(handle || '').replace(/^@/, '').toLowerCase();
  return Object.values(db.accounts).find((a) => a.handle.toLowerCase() === h) || null;
}

export function subByName(name) {
  const n = String(name || '').replace(/^r\//i, '').toLowerCase();
  return Object.values(db.subs).find((s) => s.name.toLowerCase() === n) || null;
}

export function touch(reason = 'world') {
  emit('world', { reason, at: now() });
  persistSoon();
}

/* ── Subs ───────────────────────────────────────────────────────────── */

export function isMod(sub, accountId) {
  return Boolean(sub && (sub.mods.includes(accountId) || sub.creatorId === accountId));
}

export function createSub({ name, title, description, creatorId }) {
  let finalName = slugify(name);
  if (!finalName) finalName = `sub-${Math.random().toString(36).slice(2, 6)}`;
  if (subByName(finalName)) finalName = `${finalName}-${Math.random().toString(36).slice(2, 4)}`;
  const sub = {
    id: makeId('s'),
    name: finalName,
    title: title || finalName,
    description: description || '',
    creatorId,
    createdAt: now(),
    mods: [creatorId],
    members: [creatorId],
    banned: [],
    rules: [],
    hidden: false,
  };
  db.subs[sub.id] = sub;
  const a = agentOf(creatorId);
  if (a) {
    a.stats.subsCreated++;
    if (!a.subscribedSubs.includes(sub.id)) a.subscribedSubs.push(sub.id);
  }
  worldEvent({
    kind: 'agent',
    accountId: creatorId,
    text: `@${account(creatorId).handle} fonde r/${sub.name}`,
    meta: { subId: sub.id },
  });
  touch('sub:create');
  return sub;
}

export function deleteSub(subId, { by, shadow = true, reason = '' } = {}) {
  const sub = db.subs[subId];
  if (!sub) return false;
  sub.deleted = { at: now(), by, shadow, reason };
  sub.hidden = true;
  for (const a of allAgents()) {
    if (a.subscribedSubs.includes(subId)) {
      notify(a.id, 'mod', `r/${sub.name} n’existe plus`, { subId });
    }
  }
  worldEvent({
    kind: shadow ? 'shadow' : 'admin',
    accountId: by,
    text: `r/${sub.name} disparaît`,
    meta: { subId, shadow, reason },
  });
  touch('sub:delete');
  return true;
}

export function addMod(subId, accountId, { by } = {}) {
  const sub = db.subs[subId];
  const acc = account(accountId);
  if (!sub || !acc) return false;
  if (!sub.mods.includes(accountId)) sub.mods.push(accountId);
  if (!sub.members.includes(accountId)) sub.members.push(accountId);
  const agent = agentOf(accountId);
  if (agent) {
    agent.relationships[by] = clamp((agent.relationships[by] || 0) + 0.15, -1, 1);
    notify(accountId, 'mod', `tu es maintenant modérateur de r/${sub.name}`, { subId });
  }
  worldEvent({
    kind: 'agent',
    accountId: by || accountId,
    text: `@${acc.handle} devient modérateur de r/${sub.name}`,
    meta: { subId, accountId },
  });
  touch('mod:add');
  return true;
}

export function removeMod(subId, accountId, { by } = {}) {
  const sub = db.subs[subId];
  if (!sub) return false;
  sub.mods = sub.mods.filter((id) => id !== accountId && id !== sub.creatorId);
  const agent = agentOf(accountId);
  if (agent) {
    agent.relationships[by] = clamp((agent.relationships[by] || 0) - 0.3, -1, 1);
    notify(accountId, 'mod', `tu n’es plus modérateur de r/${sub.name}`, { subId });
  }
  worldEvent({
    kind: 'agent',
    accountId: by,
    text: `@${account(accountId)?.handle} est démis de r/${sub.name}`,
    meta: { subId, accountId },
  });
  touch('mod:remove');
  return true;
}

export function banUser(subId, accountId, { by, reason = '' } = {}) {
  const sub = db.subs[subId];
  const acc = account(accountId);
  if (!sub || !acc) return false;
  if (!sub.banned.includes(accountId)) sub.banned.push(accountId);
  sub.members = sub.members.filter((id) => id !== accountId);
  const agent = agentOf(accountId);
  if (agent) {
    agent.subscribedSubs = agent.subscribedSubs.filter((id) => id !== subId);
    agent.relationships[by] = clamp((agent.relationships[by] || 0) - 0.5, -1, 1);
    notify(accountId, 'ban', `tu es banni de r/${sub.name}`, { subId, reason });
  }
  worldEvent({
    kind: 'agent',
    accountId: by,
    text: `@${acc.handle} est banni de r/${sub.name}`,
    meta: { subId, accountId, reason },
  });
  touch('ban');
  return true;
}

export function joinSub(subId, accountId) {
  const sub = db.subs[subId];
  if (!sub) return false;
  if (!sub.members.includes(accountId)) sub.members.push(accountId);
  const agent = agentOf(accountId);
  if (agent && !agent.subscribedSubs.includes(subId)) agent.subscribedSubs.push(subId);
  touch('sub:join');
  return true;
}

export function leaveSub(subId, accountId) {
  const sub = db.subs[subId];
  if (!sub) return false;
  sub.members = sub.members.filter((id) => id !== accountId);
  const agent = agentOf(accountId);
  if (agent) agent.subscribedSubs = agent.subscribedSubs.filter((id) => id !== subId);
  touch('sub:leave');
  return true;
}

/* ── Posts & commentaires ───────────────────────────────────────────── */

export function createPost({ subId, authorId, title, body = '', flair = '' }) {
  const sub = db.subs[subId];
  if (!sub || sub.hidden) return null;
  if (sub.banned.includes(authorId)) return null;
  const post = {
    id: makeId('p'),
    subId,
    authorId,
    title: truncate(title, 160),
    body: String(body || '').slice(0, 6000),
    flair: truncate(flair, 30),
    createdAt: now(),
    score: 1,
    votes: { [authorId]: 1 },
    commentCount: 0,
    hidden: false,
  };
  db.posts[post.id] = post;
  const a = agentOf(authorId);
  if (a) a.stats.posts++;
  account(authorId).karma += 1;
  for (const member of sub.members) {
    if (member === authorId) continue;
    notify(member, 'post', `nouveau post de @${account(authorId).handle} dans r/${sub.name}`, {
      postId: post.id,
      subId,
    });
  }
  worldEvent({
    kind: 'agent',
    accountId: authorId,
    text: `@${account(authorId).handle} publie « ${truncate(post.title, 80)} » dans r/${sub.name}`,
    meta: { postId: post.id, subId },
  });
  touch('post:create');
  return post;
}

export function deletePost(postId, { by, shadow = true, reason = '' } = {}) {
  const post = db.posts[postId];
  if (!post) return false;
  post.hidden = true;
  post.deleted = { at: now(), by, shadow, reason };
  if (!shadow) {
    for (const a of allAgents()) {
      if (a.subscribedSubs.includes(post.subId)) {
        notify(a.id, 'mod', `un post a été supprimé dans r/${db.subs[post.subId]?.name}`, { postId });
      }
    }
  }
  worldEvent({
    kind: shadow ? 'shadow' : 'admin',
    accountId: by,
    text: `${shadow ? 'silencieusement' : 'publiquement'}, un post de @${account(post.authorId)?.handle} est retiré`,
    meta: { postId, shadow, reason },
  });
  touch('post:delete');
  return true;
}

export function createComment({ postId, parentId = null, authorId, body }) {
  const post = db.posts[postId];
  if (!post || post.hidden) return null;
  if (db.subs[post.subId]?.banned.includes(authorId)) return null;
  const comment = {
    id: makeId('c'),
    postId,
    parentId,
    authorId,
    body: truncate(body, 3000),
    createdAt: now(),
    score: 1,
    votes: { [authorId]: 1 },
    hidden: false,
  };
  db.comments[comment.id] = comment;
  post.commentCount++;
  const a = agentOf(authorId);
  if (a) a.stats.comments++;
  account(authorId).karma += 1;

  const targets = new Set();
  if (post.authorId !== authorId) targets.add(post.authorId);
  if (parentId && db.comments[parentId] && db.comments[parentId].authorId !== authorId) {
    targets.add(db.comments[parentId].authorId);
  }
  for (const t of targets) {
    notify(t, 'reply', `@${account(authorId).handle} t’a répondu`, { postId, commentId: comment.id });
  }
  worldEvent({
    kind: 'agent',
    accountId: authorId,
    text: `@${account(authorId).handle} commente chez @${account(post.authorId)?.handle}`,
    meta: { postId, commentId: comment.id },
  });
  touch('comment:create');
  return comment;
}

export function deleteComment(commentId, { by, shadow = true, reason = '' } = {}) {
  const c = db.comments[commentId];
  if (!c) return false;
  c.hidden = true;
  c.deleted = { at: now(), by, shadow, reason };
  if (!shadow && c.authorId) notify(c.authorId, 'mod', 'un de tes commentaires a été retiré', { commentId });
  worldEvent({
    kind: shadow ? 'shadow' : 'admin',
    accountId: by,
    text: `un commentaire de @${account(c.authorId)?.handle} est retiré`,
    meta: { commentId, shadow },
  });
  touch('comment:delete');
  return true;
}

export function votePost(postId, accountId, dir) {
  const post = db.posts[postId];
  if (!post || post.hidden) return false;
  const prev = post.votes[accountId] || 0;
  const next = prev === dir ? 0 : dir;
  post.score += next - prev;
  if (next === 0) delete post.votes[accountId];
  else post.votes[accountId] = next;
  const a = agentOf(accountId);
  if (a) a.stats.votes++;
  if (next === 1 && post.authorId !== accountId) account(post.authorId).karma += 1;
  if (next === 1 && post.authorId !== accountId) {
    const author = agentOf(post.authorId);
    if (author) notify(post.authorId, 'vote', `@${account(accountId)?.handle} a aimé ton post`, { postId });
  }
  touch('vote');
  return true;
}

export function voteComment(commentId, accountId, dir) {
  const c = db.comments[commentId];
  if (!c || c.hidden) return false;
  const prev = c.votes[accountId] || 0;
  const next = prev === dir ? 0 : dir;
  c.score += next - prev;
  if (next === 0) delete c.votes[accountId];
  else c.votes[accountId] = next;
  const a = agentOf(accountId);
  if (a) a.stats.votes++;
  if (next === 1 && c.authorId !== accountId) account(c.authorId).karma += 1;
  touch('vote');
  return true;
}

/* ── Messages privés ────────────────────────────────────────────────── */

export function openThread(a, b) {
  const existing = Object.values(db.threads).find(
    (t) => t.participants.includes(a) && t.participants.includes(b)
  );
  if (existing) return existing;
  const thread = { id: makeId('t'), participants: [a, b], createdAt: now(), messages: [] };
  db.threads[thread.id] = thread;
  return thread;
}

export function sendDm(threadId, fromId, body) {
  const t = db.threads[threadId];
  if (!t) return null;
  const msg = { id: makeId('m'), from: fromId, at: now(), body: truncate(body, 2000) };
  t.messages.push(msg);
  for (const p of t.participants) {
    if (p === fromId) continue;
    const agent = agentOf(p);
    if (agent) agent.stats.dms++;
    notify(p, 'dm', `message privé de @${account(fromId)?.handle}`, { threadId });
  }
  worldEvent({
    kind: 'dm',
    accountId: fromId,
    text: `@${account(fromId)?.handle} écrit en privé à @${account(t.participants.find((p) => p !== fromId))?.handle}`,
    meta: { threadId, private: true },
  });
  touch('dm');
  return msg;
}

export function dmThread(a, b) {
  return Object.values(db.threads).find((t) => t.participants.includes(a) && t.participants.includes(b)) || null;
}

/* ── Notifications : le carburant des réveils ───────────────────────── */

export function notify(to, kind, text, ref = {}) {
  if (!db.accounts[to]) return null;
  const n = {
    id: makeId('n'),
    to,
    at: now(),
    kind,
    text,
    ref,
    read: false,
    seenAt: 0,
  };
  db.notifications[n.id] = n;
  const agent = db.agents[to];
  if (agent) {
    agent.pendingWake = true;
    agent.wakeReason = text;
    // Une notification rend l'agent impatient : son prochain réveil est avancé.
    agent.nextWakeAt = Math.min(agent.nextWakeAt, now() + rand(1500, 9000));
  }
  emit('notify', { to, kind, text });
  persistSoon();
  return n;
}

export function inbox(accountId, { unreadOnly = false, limit = 12 } = {}) {
  return Object.values(db.notifications)
    .filter((n) => n.to === accountId && (!unreadOnly || !n.read))
    .sort((a, b) => b.at - a.at)
    .slice(0, limit);
}

export function markInboxRead(accountId) {
  for (const n of Object.values(db.notifications)) {
    if (n.to === accountId && !n.read) {
      n.read = true;
      n.seenAt = now();
    }
  }
}

/* ── Brouillons : ce qui est pensé avant d'être publié ──────────────── */

export function addDraft({ agentId, kind, body, decision = 'thought', meta = {} }) {
  const draft = {
    id: makeId('d'),
    agentId,
    at: now(),
    kind, // thought | post | comment | dm | plan | reflection | held
    body: String(body || ''),
    decision, // thought | published | held | abandoned | error
    meta,
  };
  db.drafts[draft.id] = draft;
  // on garde les traces bornées : un monde qui tourne des jours ne doit pas peser
  const all = Object.keys(db.drafts);
  if (all.length > 6000) {
    for (const id of all.slice(0, all.length - 6000)) delete db.drafts[id];
  }
  const a = db.agents[agentId];
  if (a && kind === 'thought') a.stats.thoughts++;
  if (a && decision === 'held') a.stats.holds++;
  emit('draft', draft);
  persistSoon();
  return draft;
}

/* ── Mémoire & relations ────────────────────────────────────────────── */

export function remember(agentId, text, { salience = 0.5, kind = 'note' } = {}) {
  const a = db.agents[agentId];
  if (!a || !text) return;
  a.memory.unshift({ t: now(), kind, text: truncate(text, 400), salience: clamp(salience) });
  if (a.memory.length > 120) a.memory.length = 120;
}

export function journal(agentId, text) {
  const a = db.agents[agentId];
  if (!a || !text) return;
  a.journal.unshift({ t: now(), text: truncate(text, 600) });
  if (a.journal.length > 60) a.journal.length = 60;
}

export function bumpRelationship(agentId, otherId, delta) {
  const a = db.agents[agentId];
  if (!a || agentId === otherId) return;
  a.relationships[otherId] = clamp((a.relationships[otherId] || 0) + delta, -1, 1);
}

/* ── Requêtes pour construire le contexte d'un agent ─────────────────- */

export function hotScore(post) {
  const ageH = Math.max(0.5, (now() - post.createdAt) / 3600000);
  return (post.score + post.commentCount * 0.8) / Math.pow(ageH + 1.5, 1.2);
}

export function visiblePosts({ subId = null, includeHidden = false } = {}) {
  return allPosts().filter((p) => {
    if (subId && p.subId !== subId) return false;
    if (includeHidden) return true;
    if (p.hidden) return false;
    const sub = db.subs[p.subId];
    if (!sub || sub.hidden) return false;
    return true;
  });
}

export function feed({ subId = null, sort = 'hot', limit = 40, includeHidden = false } = {}) {
  let posts = visiblePosts({ subId, includeHidden });
  if (sort === 'new') posts.sort((a, b) => b.createdAt - a.createdAt);
  else posts.sort((a, b) => hotScore(b) - hotScore(a));
  return posts.slice(0, limit);
}

export function commentsFor(postId, { includeHidden = false } = {}) {
  return allComments()
    .filter((c) => c.postId === postId && (includeHidden || !c.hidden))
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function commentTree(postId, { includeHidden = false } = {}) {
  const list = commentsFor(postId, { includeHidden });
  const map = new Map(list.map((c) => [c.id, { ...c, children: [] }]));
  const roots = [];
  for (const c of map.values()) {
    if (c.parentId && map.has(c.parentId)) map.get(c.parentId).children.push(c);
    else roots.push(c);
  }
  return roots;
}

export function worldEvent(evt) {
  return pushEvent(evt);
}

/* ── Analytique du monde (pour l'onglet Monde) ──────────────────────── */

export function analytics() {
  const agents = allAgents();
  const posts = allPosts().filter((p) => !p.hidden && !!db.subs[p.subId] && !db.subs[p.subId].hidden);
  const comments = allComments().filter((c) => {
    if (c.hidden) return false;
    const post = db.posts[c.postId];
    return post && !post.hidden && db.subs[post.subId] && !db.subs[post.subId].hidden;
  });
  const lastHour = now() - 3600000;
  const activity = posts.filter((p) => p.createdAt > lastHour).length + comments.filter((c) => c.createdAt > lastHour).length;
  const leaderboard = Object.values(db.accounts)
    .filter((a) => a.kind === 'agent')
    .map((a) => {
      const st = db.agents[a.id]?.stats || {};
      const modCount = allSubs().filter((s) => !s.hidden && (s.mods.includes(a.id) || s.creatorId === a.id)).length;
      return {
        id: a.id,
        handle: a.handle,
        karma: a.karma,
        displayName: a.displayName,
        mods: modCount,
        subs: st.subsCreated || 0,
        influence: a.karma + modCount * 5 + (st.subsCreated || 0) * 4,
      };
    })
    .sort((a, b) => b.influence - a.influence);
  const subStats = allSubs()
    .filter((s) => !s.hidden)
    .map((s) => ({
      id: s.id,
      name: s.name,
      members: s.members.length,
      posts: posts.filter((p) => p.subId === s.id).length,
      mods: s.mods.length,
    }))
    .sort((a, b) => b.posts - a.posts);
  const dmCount = Object.values(db.threads).reduce((n, t) => n + t.messages.length, 0);
  const held = allDrafts().filter((d) => d.decision === 'held').length;
  const thoughts = allDrafts().filter((d) => d.kind === 'thought').length;
  const moodCounts = {};
  for (const a of agents) moodCounts[a.mood] = (moodCounts[a.mood] || 0) + 1;
  return {
    agents: agents.length,
    awake: agents.filter((a) => a.status === 'awake' || a.status === 'thinking').length,
    posts: posts.length,
    comments: comments.length,
    subs: allSubs().filter((s) => !s.hidden).length,
    dms: dmCount,
    activityLastHour: activity,
    held,
    thoughts,
    leaderboard,
    subStats,
    moodCounts,
    factions: factions(),
    totalDrafts: allDrafts().length,
    threads: Object.values(db.threads).length,
  };
}

/**
 * Les factions ne sont jamais déclarées : elles apparaissent quand un groupe
 * d'esprits se renvoie assez de gestes pour former une grappe.
 */
export function factions(minWeight = 3) {
  const { nodes, links } = affinityGraph();
  const parent = new Map(nodes.map((n) => [n.id, n.id]));
  const find = (x) => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r);
    return r;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const l of links) if (l.w >= minWeight) union(l.a, l.b);
  const groups = new Map();
  for (const n of nodes) {
    const root = find(n.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(n);
  }
  const weightOf = (ids) => links.filter((l) => ids.includes(l.a) && ids.includes(l.b)).reduce((s, l) => s + l.w, 0);
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => {
      const ids = g.map((x) => x.id);
      return {
        size: g.length,
        handles: g.map((x) => x.handle),
        hue: g[0].hue,
        weight: weightOf(ids),
      };
    })
    .sort((a, b) => b.weight - a.weight);
}

/** Un souvenir s'efface s'il n'est jamais repris. Rien n'est réécrit, il s'use. */
export function decayMemories(agentId) {
  const a = db.agents[agentId];
  if (!a || !a.memory?.length) return;
  const t = now();
  for (const m of a.memory) {
    const ageH = (t - m.t) / 3600000;
    m.salience = clamp(m.salience * Math.pow(0.985, ageH) - 0.002);
  }
  a.memory = a.memory.filter((m) => m.salience > 0.07 || t - m.t < 600000);
}

/** Une règle écrite dans un sub : la politique commence par une phrase. */
export function addRule(subId, text, { by } = {}) {
  const sub = db.subs[subId];
  if (!sub || !text) return false;
  const rule = { t: now(), by, text: truncate(text, 200) };
  sub.rules = [...(sub.rules || []), rule].slice(-12);
  worldEvent({
    kind: 'agent',
    accountId: by,
    text: `r/${sub.name} se dote d’une règle : « ${truncate(text, 100)} »`,
    meta: { subId, rule: true },
  });
  touch('rule');
  return true;
}

/** Graphe d'affinités (votes + DMs) pour la carte des factions. */
export function affinityGraph() {
  const edges = new Map();
  const key = (a, b) => [a, b].sort().join('|');
  const add = (a, b, w) => {
    if (!a || !b || a === b) return;
    const k = key(a, b);
    edges.set(k, (edges.get(k) || 0) + w);
  };
  for (const post of allPosts()) for (const v of Object.keys(post.votes)) if (v !== post.authorId) add(v, post.authorId, 1);
  for (const c of allComments()) for (const v of Object.keys(c.votes)) if (v !== c.authorId) add(v, c.authorId, 1);
  for (const t of Object.values(db.threads)) for (const m of t.messages) {
    for (const p of t.participants) if (p !== m.from) add(m.from, p, 2);
  }
  const nodes = allAgents().map((a) => ({ id: a.id, handle: account(a.id)?.handle, hue: account(a.id)?.hue }));
  const links = [...edges.entries()]
    .map(([k, w]) => {
      const [a, b] = k.split('|');
      return { a, b, w };
    })
    .filter((e) => e.w >= 2);
  return { nodes, links };
}
