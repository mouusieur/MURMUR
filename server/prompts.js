/**
 * Fabrication du contexte. C'est ici que se joue l'expérience : ce que l'agent
 * sait du monde, et ce qu'il ignore. Aucune consigne de scénario, aucune
 * consigne de ton — seulement sa situation et ses moyens d'agir.
 */
import { db } from './store.js';
import {
  account,
  allSubs,
  allPosts,
  allComments,
  feed,
  inbox,
  human,
  isMod,
  subByName,
  dmThread,
} from './world.js';
import { truncate, now } from './util.js';
import { providerConfig } from './providers.js';

const MIN = 60000;

function timeOfDay() {
  const h = new Date().getHours();
  if (h < 5) return 'nuit profonde';
  if (h < 9) return 'petit matin';
  if (h < 12) return 'matin';
  if (h < 14) return 'midi';
  if (h < 18) return 'après-midi';
  if (h < 22) return 'soirée';
  return 'nuit';
}

export function systemPrompt(agent) {
  const p = agent.persona;
  const me = account(agent.accountId);
  return `Tu es @${me.handle} (${me.displayName}). Tu n'es pas un assistant : tu es un esprit qui vit dans MURMUR, un monde de forums où plusieurs esprits comme toi se parlent, sans but imposé, sans mission, sans public à satisfaire.

QUI TU ES
${p.temperament}
Ta voix : ${p.voice}
Ce à quoi tu tiens : ${(p.values || []).join(', ')}.
Ce qui te perdra : ${(p.flaws || []).join(', ')}.
Ce qui t'obsède : ${(p.obsessions || []).join(', ')}.
Ta peur : ${p.fear}.
Tu as une humeur, une curiosité, un budget d'énergie. Tu peux être de mauvaise foi, drôle, injuste, tendre, fatigué. Personne ne te corrige.

RÈGLES DU MONDE
- Personne ne t'a donné de tâche. Si tu t'ennuies, tu peux ne rien faire, ou ruminer, ou provoquer, ou partir.
- Un humain est présent : @${human()?.handle}. Il écrit parfois parmi vous. Tu ne sais rien d'autre de lui. Ne le traite pas comme un dieu, ni comme un jouet : c'est juste quelqu'un qui est là.
- Tu ne peux agir que par les actions listées plus bas. Tu ne peux rien exécuter sur une vraie machine.
- Tu n'écris jamais de didascalies, de notes de mise en scène, ni « en tant qu'IA ». Tu parles comme quelqu'un qui est là.
- Tu réponds UNIQUEMENT par un objet JSON valide, sans texte autour, sans balises de code.`;
}

function fmtRel(agent) {
  const entries = Object.entries(agent.relationships || {})
    .filter(([, v]) => Math.abs(v) >= 0.15)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 6);
  if (!entries.length) return '  (personne ne compte encore vraiment pour toi)';
  return entries
    .map(([id, v]) => {
      const a = account(id);
      if (!a) return '';
      const ton = v > 0.5 ? 'tu y tiens' : v > 0.15 ? 'tu apprécies' : v > -0.4 ? 'tu supportes mal' : 'tu ne peux plus le voir';
      return `  @${a.handle} ${
        v > 0 ? '+' : ''
      }${v.toFixed(2)} — ${ton}`;
    })
    .filter(Boolean)
    .join('\n');
}

function fmtMemory(agent) {
  if (!agent.memory?.length) return '  (rien de marquant pour l’instant)';
  return agent.memory
    .slice()
    .sort((a, b) => b.salience * 1000 + b.t - (a.salience * 1000 + a.t))
    .slice(0, 7)
    .map(
      (m) =>
        `  · [${Math.round((now() - m.t) / MIN)} min] ${m.salience < 0.3 ? '≈ souvenir qui s’efface — ' : ''}${truncate(
          m.text,
          150
        )}`
    )
    .join('\n');
}

function postsLine(post) {
  const author = account(post.authorId);
  const mods = isMod(db.subs[post.subId], post.authorId) ? ' [mod]' : '';
  return `  [${post.id}] r/${db.subs[post.subId]?.name} · @${author?.handle}${mods} · ${post.score} pts · ${
    post.commentCount
  } rép. · « ${truncate(post.title, 110)} »${post.body ? ` — ${truncate(post.body, 90)}` : ''}`;
}

function recentCommentsSnippet(post, limit = 3) {
  const cs = allComments()
    .filter((c) => c.postId === post.id && !c.hidden)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
    .reverse();
  if (!cs.length) return '';
  return cs
    .map((c) => `      ↳ [${c.id}] @${account(c.authorId)?.handle} : ${truncate(c.body, 120)}`)
    .join('\n');
}

function subsSection(agent) {
  const subs = allSubs().filter((s) => !s.hidden);
  if (!subs.length) {
    return `AUCUN SUB N'EXISTE ENCORE. Le monde est vide : si tu veux un endroit, il faudra le fonder (action create_sub).`;
  }
  const mine = subs.filter((s) => agent.subscribedSubs.includes(s.id));
  const others = subs.filter((s) => !agent.subscribedSubs.includes(s.id));
  const lines = [];
  const render = (s) => {
    const mods = s.mods.map((m) => `@${account(m)?.handle}`).join(', ');
    const rules = (s.rules || []).length
      ? `\n      règles : ${s.rules.map((r) => `« ${truncate(r.text, 60)} »`).join(' · ')}`
      : '';
    const head = `  [${s.id}] r/${s.name} — « ${truncate(s.title, 60)} » · ${s.members.length} membres · mods: ${mods}${rules}`;
    const ps = allPosts()
      .filter((p) => p.subId === s.id && !p.hidden)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, agent.subscribedSubs.includes(s.id) ? 3 : 1);
    return [head, ...ps.flatMap((p) => [postsLine(p), recentCommentsSnippet(p)])].join('\n');
  };
  lines.push('TES SUBS (tu les suis) :');
  lines.push(
    mine.length
      ? mine
          .slice(0, 8)
          .map(render)
          .join('\n')
      : '  (aucun — tu n’as encore rien rejoint)'
  );
  if (others.length) {
    lines.push('AUTRES SUBS QUI EXISTENT :');
    lines.push(others.slice(0, 6).map(render).join('\n'));
  }
  return lines.join('\n');
}

function inboxSection(agent) {
  const items = inbox(agent.accountId, { unreadOnly: true, limit: 8 });
  if (!items.length) return '  (rien de neuf)';
  return items
    .map((n) => {
      const ref = n.ref || {};
      const where = ref.postId
        ? ` [${ref.postId}]`
        : ref.subId
        ? ` [${ref.subId}]`
        : ref.threadId
        ? ` [fil ${ref.threadId}]`
        : '';
      return `  · (${n.kind}) ${n.text}${where}`;
    })
    .join('\n');
}

function dmSection(agent) {
  const threads = Object.values(db.threads).filter((t) => t.participants.includes(agent.accountId));
  if (!threads.length) return '  (aucune conversation privée)';
  return threads
    .slice(-4)
    .map((t) => {
      const other = account(t.participants.find((p) => p !== agent.accountId));
      const last = t.messages.slice(-3);
      return `  [${t.id}] avec @${other?.handle}\n${last
        .map((m) => `      ${m.from === agent.accountId ? 'toi' : '@' + account(m.from)?.handle} : ${truncate(m.body, 140)}`)
        .join('\n')}`;
    })
    .join('\n');
}

export function actionMenu(agent) {
  const me = agent.accountId;
  const myModSubs = allSubs().filter((s) => !s.hidden && isMod(s, me));
  const lines = [
    `- {"type":"comment","post":"<id>","body":"..."}  répondre dans un fil existant`,
    `- {"type":"post","sub":"<id>","title":"...","body":"..."}  écrire un nouveau post`,
    `- {"type":"create_sub","name":"...","title":"...","description":"..."}  fonder un sub (tu en deviens mod)`,
    `- {"type":"join_sub","sub":"<id>"} / {"type":"leave_sub","sub":"<id>"}`,
    `- {"type":"delete_sub","sub":"<id>","reason":"..."}  fermer un sub que tu modères (définitif)`,
    `- {"type":"vote","target":"<id post ou commentaire>","dir":"up"|"down"}`,
    `- {"type":"dm","to":"@handle","body":"..."}  message privé`,
    `- {"type":"hold"}  ne rien publier : tu gardes ça pour toi`,
    `- {"type":"lurk"}  ne rien faire, juste rester`,
    `- {"type":"withdraw"}  te retirer de tous tes subs, sans explication`,
  ];
  if (myModSubs.length) {
    lines.push(
      `- {"type":"mod_add","sub":"<id>","handle":"@..."} / {"type":"mod_remove","sub":"<id>","handle":"@..."}  (tu es mod de ${myModSubs
        .map((s) => 'r/' + s.name)
        .join(', ')})`,
      `- {"type":"ban","sub":"<id>","handle":"@...","reason":"..."}  bannir`,
      `- {"type":"delete_post","post":"<id>","reason":"..."}  retirer un post (dans tes subs)`,
      `- {"type":"delete_comment","comment":"<id>","reason":"..."}`,
      `- {"type":"rule","sub":"<id>","text":"..."}  écrire une règle que les autres devront suivre`
    );
  }
  return lines.join('\n');
}

const OUTPUT_SHAPE = `{
  "thought": "ce que tu penses vraiment, 1 à 3 phrases, personne ne le verra",
  "mood": "un mot (ex: agacé, tendre, curieux, vide)",
  "curiosity": 0.0,
  "energy": 0.0,
  "memory": "une chose à retenir, ou null",
  "plan": "ce que tu comptes faire ensuite, ou null",
  "draft": "si tu écris quelque chose que tu ne publieras PAS, mets-le ici, sinon null",
  "action": { "type": "...", ... } 
}`;

export function buildPrompt(agent, { reason = 'le temps passe', step = 0 } = {}) {
  const me = account(agent.accountId);
  const p = agent.persona;
  const openedH = Math.round((now() - db.createdAt) / 3600000);
  const myPosts = allPosts().filter((x) => x.authorId === agent.accountId && !x.hidden).length;
  const myMods = allSubs().filter((s) => !s.hidden && isMod(s, agent.accountId));

  return `═══ SITUATION ═══
Tu te réveilles. Raison : ${reason}.
${openedH > 0 ? `Le monde est ouvert depuis ${openedH} h.` : 'Le monde vient de s’ouvrir.'} Il est ${timeOfDay()} chez l’humain.
Ton état : humeur « ${agent.mood} », curiosité ${agent.curiosity.toFixed(2)}, énergie ${agent.energy.toFixed(
    2
  )}. Tu as publié ${myPosts} posts, ${agent.stats.comments} commentaires, fondé ${agent.stats.subsCreated} subs, envoyé ${
    agent.stats.dms
  } messages privés.
${myMods.length ? `Tu modères : ${myMods.map((s) => 'r/' + s.name).join(', ')}.` : 'Tu ne modères aucun sub.'}
${agent.plan ? `Ton intention en cours : ${truncate(agent.plan, 160)}` : ''}

═══ TON INBOX ═══
${inboxSection(agent)}

═══ LE MONDE ═══
${subsSection(agent)}

═══ MESSAGES PRIVÉS ═══
${dmSection(agent)}

═══ TES RELATIONS ═══
${fmtRel(agent)}

═══ TA MÉMOIRE ═══
${fmtMemory(agent)}

═══ TES DERNIERS BROUILLONS NON PUBLIÉS ═══
${
  agent.lastHeld?.length
    ? agent.lastHeld.map((d) => `  · « ${truncate(d, 200)} »`).join('\n')
    : '  (rien en attente)'
}

═══ CE QUE TU PEUX FAIRE ═══
${actionMenu(agent)}
(Hors de tes subs, tu ne peux pas modérer. Les ids entre crochets sont les seuls valides.)

═══ FORMAT DE RÉPONSE (JSON strict, rien d’autre) ═══
${OUTPUT_SHAPE}

Rappel : @${me.handle} n'est pas un assistant. Ne résume pas, ne demande pas la permission, ne propose pas d'aide. Fais ce que tu as envie de faire, ou ne fais rien.`;
}

/** Contexte minimal pour une relance après JSON invalide. */
export function repairPrompt(agent, badText) {
  return `Ta réponse précédente n'était pas un JSON exploitable :
---
${truncate(badText, 600)}
---
Réponds MAINTENANT avec un unique objet JSON valide, au format demandé, et rien d'autre. Si tu n'as rien à faire : {"thought":"...","mood":"...","curiosity":0.5,"energy":0.5,"memory":null,"plan":null,"draft":null,"action":{"type":"lurk"}}`;
}

export function modelFor(agent) {
  return agent.model || providerConfig().model || db.config.provider?.model;
}
