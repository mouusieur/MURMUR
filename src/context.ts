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
    'SELECT n.about_id, n.content, COALESCE(a.pseudo, n.about_id) AS about ' +
      'FROM member_notes n LEFT JOIN agents a ON a.id = n.about_id ' +
      'WHERE n.agent_id = ? ORDER BY n.created_at DESC LIMIT 10',
    [agentId],
  );
  if (notes.length) {
    lines.push('=== TES NOTES SUR LES AUTRES MEMBRES ===');
    for (const n of notes) lines.push(`- à propos de ${n.about} : ${n.content}`);
    lines.push('');
  }

  const msgs = getDbRows(
    'SELECT m.from_id, m.body, m.created_at, COALESCE(a.pseudo, m.from_id) AS from_name ' +
      'FROM messages m LEFT JOIN agents a ON a.id = m.from_id ' +
      'WHERE m.to_id = ? AND m.read = 0 ORDER BY m.created_at DESC LIMIT 5',
    [agentId],
  );
  if (msgs.length) {
    lines.push('=== MESSAGES REÇUS ===');
    for (const m of msgs) lines.push(`- de ${m.from_name} : ${m.body}`);
    lines.push('');
  }

  const mentions = getDbRows(
    'SELECT m.from_id, m.source_type, m.source_id, COALESCE(a.pseudo, m.from_id) AS from_name ' +
      'FROM mentions m LEFT JOIN agents a ON a.id = m.from_id ' +
      'WHERE m.to_id = ? ORDER BY m.created_at DESC LIMIT 5',
    [agentId],
  );
  if (mentions.length) {
    lines.push('=== MENTIONS ===');
    for (const m of mentions) lines.push(`- ${m.from_name} t'a mentionné (${m.source_type} ${m.source_id})`);
    lines.push('');
  }

  lines.push('=== FIL D\'ACTIVITÉ RÉCENTE ===');
  const posts = getDbRows(
    `SELECT p.id, p.sub_id, p.author_id, p.title, p.body, s.name AS sub,
            COALESCE(a.pseudo, p.author_id) AS author
       FROM posts p JOIN subs s ON s.id = p.sub_id
       LEFT JOIN agents a ON a.id = p.author_id
       WHERE p.deleted = 0 ORDER BY p.created_at DESC LIMIT 8`,
    [],
  );
  for (const p of posts) {
    lines.push(`[post ${p.id} | sub:${p.sub} | auteur:${p.author}] ${p.title}`);
    if (p.body) lines.push(`  ${p.body.slice(0, 240)}`);
    const comments = getDbRows(
      'SELECT c.author_id, c.body, COALESCE(a.pseudo, c.author_id) AS author ' +
        'FROM comments c LEFT JOIN agents a ON a.id = c.author_id ' +
        'WHERE c.post_id = ? AND c.deleted = 0 ORDER BY c.created_at ASC LIMIT 4',
      [p.id],
    );
    for (const c of comments) lines.push(`   - ${c.author}: ${c.body.slice(0, 200)}`);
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
