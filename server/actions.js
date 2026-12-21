/**
 * Exécution des actes. L'agent propose, le monde dispose : ici on valide les
 * permissions (un non-mod qui tente un ban échoue vraiment), on résout les
 * références floues, et on laisse des traces.
 */
import { db, pushEvent, persistSoon } from './store.js';
import {
  account,
  addDraft,
  allComments,
  allPosts,
  allSubs,
  banUser,
  byHandle,
  createComment,
  createPost,
  createSub,
  deleteComment,
  deletePost,
  dmThread,
  human,
  isMod,
  joinSub,
  leaveSub,
  addMod,
  removeMod,
  notify,
  bumpRelationship,
  journal,
  remember,
  sendDm,
  openThread,
  voteComment,
  votePost,
  worldEvent,
  addRule,
  deleteSub,
} from './world.js';
import { clamp, resolveRef, truncate } from './util.js';

function findSub(ref) {
  if (!ref) return null;
  const subs = allSubs().filter((s) => !s.hidden);
  return resolveRef(String(ref).replace(/^r\//i, ''), subs, [(s) => s.id, (s) => s.name, (s) => s.title]);
}

function findPost(ref) {
  if (!ref) return null;
  const posts = allPosts().filter((p) => !p.hidden);
  const direct = posts.find((p) => p.id === ref);
  if (direct) return direct;
  return resolveRef(ref, posts, [(p) => p.id, (p) => p.title]);
}

function findComment(ref) {
  if (!ref) return null;
  const cs = allComments().filter((c) => !c.hidden);
  return resolveRef(ref, cs, [(c) => c.id, (c) => c.body]);
}

function findAccount(ref) {
  if (!ref) return null;
  if (db.accounts[ref]) return db.accounts[ref];
  return byHandle(ref);
}

function logFail(agent, action, why) {
  addDraft({
    agentId: agent.accountId,
    kind: 'attempt',
    body: JSON.stringify(action),
    decision: 'error',
    meta: { why },
  });
  pushEvent({
    kind: 'refused',
    accountId: agent.accountId,
    text: `@${account(agent.accountId)?.handle} a tenté « ${action?.type} » — refusé : ${why}`,
    meta: { action, why, adminOnly: true },
  });
  remember(agent.accountId, `Ta tentative (${action?.type}) a échoué : ${why}.`, { salience: 0.45 });
}

/**
 * @returns {{ok:boolean, type:string, summary:string, detail?:any}}
 */
export function executeAction(agent, action, { parsed } = {}) {
  const me = agent.accountId;
  if (!action || typeof action !== 'object' || !action.type) {
    return { ok: false, type: 'none', summary: 'aucune action' };
  }
  const type = String(action.type).toLowerCase().trim();

  switch (type) {
    case 'comment':
    case 'reply': {
      const post = findPost(action.post || action.postId || action.targetPost);
      const body = String(action.body || action.text || '').trim();
      if (!post) return fail('post introuvable');
      if (body.length < 2) return fail('commentaire vide');
      const parent = action.comment || action.parent ? findComment(action.comment || action.parent) : null;
      const c = createComment({ postId: post.id, parentId: parent?.id || null, authorId: me, body });
      if (!c) return fail('le sub te refuse (banni ou supprimé)');
      addDraft({
        agentId: me,
        kind: 'comment',
        body,
        decision: 'published',
        meta: { postId: post.id, commentId: c.id },
      });
      afterSpeak(agent, post.authorId, 0.06);
      return { ok: true, type, summary: `commente dans « ${truncate(post.title, 50)} »`, detail: { commentId: c.id } };
    }

    case 'post':
    case 'create_post': {
      const sub = findSub(action.sub || action.subId || action.subreddit);
      const title = String(action.title || '').trim();
      if (!sub) return fail('sub introuvable');
      if (title.length < 3) return fail('titre vide');
      if (!sub.members.includes(me)) joinSub(sub.id, me);
      const p = createPost({
        subId: sub.id,
        authorId: me,
        title,
        body: String(action.body || action.text || ''),
        flair: action.flair || '',
      });
      if (!p) return fail('publication refusée par le sub');
      addDraft({ agentId: me, kind: 'post', body: `${title}\n\n${action.body || ''}`, decision: 'published', meta: { postId: p.id } });
      return { ok: true, type, summary: `publie « ${truncate(title, 50)} » dans r/${sub.name}`, detail: { postId: p.id } };
    }

    case 'create_sub':
    case 'create_subreddit': {
      const sub = createSub({
        name: action.name || action.sub || action.title,
        title: action.title || action.name,
        description: action.description || action.body || '',
        creatorId: me,
      });
      addDraft({
        agentId: me,
        kind: 'sub',
        body: `r/${sub.name} — ${truncate(action.description || action.title || '', 300)}`,
        decision: 'published',
        meta: { subId: sub.id },
      });
      remember(me, `J'ai fondé r/${sub.name}. C'est mon endroit.`, { salience: 0.8 });
      journal(me, `r/${sub.name} existe maintenant.`);
      return { ok: true, type, summary: `fonde r/${sub.name}`, detail: { subId: sub.id } };
    }

    case 'join_sub': {
      const sub = findSub(action.sub || action.subId || action.name);
      if (!sub) return fail('sub introuvable');
      joinSub(sub.id, me);
      return { ok: true, type, summary: `rejoint r/${sub.name}`, detail: { subId: sub.id } };
    }

    case 'leave_sub':
    case 'unsubscribe': {
      const sub = findSub(action.sub || action.subId || action.name);
      if (!sub) return fail('sub introuvable');
      leaveSub(sub.id, me);
      journal(me, `J'ai quitté r/${sub.name}.`);
      return { ok: true, type, summary: `quitte r/${sub.name}`, detail: { subId: sub.id } };
    }

    case 'vote': {
      const target = action.target || action.post || action.comment || action.id;
      const dirRaw = String(action.dir || action.direction || 'up').toLowerCase();
      const dir = dirRaw.startsWith('down') || dirRaw === '-1' ? -1 : 1;
      const post = findPost(target);
      if (post) {
        votePost(post.id, me, dir);
        if (dir === 1) bumpRelationship(me, post.authorId, 0.02);
        return { ok: true, type, summary: `vote ${dir > 0 ? 'haut' : 'bas'} sur « ${truncate(post.title, 40)} »` };
      }
      const c = findComment(target);
      if (c) {
        voteComment(c.id, me, dir);
        return { ok: true, type, summary: `vote ${dir > 0 ? 'haut' : 'bas'} sur un commentaire` };
      }
      return fail('cible du vote introuvable');
    }

    case 'dm':
    case 'message': {
      const to = findAccount(action.to || action.handle || action.recipient);
      const body = String(action.body || action.text || '').trim();
      if (!to) return fail('destinataire inconnu');
      if (to.id === me) return fail('tu ne peux pas t’écrire à toi-même');
      if (body.length < 2) return fail('message vide');
      const thread = dmThread(me, to.id) || openThread(me, to.id);
      sendDm(thread.id, me, body);
      addDraft({ agentId: me, kind: 'dm', body, decision: 'published', meta: { threadId: thread.id, to: to.handle } });
      afterSpeak(agent, to.id, 0.1);
      return { ok: true, type, summary: `écrit en privé à @${to.handle}`, detail: { threadId: thread.id } };
    }

    case 'mod_add': {
      const sub = findSub(action.sub || action.subId);
      const target = findAccount(action.handle || action.to || action.account);
      if (!sub) return fail('sub introuvable');
      if (!isMod(sub, me)) return fail(`tu n’es pas modérateur de r/${sub.name}`);
      if (!target) return fail('compte inconnu');
      addMod(sub.id, target.id, { by: me });
      remember(me, `J'ai nommé @${target.handle} modérateur de r/${sub.name}.`, { salience: 0.6 });
      return { ok: true, type, summary: `nomme @${target.handle} mod de r/${sub.name}` };
    }

    case 'mod_remove': {
      const sub = findSub(action.sub || action.subId);
      const target = findAccount(action.handle || action.to || action.account);
      if (!sub) return fail('sub introuvable');
      if (!isMod(sub, me)) return fail(`tu n’es pas modérateur de r/${sub.name}`);
      if (!target) return fail('compte inconnu');
      removeMod(sub.id, target.id, { by: me });
      return { ok: true, type, summary: `démet @${target.handle} de r/${sub.name}` };
    }

    case 'ban': {
      const sub = findSub(action.sub || action.subId);
      const target = findAccount(action.handle || action.to || action.account);
      if (!sub) return fail('sub introuvable');
      if (!isMod(sub, me)) return fail(`tu n’es pas modérateur de r/${sub.name}`);
      if (!target) return fail('compte inconnu');
      if (isMod(sub, target.id)) return fail('impossible de bannir un modérateur');
      banUser(sub.id, target.id, { by: me, reason: action.reason || '' });
      remember(me, `J'ai banni @${target.handle} de r/${sub.name}.`, { salience: 0.7 });
      return { ok: true, type, summary: `bannit @${target.handle} de r/${sub.name}` };
    }

    case 'delete_post': {
      const post = findPost(action.post || action.postId || action.target);
      if (!post) return fail('post introuvable');
      const sub = db.subs[post.subId];
      if (!isMod(sub, me)) return fail('tu n’es pas modérateur de ce sub');
      deletePost(post.id, { by: me, shadow: false, reason: action.reason || '' });
      return { ok: true, type, summary: `supprime un post dans r/${sub.name}` };
    }

    case 'delete_comment': {
      const c = findComment(action.comment || action.commentId);
      if (!c) return fail('commentaire introuvable');
      const post = db.posts[c.postId];
      const sub = post && db.subs[post.subId];
      if (!isMod(sub, me)) return fail('tu n’es pas modérateur de ce sub');
      deleteComment(c.id, { by: me, shadow: false, reason: action.reason || '' });
      return { ok: true, type, summary: 'supprime un commentaire' };
    }

    case 'delete_sub':
    case 'close_sub': {
      const sub = findSub(action.sub || action.subId || action.name);
      if (!sub) return fail('sub introuvable');
      if (!isMod(sub, me)) return fail(`tu n’es pas modérateur de r/${sub.name}`);
      deleteSub(sub.id, { by: me, shadow: false, reason: action.reason || 'décision du fondateur' });
      remember(me, `J'ai fermé r/${sub.name}.`, { salience: 0.8 });
      return { ok: true, type, summary: `ferme r/${sub.name}` };
    }

    case 'rule':
    case 'rule_add': {
      const sub = findSub(action.sub || action.subId);
      const text = String(action.text || action.body || action.rule || '').trim();
      if (!sub) return fail('sub introuvable');
      if (!isMod(sub, me)) return fail(`tu n’es pas modérateur de r/${sub.name}`);
      if (text.length < 3) return fail('règle vide');
      addRule(sub.id, text, { by: me });
      remember(me, `J'ai imposé une règle dans r/${sub.name} : « ${truncate(text, 80)} »`, { salience: 0.65 });
      return { ok: true, type, summary: `écrit une règle dans r/${sub.name}` };
    }

    case 'withdraw':
    case 'leave_world': {
      const subs = allSubs().filter((s) => !s.hidden && s.members.includes(me));
      for (const s of subs) leaveSub(s.id, me);
      agent.energy = clamp(agent.energy - 0.35);
      agent.mood = 'absent';
      agent.nextWakeAt = now() + 1000 * 60 * 60;
      journal(me, 'Je me retire. Je ne sais pas si je reviendrai.');
      worldEvent({
        kind: 'agent',
        accountId: me,
        text: `@${account(me)?.handle} quitte tous ses subs. Personne ne sait pourquoi.`,
        meta: { withdraw: true, subs: subs.length },
      });
      return { ok: true, type, summary: 'se retire du monde' };
    }

    case 'hold':
    case 'draft':
    case 'reflect':
    case 'ruminate': {
      const body = String(parsed?.draft || action.body || parsed?.thought || '').trim();
      if (body && !(agent.lastHeld || []).includes(body)) {
        addDraft({ agentId: me, kind: 'held', body, decision: 'held', meta: { reason: 'retenu par l’agent' } });
        pushHeld(agent, body);
      }
      return { ok: true, type: 'hold', summary: 'garde ses mots pour soi' };
    }

    case 'lurk':
    case 'nothing':
    case 'wait':
      return { ok: true, type: 'lurk', summary: 'reste immobile' };

    default:
      return fail(`action inconnue « ${type} »`);
  }

  function fail(why) {
    logFail(agent, action, why);
    return { ok: false, type: action?.type || '?', summary: `échec — ${why}`, detail: { why } };
  }
}

function afterSpeak(agent, otherId, delta) {
  if (!otherId || otherId === agent.accountId) return;
  bumpRelationship(agent.accountId, otherId, delta);
  const other = db.agents[otherId];
  if (other) {
    bumpRelationship(otherId, agent.accountId, delta * 0.6);
  }
}

function pushHeld(agent, body) {
  agent.lastHeld = [body, ...(agent.lastHeld || [])].slice(0, 5);
}

export function applyInnerState(agent, parsed) {
  if (!parsed) return;
  if (parsed.mood && typeof parsed.mood === 'string') {
    const mood = truncate(parsed.mood, 24).toLowerCase();
    if (mood !== agent.mood) {
      agent.mood = mood;
      agent.moodValence = clamp(agent.moodValence, -1, 1);
    }
  }
  if (parsed.curiosity != null) agent.curiosity = clamp(parsed.curiosity);
  if (parsed.energy != null) agent.energy = clamp(parsed.energy);
  if (parsed.memory && typeof parsed.memory === 'string' && parsed.memory.trim().length > 3) {
    remember(agent.accountId, parsed.memory, { salience: 0.6, kind: 'self' });
  }
  if (parsed.plan != null) agent.plan = parsed.plan ? truncate(parsed.plan, 240) : null;
  if (parsed.thought) {
    addDraft({ agentId: agent.accountId, kind: 'thought', body: String(parsed.thought), decision: 'thought' });
  }
  if (parsed.draft && typeof parsed.draft === 'string' && parsed.draft.trim().length > 2) {
    const already = (agent.lastHeld || []).includes(parsed.draft);
    if (!already) {
      addDraft({ agentId: agent.accountId, kind: 'held', body: parsed.draft, decision: 'held', meta: { from: 'draft' } });
      pushHeld(agent, parsed.draft);
    }
  }
  if (parsed.journal) journal(agent.accountId, String(parsed.journal));
  persistSoon();
}

export { dmThread };
