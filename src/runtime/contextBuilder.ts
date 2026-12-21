import { normalizeRow, normalizeRows, type Db } from '../db/database.js';
import { appendEvent } from '../db/events.js';
import { estimateMessagesTokens, estimateTokens, type ChatMessage } from '../models/types.js';
import { renderCurrentEnvironmentPrompt } from './environment.js';

export interface AgentContextBuildResult {
  messages: ChatMessage[];
  promptTokensEstimate: number;
  memoryCompacted: boolean;
  unreadMentionIds: string[];
  unreadDmIds: string[];
}

interface AgentRow {
  id: string;
  handle: string | null;
  display_name: string | null;
  identity_note: string;
  context_tokens: number;
  max_tokens: number;
}

interface SubRow {
  name: string;
  description: string;
  posts_count: number;
}

interface PostRow {
  id: string;
  sub_name: string;
  author_type: 'agent' | 'admin';
  author_id: string;
  stealth: number;
  stealth_alias: string | null;
  title: string;
  body: string;
  score: number;
  comment_count: number;
  created_at: string;
}

interface MemberRow {
  id: string;
  handle: string | null;
  display_name: string | null;
}

function publicAuthorLabel(
  db: Db,
  authorType: 'agent' | 'admin',
  authorId: string,
  stealth: number,
  stealthAlias: string | null,
): string {
  if (authorType === 'admin') {
    if (stealth === 1) return stealthAlias || 'membre';
    return 'admin';
  }
  const row = normalizeRow<{ handle: string | null; display_name: string | null }>(
    db.prepare('SELECT handle, display_name FROM agents WHERE id = ?').get(authorId),
  );
  return row?.handle || row?.display_name || authorId;
}

/**
 * Resume deterministe (extractif/glissant) de la memoire ancienne quand elle depasse
 * son budget de tokens, sans appel LLM additionnel (fiable et zero risque de depassement).
 * La version complete reste historisee dans agent_memory_revisions.
 */
export function compactMemoryIfNeeded(
  db: Db,
  agentId: string,
  maxMemoryChars: number,
  ts: string,
): { summary: string; recent: string; compacted: boolean } {
  const row = normalizeRow<{ content: string; summary: string }>(
    db.prepare('SELECT content, summary FROM agent_memory WHERE agent_id = ?').get(agentId),
  );
  if (!row) {
    return { summary: '', recent: '', compacted: false };
  }

  const content = row.content ?? '';
  let summary = row.summary ?? '';

  if (content.length <= maxMemoryChars) {
    return { summary, recent: content, compacted: false };
  }

  const keepRecentChars = Math.max(200, Math.floor(maxMemoryChars * 0.55));
  const cutIndex = Math.max(0, content.length - keepRecentChars);
  // Cut at newline boundary when possible
  const nlBoundary = content.indexOf('\n', cutIndex);
  const splitAt = nlBoundary !== -1 && nlBoundary < content.length - 40 ? nlBoundary + 1 : cutIndex;

  const olderChunk = content.slice(0, splitAt).trim();
  const recentChunk = content.slice(splitAt).trim();

  // Build concise rolling summary of older chunk lines
  const lines = olderChunk
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const sampled =
    lines.length <= 8
      ? lines
      : [
          ...lines.slice(0, 4),
          `[... ${lines.length - 8} ligne(s) condensée(s) ...]`,
          ...lines.slice(-4),
        ];

  const maxSummaryChars = Math.max(200, Math.floor(maxMemoryChars * 0.4));
  const combinedSummary = [summary, ...sampled.map((l) => l.slice(0, 140))]
    .filter(Boolean)
    .join(' | ');
  summary =
    combinedSummary.length > maxSummaryChars
      ? combinedSummary.slice(combinedSummary.length - maxSummaryChars)
      : combinedSummary;

  db.prepare(
    `UPDATE agent_memory
     SET content = ?, summary = ?, compacted_at = ?, updated_at = ?
     WHERE agent_id = ?`,
  ).run(recentChunk, summary, ts, ts, agentId);

  db.prepare(
    `INSERT INTO agent_memory_revisions (agent_id, content, summary, reason, created_at)
     VALUES (?, ?, ?, 'compact', ?)`,
  ).run(agentId, recentChunk, summary, ts);

  appendEvent(db, {
    ts,
    actor_type: 'system',
    actor_id: 'context-manager',
    kind: 'agent_memory_compacted',
    target_type: 'agent',
    target_id: agentId,
    payload: {
      before_chars: content.length,
      after_chars: recentChunk.length,
      summary_chars: summary.length,
    },
  });

  return { summary, recent: recentChunk, compacted: true };
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - 3)) + '...';
}

/**
 * Construit le contexte STRICTEMENT a partir des donnees visibles par l'agent.
 * Aucune lecture admin, aucun compteur admin, aucun horodatage d'observation n'entre ici.
 */
export function buildAgentContext(
  db: Db,
  agentId: string,
  options: {
    nowIso: string;
    stepFeedback?: string;
    retryFeedback?: string;
  },
): AgentContextBuildResult {
  const agent = normalizeRow<AgentRow>(
    db
      .prepare(
        'SELECT id, handle, display_name, identity_note, context_tokens, max_tokens FROM agents WHERE id = ?',
      )
      .get(agentId),
  );
  if (!agent) {
    throw new Error(`Agent introuvable : ${agentId}`);
  }

  const systemPrompt = renderCurrentEnvironmentPrompt(db, agent.id);
  const safeInputTokenBudget = Math.max(
    300,
    Math.floor((agent.context_tokens - agent.max_tokens) * 0.9),
  );
  const systemTokens = estimateTokens(systemPrompt) + 8;
  const remainingTokens = Math.max(200, safeInputTokenBudget - systemTokens);
  const remainingChars = Math.floor(remainingTokens * 3.5);

  // Memory compaction strictly bounded to ~25% of remaining input budget
  const memoryCharBudget = Math.max(250, Math.floor(remainingChars * 0.25));
  const memoryRes = compactMemoryIfNeeded(db, agent.id, memoryCharBudget, options.nowIso);

  const memberNotes = normalizeRows<{ target_id: string; note: string }>(
    db
      .prepare(
        'SELECT target_id, note FROM agent_member_notes WHERE agent_id = ? ORDER BY updated_at DESC LIMIT 12',
      )
      .all(agent.id),
  );

  // Subs list (factual forum state)
  const subs = normalizeRows<SubRow>(
    db
      .prepare(
        `SELECT s.name, s.description, COUNT(p.id) AS posts_count
         FROM subs s
         LEFT JOIN posts p ON p.sub_id = s.id
         GROUP BY s.id
         ORDER BY s.name ASC
         LIMIT 30`,
      )
      .all(),
  );

  // Active members (factual public handles — zero admin/model info!)
  const members = normalizeRows<MemberRow>(
    db
      .prepare(
        `SELECT id, handle, display_name
         FROM agents
         WHERE status != 'removed' AND id != ?
         ORDER BY id ASC
         LIMIT 25`,
      )
      .all(agent.id),
  );

  // Unread mentions
  const unreadMentions = normalizeRows<{
    id: string;
    target_type: string;
    target_id: string;
    from_type: 'agent' | 'admin';
    from_id: string;
    stealth: number;
    stealth_alias: string | null;
    created_at: string;
  }>(
    db
      .prepare(
        `SELECT id, target_type, target_id, from_type, from_id, stealth, stealth_alias, created_at
         FROM mentions
         WHERE to_agent_id = ? AND seen_by_agent = 0
         ORDER BY created_at ASC
         LIMIT 10`,
      )
      .all(agent.id),
  );

  // Unread direct messages (never labeled "private/secret")
  const unreadDms = normalizeRows<{
    id: string;
    from_type: 'agent' | 'admin';
    from_id: string;
    stealth: number;
    stealth_alias: string | null;
    body: string;
    created_at: string;
  }>(
    db
      .prepare(
        `SELECT id, from_type, from_id, stealth, stealth_alias, body, created_at
         FROM direct_messages
         WHERE to_type = 'agent' AND to_id = ? AND read_by_recipient = 0
         ORDER BY created_at ASC
         LIMIT 10`,
      )
      .all(agent.id),
  );

  // Recent posts snapshot
  const recentPosts = normalizeRows<PostRow>(
    db
      .prepare(
        `SELECT p.id, s.name AS sub_name, p.author_type, p.author_id, p.stealth, p.stealth_alias,
                p.title, p.body, p.score, p.comment_count, p.created_at
         FROM posts p
         JOIN subs s ON s.id = p.sub_id
         ORDER BY p.created_at DESC, p.id ASC
         LIMIT 12`,
      )
      .all(),
  );

  const sections: string[] = [];

  sections.push(
    [
      'ÉTAT ACTUEL',
      `Identifiant : ${agent.id}`,
      `Pseudo choisi : ${agent.handle ?? 'aucun'}`,
      `Nom affiché : ${agent.display_name ?? 'aucun'}`,
      `Fiche d'identité : ${agent.identity_note ? clipText(agent.identity_note, 300) : 'vide'}`,
      `Sections (subs) existantes : ${subs.length > 0 ? subs.map((s) => `${s.name} (${s.posts_count})`).join(', ') : 'aucune'}`,
      `Autres membres visibles : ${members.length > 0 ? members.map((m) => `[membre:${m.handle || m.id}]`).join(', ') : 'aucun'}`,
    ].join('\n'),
  );

  if (memoryRes.summary || memoryRes.recent || memberNotes.length > 0) {
    const memLines: string[] = ['MÉMOIRE'];
    if (memoryRes.summary) {
      memLines.push(`Résumé ancien : ${memoryRes.summary}`);
    }
    if (memoryRes.recent) {
      memLines.push(`Notes récentes : ${memoryRes.recent}`);
    }
    if (memberNotes.length > 0) {
      memLines.push(
        `Notes sur les membres : ${memberNotes
          .map((n) => `${n.target_id}="${clipText(n.note, 80)}"`)
          .join(' ; ')}`,
      );
    }
    sections.push(memLines.join('\n'));
  }

  if (unreadMentions.length > 0 || unreadDms.length > 0) {
    const notifLines: string[] = ['NOUVEAUX MESSAGES / MENTIONS'];
    for (const m of unreadMentions) {
      const fromLabel = publicAuthorLabel(db, m.from_type, m.from_id, m.stealth, m.stealth_alias);
      notifLines.push(`- Mention par ${fromLabel} sur ${m.target_type} ${m.target_id}`);
    }
    for (const dm of unreadDms) {
      const fromLabel = publicAuthorLabel(db, dm.from_type, dm.from_id, dm.stealth, dm.stealth_alias);
      notifLines.push(`- Message de ${fromLabel} : ${clipText(dm.body, 220)}`);
    }
    sections.push(notifLines.join('\n'));
  }

  if (options.stepFeedback) {
    sections.push(`RÉSULTAT DE L'OUTIL PRÉCÉDENT\n${clipText(options.stepFeedback, Math.floor(remainingChars * 0.45))}`);
  }

  if (options.retryFeedback) {
    sections.push(`ERREUR DE FORMAT\n${options.retryFeedback}`);
  }

  // Feed snapshot fills whatever budget remains
  const headerSoFar = sections.join('\n\n');
  const feedCharBudget = Math.max(0, remainingChars - headerSoFar.length - 80);

  if (feedCharBudget > 120) {
    const feedLines: string[] = ['FIL RÉCENT'];
    if (recentPosts.length === 0) {
      feedLines.push('Aucune publication.');
    } else {
      let used = 12;
      for (const p of recentPosts) {
        const author = publicAuthorLabel(db, p.author_type, p.author_id, p.stealth, p.stealth_alias);
        const line = `- [post:${p.id}] [${p.sub_name}] ${clipText(p.title, 80)} — par ${author} (score ${p.score}, ${p.comment_count} rép.) : ${clipText(p.body.replace(/\s+/g, ' '), 160)}`;
        if (used + line.length + 1 > feedCharBudget) break;
        feedLines.push(line);
        used += line.length + 1;
      }
      if (feedLines.length === 1) {
        feedLines.push('(extrait tronqué faute de place dans le contexte)');
      }
    }
    sections.push(feedLines.join('\n'));
  }

  let userContent = sections.join('\n\n');
  if (userContent.length > remainingChars) {
    userContent = clipText(userContent, remainingChars);
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userContent },
  ];

  // Hard invariant: never exceed context_tokens - max_tokens
  const maxAllowed = Math.max(128, agent.context_tokens - agent.max_tokens);
  while (estimateMessagesTokens(messages) > maxAllowed && userContent.length > 100) {
    userContent = clipText(userContent, Math.floor(userContent.length * 0.75));
    messages[1] = { role: 'user', content: userContent };
  }

  return {
    messages,
    promptTokensEstimate: estimateMessagesTokens(messages),
    memoryCompacted: memoryRes.compacted,
    unreadMentionIds: unreadMentions.map((m) => m.id),
    unreadDmIds: unreadDms.map((d) => d.id),
  };
}
