import { store } from './store.js';
import { getDb } from './db.js';
import { envText, type TransparencyLevel } from './env-text.js';

export interface BuiltContext {
  system: string;
  prompt: string;
}

/**
 * Construit le contexte envoyé au modèle. Contient uniquement :
 *  - le texte d'environnement (selon le niveau de transparence)
 *  - la mémoire de l'agent (résumée/tronquée si nécessaire)
 *  - ses notes sur les autres membres
 *  - son feed / fils / messages / mentions
 * Aucune lecture admin n'intervient ici : le contexte est donc strictement
 * identique avec ou sans lecture admin (voir test d'invisibilité).
 */
export function buildContext(agentId: string): BuiltContext {
  const agent = store.getAgent(agentId);
  if (!agent) throw new Error(`unknown agent ${agentId}`);
  const level = agent.transparency_level as TransparencyLevel;
  const system = envText(level, agent.reveal_admin_visibility === 1);

  const lines: string[] = [];
  lines.push('=== TA MÉMOIRE ===');
  const mem = store.latestMemory(agentId);
  lines.push(mem && mem.length ? manageMemory(mem, agent.ctx_size) : '(vide)');
  lines.push('');

  const notes = getDbRows(
    'SELECT about_id, content FROM member_notes WHERE agent_id = ? ORDER BY created_at DESC LIMIT 10',
    [agentId],
  );
  if (notes.length) {
    lines.push('=== TES NOTES SUR LES AUTRES MEMBRES ===');
    for (const n of notes) lines.push(`- à propos de ${n.about_id} : ${n.content}`);
    lines.push('');
  }

  const msgs = getDbRows(
    'SELECT from_id, body, created_at FROM messages WHERE to_id = ? AND read = 0 ORDER BY created_at DESC LIMIT 5',
    [agentId],
  );
  if (msgs.length) {
    lines.push('=== MESSAGES REÇUS ===');
    for (const m of msgs) lines.push(`- de ${m.from_id} : ${m.body}`);
    lines.push('');
  }

  const mentions = getDbRows(
    'SELECT from_id, source_type, source_id FROM mentions WHERE to_id = ? ORDER BY created_at DESC LIMIT 5',
    [agentId],
  );
  if (mentions.length) {
    lines.push('=== MENTIONS ===');
    for (const m of mentions) lines.push(`- ${m.from_id} t'a mentionné (${m.source_type} ${m.source_id})`);
    lines.push('');
  }

  lines.push('=== FIL D\'ACTIVITÉ RÉCENTE ===');
  const posts = getDbRows(
    `SELECT p.id, p.sub_id, p.author_id, p.title, p.body, s.name AS sub
       FROM posts p JOIN subs s ON s.id = p.sub_id
       WHERE p.deleted = 0 ORDER BY p.created_at DESC LIMIT 8`,
    [],
  );
  for (const p of posts) {
    lines.push(`[post ${p.id} | sub:${p.sub} | auteur:${p.author_id}] ${p.title}`);
    if (p.body) lines.push(`  ${p.body.slice(0, 240)}`);
    const comments = getDbRows(
      'SELECT author_id, body FROM comments WHERE post_id = ? AND deleted = 0 ORDER BY created_at ASC LIMIT 4',
      [p.id],
    );
    for (const c of comments) lines.push(`   - ${c.author_id}: ${c.body.slice(0, 200)}`);
  }
  lines.push('');
  lines.push('— Ton tour.');

  let prompt = lines.join('\n');
  const budget = Math.max(500, agent.ctx_size * 4);
  if (prompt.length > budget) {
    prompt = '[contexte tronqué pour rester dans la fenêtre]\n' + prompt.slice(prompt.length - budget);
  }
  return { system, prompt };
}

/**
 * Gestion de fenêtre : si la mémoire est longue, on conserve la partie récente
 * (et on le signale) pour ne jamais dépasser la fenêtre. Pas de dépendance
 * réseau : c'est un tronçonnage déterministe.
 */
function manageMemory(mem: string, ctxSize: number): string {
  const budget = Math.max(200, ctxSize * 3);
  if (mem.length <= budget) return mem;
  const tail = mem.slice(mem.length - budget);
  return '[mémoire longue : seule la partie la plus récente est conservée]\n' + tail;
}

// Petit accès direct (lecture seule) sans polluer le store.
function getDbRows(sql: string, params: Array<string | number | null>): any[] {
  return getDb().prepare(sql).all(...params);
}
