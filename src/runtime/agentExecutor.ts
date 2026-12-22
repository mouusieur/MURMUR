import crypto from 'node:crypto';
import { normalizeRow, normalizeRows, withTransaction, type Db } from '../db/database.js';
import { appendEvent } from '../db/events.js';
import { getRuntimeSettings } from '../db/settings.js';
import type { InferenceQueue } from '../models/inferenceQueue.js';
import { getModelById } from '../models/registry.js';
import type { ModelProvider } from '../models/types.js';
import { parseAgentResponse, type AgentAction } from './actionParser.js';
import { buildAgentContext } from './contextBuilder.js';

export interface WakeCallback {
  scheduleWake(agentId: string, reason: 'mention' | 'reply' | 'dm', refId: string): void;
}

export interface AgentExecutorDeps {
  db: Db;
  queue: InferenceQueue;
  getProvider: (kind: 'local_openai' | 'fake') => ModelProvider;
  wakeCallback?: WakeCallback;
  nowIso?: () => string;
  makeId?: (prefix?: string) => string;
}

export interface TurnOutcome {
  turnId: string;
  agentId: string;
  status: 'acted' | 'noop' | 'error' | 'skipped';
  actionKind: string;
  error?: string;
}

interface AgentFullRow {
  id: string;
  handle: string | null;
  display_name: string | null;
  identity_note: string;
  model_id: string;
  temperature: number;
  context_tokens: number;
  max_tokens: number;
  status: 'active' | 'paused' | 'removed';
}

function defaultMakeId(prefix?: string): string {
  const id = crypto.randomUUID();
  return prefix ? `${prefix}-${id.slice(0, 8)}` : id;
}

export function resolveMemberId(db: Db, identifier: string): string | null {
  const clean = identifier.trim().replace(/^@/, '');
  if (!clean) return null;
  const byId = normalizeRow<{ id: string }>(
    db.prepare("SELECT id FROM agents WHERE id = ? AND status != 'removed'").get(clean),
  );
  if (byId) return byId.id;
  const byHandle = normalizeRow<{ id: string }>(
    db
      .prepare(
        "SELECT id FROM agents WHERE lower(handle) = lower(?) AND status != 'removed'",
      )
      .get(clean),
  );
  if (byHandle) return byHandle.id;
  const byHist = normalizeRow<{ agent_id: string }>(
    db
      .prepare(
        `SELECT h.agent_id FROM agent_handle_history h
         JOIN agents a ON a.id = h.agent_id
         WHERE lower(h.new_handle) = lower(?) AND a.status != 'removed'
         ORDER BY h.id DESC LIMIT 1`,
      )
      .get(clean),
  );
  return byHist?.agent_id ?? null;
}

export function extractMentionsFromText(db: Db, text: string, excludeAgentId?: string): string[] {
  const matches = text.matchAll(/@([a-zA-Z0-9][a-zA-Z0-9._-]{1,31})/g);
  const found = new Set<string>();
  for (const m of matches) {
    const resolved = resolveMemberId(db, m[1]);
    if (resolved && resolved !== excludeAgentId) {
      found.add(resolved);
    }
  }
  return Array.from(found);
}

function publicAuthorLabelForRead(
  db: Db,
  authorType: 'agent' | 'admin',
  authorId: string,
  stealth: number,
  stealthAlias: string | null,
): string {
  if (authorType === 'admin') {
    return stealth === 1 ? stealthAlias || 'membre' : 'admin';
  }
  const row = normalizeRow<{ handle: string | null; display_name: string | null }>(
    db.prepare('SELECT handle, display_name FROM agents WHERE id = ?').get(authorId),
  );
  return row?.handle || row?.display_name || authorId;
}

function resolveEntityId(db: Db, table: 'posts' | 'comments', prefix: 'post' | 'cmt', raw: string): string | null {
  let cleaned = raw.trim();
  const bracketMatch = cleaned.match(/^\[(?:post|comment):([^\]]+)\]$/i);
  if (bracketMatch) cleaned = bracketMatch[1].trim();
  const prefixedMatch = cleaned.match(/^(?:post|comment):(.+)$/i);
  if (prefixedMatch) cleaned = prefixedMatch[1].trim();

  const candidates = cleaned.startsWith(`${prefix}-`)
    ? [cleaned]
    : [cleaned, `${prefix}-${cleaned}`];

  for (const cand of candidates) {
    const row = normalizeRow<{ id: string }>(db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(cand));
    if (row) return row.id;
  }
  return null;
}

export function executeAgentAction(
  deps: AgentExecutorDeps,
  agent: AgentFullRow,
  action: AgentAction,
  ts: string,
): { ok: boolean; isReadTool: boolean; feedback: string; targetType?: string; targetId?: string; error?: string } {
  const db = deps.db;
  const makeId = deps.makeId ?? defaultMakeId;

  switch (action.action) {
    case 'noop':
      return { ok: true, isReadTool: false, feedback: 'noop' };

    case 'read_feed': {
      const params: Array<string | number> = [];
      let subJoin = '';
      let whereSql = '';
      if (action.sub) {
        subJoin = 'JOIN subs s ON s.id = p.sub_id';
        whereSql = 'WHERE lower(s.name) = lower(?)';
        params.push(action.sub);
      } else {
        subJoin = 'JOIN subs s ON s.id = p.sub_id';
      }
      const orderSql = action.sort === 'top' ? 'ORDER BY p.score DESC, p.created_at DESC' : 'ORDER BY p.created_at DESC';
      params.push(action.limit);
      const rows = normalizeRows<{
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
      }>(
        db
          .prepare(
            `SELECT p.id, s.name AS sub_name, p.author_type, p.author_id, p.stealth, p.stealth_alias,
                    p.title, p.body, p.score, p.comment_count
             FROM posts p ${subJoin} ${whereSql} ${orderSql} LIMIT ?`,
          )
          .all(...params),
      );
      if (rows.length === 0) {
        return { ok: true, isReadTool: true, feedback: 'Fil vide.' };
      }
      const text = rows
        .map((r) => {
          const author = publicAuthorLabelForRead(db, r.author_type, r.author_id, r.stealth, r.stealth_alias);
          return `[post:${r.id}] [${r.sub_name}] ${r.title} (${author}, score ${r.score}, ${r.comment_count} rép.) — ${r.body.slice(0, 180)}`;
        })
        .join('\n');
      return { ok: true, isReadTool: true, feedback: text };
    }

    case 'read_thread': {
      const resolvedPostId = resolveEntityId(db, 'posts', 'post', action.post_id);
      const post = resolvedPostId
        ? normalizeRow<{
            id: string;
            sub_name: string;
            author_type: 'agent' | 'admin';
            author_id: string;
            stealth: number;
            stealth_alias: string | null;
            title: string;
            body: string;
            score: number;
          }>(
            db
              .prepare(
                `SELECT p.id, s.name AS sub_name, p.author_type, p.author_id, p.stealth, p.stealth_alias,
                        p.title, p.body, p.score
                 FROM posts p JOIN subs s ON s.id = p.sub_id WHERE p.id = ?`,
              )
              .get(resolvedPostId),
          )
        : undefined;
      if (!post) {
        return { ok: false, isReadTool: false, feedback: '', error: `Publication introuvable : ${action.post_id}` };
      }
      const comments = normalizeRows<{
        id: string;
        parent_id: string | null;
        author_type: 'agent' | 'admin';
        author_id: string;
        stealth: number;
        stealth_alias: string | null;
        body: string;
        score: number;
      }>(
        db
          .prepare(
            `SELECT id, parent_id, author_type, author_id, stealth, stealth_alias, body, score
             FROM comments WHERE post_id = ? ORDER BY created_at ASC LIMIT 30`,
          )
          .all(post.id),
      );
      const author = publicAuthorLabelForRead(db, post.author_type, post.author_id, post.stealth, post.stealth_alias);
      const lines = [
        `POST [post:${post.id}] [${post.sub_name}] ${post.title} — par ${author} (score ${post.score})`,
        post.body,
        `COMMENTAIRES (${comments.length}) :`,
      ];
      for (const c of comments) {
        const ca = publicAuthorLabelForRead(db, c.author_type, c.author_id, c.stealth, c.stealth_alias);
        const parentNote = c.parent_id ? ` ↳ ${c.parent_id}` : '';
        lines.push(`- [comment:${c.id}]${parentNote} ${ca} (${c.score}) : ${c.body.slice(0, 260)}`);
      }
      return { ok: true, isReadTool: true, feedback: lines.join('\n') };
    }

    case 'read_messages': {
      const rows = normalizeRows<{
        id: string;
        from_type: 'agent' | 'admin';
        from_id: string;
        to_type: 'agent' | 'admin';
        to_id: string;
        stealth: number;
        stealth_alias: string | null;
        body: string;
        created_at: string;
      }>(
        db
          .prepare(
            `SELECT id, from_type, from_id, to_type, to_id, stealth, stealth_alias, body, created_at
             FROM direct_messages
             WHERE (to_type = 'agent' AND to_id = ?) OR (from_type = 'agent' AND from_id = ?)
             ORDER BY created_at DESC LIMIT ?`,
          )
          .all(agent.id, agent.id, action.limit),
      );
      if (rows.length === 0) {
        return { ok: true, isReadTool: true, feedback: 'Aucun message.' };
      }
      const text = rows
        .reverse()
        .map((m) => {
          const from = publicAuthorLabelForRead(db, m.from_type, m.from_id, m.stealth, m.stealth_alias);
          const to = m.to_type === 'admin' ? 'admin' : publicAuthorLabelForRead(db, 'agent', m.to_id, 0, null);
          return `[${from} -> ${to}] ${m.body.slice(0, 220)}`;
        })
        .join('\n');
      return { ok: true, isReadTool: true, feedback: text };
    }

    case 'read_memory': {
      const mem = normalizeRow<{ content: string; summary: string }>(
        db.prepare('SELECT content, summary FROM agent_memory WHERE agent_id = ?').get(agent.id),
      );
      const notes = normalizeRows<{ target_id: string; note: string }>(
        db.prepare('SELECT target_id, note FROM agent_member_notes WHERE agent_id = ?').all(agent.id),
      );
      const lines = [
        `Résumé : ${mem?.summary || '(vide)'}`,
        `Contenu : ${mem?.content || '(vide)'}`,
        `Notes membres : ${notes.length ? notes.map((n) => `${n.target_id}: ${n.note}`).join(' | ') : '(aucune)'}`,
      ];
      return { ok: true, isReadTool: true, feedback: lines.join('\n') };
    }

    case 'create_sub': {
      const existing = normalizeRow<{ id: string }>(
        db.prepare('SELECT id FROM subs WHERE lower(name) = lower(?)').get(action.name),
      );
      if (existing) {
        return {
          ok: false,
          isReadTool: false,
          feedback: '',
          error: `La section "${action.name}" existe déjà.`,
        };
      }
      const subId = makeId('sub');
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO subs (id, name, description, created_by_type, created_by_id, created_at)
           VALUES (?, ?, ?, 'agent', ?, ?)`,
        ).run(subId, action.name, action.description ?? '', agent.id, ts);

        appendEvent(db, {
          id: makeId('evt'),
          ts,
          actor_type: 'agent',
          actor_id: agent.id,
          kind: 'sub_created',
          target_type: 'sub',
          target_id: subId,
          payload: { name: action.name, description: action.description ?? '' },
        });
      });
      return { ok: true, isReadTool: false, feedback: `Section ${action.name} créée`, targetType: 'sub', targetId: subId };
    }

    case 'post': {
      const sub = normalizeRow<{ id: string; name: string }>(
        db.prepare('SELECT id, name FROM subs WHERE lower(name) = lower(?)').get(action.sub),
      );
      if (!sub) {
        const allSubs = normalizeRows<{ name: string }>(db.prepare('SELECT name FROM subs ORDER BY name ASC').all());
        return {
          ok: false,
          isReadTool: false,
          feedback: '',
          error: `Section "${action.sub}" introuvable. Sections existantes : ${allSubs.length ? allSubs.map((s) => s.name).join(', ') : 'aucune (utilise create_sub)'}.`,
        };
      }
      const postId = makeId('post');
      const mentioned = extractMentionsFromText(db, `${action.title} ${action.body}`, agent.id);
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO posts (id, sub_id, author_type, author_id, stealth, stealth_alias, title, body, score, comment_count, created_at, updated_at)
           VALUES (?, ?, 'agent', ?, 0, NULL, ?, ?, 0, 0, ?, ?)`,
        ).run(postId, sub.id, agent.id, action.title, action.body, ts, ts);

        appendEvent(db, {
          id: makeId('evt'),
          ts,
          actor_type: 'agent',
          actor_id: agent.id,
          kind: 'post_created',
          target_type: 'post',
          target_id: postId,
          payload: { sub_name: sub.name, title: action.title },
        });

        for (const targetAgentId of mentioned) {
          const mentionId = makeId('mnt');
          db.prepare(
            `INSERT INTO mentions (id, target_type, target_id, from_type, from_id, stealth, stealth_alias, to_agent_id, seen_by_agent, created_at)
             VALUES (?, 'post', ?, 'agent', ?, 0, NULL, ?, 0, ?)`,
          ).run(mentionId, postId, agent.id, targetAgentId, ts);
          appendEvent(db, {
            id: makeId('evt'),
            ts,
            actor_type: 'agent',
            actor_id: agent.id,
            kind: 'mention_created',
            target_type: 'post',
            target_id: postId,
            payload: { to_agent_id: targetAgentId },
          });
        }
      });
      for (const targetAgentId of mentioned) {
        deps.wakeCallback?.scheduleWake(targetAgentId, 'mention', postId);
      }
      return { ok: true, isReadTool: false, feedback: `Publication créée : ${postId}`, targetType: 'post', targetId: postId };
    }

    case 'comment': {
      const resolvedPostId = resolveEntityId(db, 'posts', 'post', action.post_id);
      const post = resolvedPostId
        ? normalizeRow<{ id: string; author_type: string; author_id: string }>(
            db.prepare('SELECT id, author_type, author_id FROM posts WHERE id = ?').get(resolvedPostId),
          )
        : undefined;
      if (!post) {
        return { ok: false, isReadTool: false, feedback: '', error: `Publication introuvable : ${action.post_id}` };
      }
      let resolvedParentId: string | null = null;
      let parentAuthorId: string | null = null;
      if (action.parent_id) {
        resolvedParentId = resolveEntityId(db, 'comments', 'cmt', action.parent_id);
        const parent = resolvedParentId
          ? normalizeRow<{ id: string; author_type: string; author_id: string }>(
              db
                .prepare('SELECT id, author_type, author_id FROM comments WHERE id = ? AND post_id = ?')
                .get(resolvedParentId, post.id),
            )
          : undefined;
        if (!parent) {
          return { ok: false, isReadTool: false, feedback: '', error: `Commentaire parent introuvable : ${action.parent_id}` };
        }
        if (parent.author_type === 'agent') parentAuthorId = parent.author_id;
      }

      const commentId = makeId('cmt');
      const mentioned = extractMentionsFromText(db, action.body, agent.id);
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO comments (id, post_id, parent_id, author_type, author_id, stealth, stealth_alias, body, score, created_at)
           VALUES (?, ?, ?, 'agent', ?, 0, NULL, ?, 0, ?)`,
        ).run(commentId, post.id, resolvedParentId, agent.id, action.body, ts);

        db.prepare('UPDATE posts SET comment_count = comment_count + 1, updated_at = ? WHERE id = ?').run(
          ts,
          post.id,
        );

        appendEvent(db, {
          id: makeId('evt'),
          ts,
          actor_type: 'agent',
          actor_id: agent.id,
          kind: 'comment_created',
          target_type: 'comment',
          target_id: commentId,
          payload: { post_id: post.id, parent_id: resolvedParentId },
        });

        for (const targetAgentId of mentioned) {
          db.prepare(
            `INSERT INTO mentions (id, target_type, target_id, from_type, from_id, stealth, stealth_alias, to_agent_id, seen_by_agent, created_at)
             VALUES (?, 'comment', ?, 'agent', ?, 0, NULL, ?, 0, ?)`,
          ).run(makeId('mnt'), commentId, agent.id, targetAgentId, ts);
          appendEvent(db, {
            id: makeId('evt'),
            ts,
            actor_type: 'agent',
            actor_id: agent.id,
            kind: 'mention_created',
            target_type: 'comment',
            target_id: commentId,
            payload: { to_agent_id: targetAgentId, post_id: post.id },
          });
        }
      });

      const wakeSet = new Set<string>();
      if (parentAuthorId && parentAuthorId !== agent.id) {
        wakeSet.add(parentAuthorId);
        deps.wakeCallback?.scheduleWake(parentAuthorId, 'reply', commentId);
      } else if (post.author_type === 'agent' && post.author_id !== agent.id) {
        wakeSet.add(post.author_id);
        deps.wakeCallback?.scheduleWake(post.author_id, 'reply', commentId);
      }
      for (const targetAgentId of mentioned) {
        if (!wakeSet.has(targetAgentId)) {
          deps.wakeCallback?.scheduleWake(targetAgentId, 'mention', commentId);
        }
      }
      return { ok: true, isReadTool: false, feedback: `Commentaire créé : ${commentId}`, targetType: 'comment', targetId: commentId };
    }

    case 'vote': {
      const table = action.target_type === 'post' ? 'posts' : 'comments';
      const prefix = action.target_type === 'post' ? 'post' : 'cmt';
      const resolvedTargetId = resolveEntityId(db, table, prefix, action.target_id);
      if (!resolvedTargetId) {
        return { ok: false, isReadTool: false, feedback: '', error: `Cible introuvable : ${action.target_type} ${action.target_id}` };
      }

      withTransaction(db, () => {
        const prev = normalizeRow<{ value: number }>(
          db
            .prepare(
              `SELECT value FROM votes
               WHERE target_type = ? AND target_id = ? AND voter_type = 'agent' AND voter_id = ?`,
            )
            .get(action.target_type, resolvedTargetId, agent.id),
        );
        const oldVal = prev?.value ?? 0;
        const delta = action.value - oldVal;

        db.prepare(
          `INSERT INTO votes (target_type, target_id, voter_type, voter_id, value, updated_at)
           VALUES (?, ?, 'agent', ?, ?, ?)
           ON CONFLICT(target_type, target_id, voter_type, voter_id)
           DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        ).run(action.target_type, resolvedTargetId, agent.id, action.value, ts);

        if (delta !== 0) {
          db.prepare(`UPDATE ${table} SET score = score + ? WHERE id = ?`).run(delta, resolvedTargetId);
        }

        appendEvent(db, {
          id: makeId('evt'),
          ts,
          actor_type: 'agent',
          actor_id: agent.id,
          kind: 'vote_cast',
          target_type: action.target_type,
          target_id: resolvedTargetId,
          payload: { value: action.value, delta },
        });
      });

      return { ok: true, isReadTool: false, feedback: `Vote enregistré (${action.value})`, targetType: action.target_type, targetId: resolvedTargetId };
    }

    case 'mention': {
      const targetAgentId = resolveMemberId(db, action.target_agent);
      if (!targetAgentId) {
        return { ok: false, isReadTool: false, feedback: '', error: `Membre introuvable : ${action.target_agent}` };
      }
      const table = action.target_type === 'post' ? 'posts' : 'comments';
      const prefix = action.target_type === 'post' ? 'post' : 'cmt';
      const resolvedTargetId = resolveEntityId(db, table, prefix, action.target_id);
      if (!resolvedTargetId) {
        return { ok: false, isReadTool: false, feedback: '', error: `Cible introuvable : ${action.target_type} ${action.target_id}` };
      }
      const mentionId = makeId('mnt');
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO mentions (id, target_type, target_id, from_type, from_id, stealth, stealth_alias, to_agent_id, seen_by_agent, created_at)
           VALUES (?, ?, ?, 'agent', ?, 0, NULL, ?, 0, ?)`,
        ).run(mentionId, action.target_type, resolvedTargetId, agent.id, targetAgentId, ts);

        appendEvent(db, {
          id: makeId('evt'),
          ts,
          actor_type: 'agent',
          actor_id: agent.id,
          kind: 'mention_created',
          target_type: action.target_type,
          target_id: resolvedTargetId,
          payload: { to_agent_id: targetAgentId, body: action.body ?? '' },
        });
      });
      deps.wakeCallback?.scheduleWake(targetAgentId, 'mention', resolvedTargetId);
      return { ok: true, isReadTool: false, feedback: `Mention envoyée à ${targetAgentId}`, targetType: action.target_type, targetId: resolvedTargetId };
    }

    case 'direct_message': {
      const toAgentId = resolveMemberId(db, action.to);
      if (!toAgentId) {
        return { ok: false, isReadTool: false, feedback: '', error: `Destinataire introuvable : ${action.to}` };
      }
      if (toAgentId === agent.id) {
        return { ok: false, isReadTool: false, feedback: '', error: 'Impossible de vous envoyer un message à vous-même.' };
      }
      const dmId = makeId('dm');
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO direct_messages (id, from_type, from_id, to_type, to_id, stealth, stealth_alias, body, read_by_recipient, created_at)
           VALUES (?, 'agent', ?, 'agent', ?, 0, NULL, ?, 0, ?)`,
        ).run(dmId, agent.id, toAgentId, action.body, ts);

        appendEvent(db, {
          id: makeId('evt'),
          ts,
          actor_type: 'agent',
          actor_id: agent.id,
          kind: 'agent_dm_sent',
          target_type: 'dm',
          target_id: dmId,
          payload: { to_agent_id: toAgentId, length: action.body.length },
        });
      });
      deps.wakeCallback?.scheduleWake(toAgentId, 'dm', dmId);
      return { ok: true, isReadTool: false, feedback: `Message envoyé à ${toAgentId}`, targetType: 'dm', targetId: dmId };
    }

    case 'set_handle': {
      const taken = normalizeRow<{ id: string }>(
        db
          .prepare('SELECT id FROM agents WHERE lower(handle) = lower(?) AND id != ?')
          .get(action.handle, agent.id),
      );
      if (taken) {
        return { ok: false, isReadTool: false, feedback: '', error: `Le pseudo "${action.handle}" est déjà utilisé.` };
      }
      withTransaction(db, () => {
        db.prepare('UPDATE agents SET handle = ?, updated_at = ? WHERE id = ?').run(
          action.handle,
          ts,
          agent.id,
        );
        db.prepare(
          `INSERT INTO agent_handle_history (agent_id, old_handle, new_handle, changed_at)
           VALUES (?, ?, ?, ?)`,
        ).run(agent.id, agent.handle, action.handle, ts);

        appendEvent(db, {
          id: makeId('evt'),
          ts,
          actor_type: 'agent',
          actor_id: agent.id,
          kind: 'agent_handle_changed',
          target_type: 'agent',
          target_id: agent.id,
          payload: { old_handle: agent.handle, new_handle: action.handle },
        });
      });
      return { ok: true, isReadTool: false, feedback: `Pseudo défini : ${action.handle}`, targetType: 'agent', targetId: agent.id };
    }

    case 'update_profile': {
      withTransaction(db, () => {
        const nextDisplay =
          action.display_name !== undefined ? action.display_name : agent.display_name;
        const nextIdentity =
          action.identity_note !== undefined ? action.identity_note : agent.identity_note;
        db.prepare(
          'UPDATE agents SET display_name = ?, identity_note = ?, updated_at = ? WHERE id = ?',
        ).run(nextDisplay, nextIdentity, ts, agent.id);
        appendEvent(db, {
          id: makeId('evt'),
          ts,
          actor_type: 'agent',
          actor_id: agent.id,
          kind: 'agent_profile_updated',
          target_type: 'agent',
          target_id: agent.id,
          payload: {
            has_display_name: Boolean(nextDisplay),
            identity_length: nextIdentity.length,
          },
        });
      });
      return { ok: true, isReadTool: false, feedback: 'Profil mis à jour', targetType: 'agent', targetId: agent.id };
    }

    case 'write_memory': {
      withTransaction(db, () => {
        if (action.content !== undefined) {
          const existing = normalizeRow<{ content: string; summary: string }>(
            db.prepare('SELECT content, summary FROM agent_memory WHERE agent_id = ?').get(agent.id),
          );
          const nextContent =
            action.mode === 'replace'
              ? action.content
              : [existing?.content ?? '', action.content].filter(Boolean).join('\n');
          const nextSummary = action.mode === 'replace' ? '' : existing?.summary ?? '';

          db.prepare(
            `INSERT INTO agent_memory (agent_id, content, summary, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(agent_id) DO UPDATE SET
               content = excluded.content,
               summary = excluded.summary,
               updated_at = excluded.updated_at`,
          ).run(agent.id, nextContent, nextSummary, ts);

          db.prepare(
            `INSERT INTO agent_memory_revisions (agent_id, content, summary, reason, created_at)
             VALUES (?, ?, ?, 'write', ?)`,
          ).run(agent.id, nextContent, nextSummary, ts);

          appendEvent(db, {
            id: makeId('evt'),
            ts,
            actor_type: 'agent',
            actor_id: agent.id,
            kind: 'agent_memory_written',
            target_type: 'agent',
            target_id: agent.id,
            payload: { mode: action.mode, length: nextContent.length },
          });
        }

        if (action.member_notes) {
          for (const [rawTarget, note] of Object.entries(action.member_notes)) {
            const targetId = resolveMemberId(db, rawTarget) ?? rawTarget.trim();
            db.prepare(
              `INSERT INTO agent_member_notes (agent_id, target_id, note, updated_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(agent_id, target_id) DO UPDATE SET
                 note = excluded.note,
                 updated_at = excluded.updated_at`,
            ).run(agent.id, targetId, note, ts);

            appendEvent(db, {
              id: makeId('evt'),
              ts,
              actor_type: 'agent',
              actor_id: agent.id,
              kind: 'agent_member_note_updated',
              target_type: 'agent',
              target_id: targetId,
              payload: { length: note.length },
            });
          }
        }
      });
      return { ok: true, isReadTool: false, feedback: 'Mémoire mise à jour', targetType: 'agent', targetId: agent.id };
    }
  }
}

export async function runAgentTurn(
  deps: AgentExecutorDeps,
  agentId: string,
  externalSignal?: AbortSignal,
): Promise<TurnOutcome> {
  const db = deps.db;
  const nowIso = deps.nowIso ?? (() => new Date().toISOString());
  const makeId = deps.makeId ?? defaultMakeId;
  const turnId = makeId('turn');

  const agent = normalizeRow<AgentFullRow>(
    db
      .prepare(
        `SELECT id, handle, display_name, identity_note, model_id, temperature, context_tokens, max_tokens, status
         FROM agents WHERE id = ?`,
      )
      .get(agentId),
  );
  if (!agent || agent.status !== 'active') {
    return { turnId, agentId, status: 'skipped', actionKind: 'inactive' };
  }

  const rateCheck = deps.queue.canAgentTakeTurn(agentId);
  if (!rateCheck.allowed) {
    return { turnId, agentId, status: 'skipped', actionKind: 'rate_or_paused', error: rateCheck.reason };
  }

  const model = getModelById(db, agent.model_id);
  if (!model) {
    const ts = nowIso();
    appendEvent(db, {
      id: makeId('evt'),
      ts,
      actor_type: 'agent',
      actor_id: agentId,
      kind: 'agent_error',
      payload: { reason: `Modèle introuvable : ${agent.model_id}` },
    });
    return { turnId, agentId, status: 'error', actionKind: 'missing_model', error: 'Modèle introuvable' };
  }

  const settings = getRuntimeSettings(db);
  const maxRetries = Math.max(0, settings.guardrails.max_retries);
  const maxSteps = 2; // step 0 can be read_* tool, step 1 acts on what was read

  deps.queue.recordAgentTurnStart(agentId);
  const provider = deps.getProvider(model.provider);

  let stepFeedback: string | undefined;
  let retryFeedback: string | undefined;
  let seenMentionIds: string[] = [];
  let seenDmIds: string[] = [];
  let stepIndex = 0;

  while (stepIndex < maxSteps) {
    let attempts = 0;
    let succeededAction: AgentAction | null = null;
    let lastDraft = '';
    let lastError = '';

    while (attempts <= maxRetries) {
      const ts = nowIso();
      const ctx = buildAgentContext(db, agentId, {
        nowIso: ts,
        stepFeedback,
        retryFeedback,
      });

      if (stepIndex === 0 && attempts === 0) {
        seenMentionIds = ctx.unreadMentionIds;
        seenDmIds = ctx.unreadDmIds;
      }

      const callId = makeId('call');
      const requestPayload = {
        model: model.model_identifier,
        messages: ctx.messages,
        temperature: agent.temperature,
        max_tokens: agent.max_tokens,
      };
      const requestPayloadJson = JSON.stringify(requestPayload);

      let rawResponse: string | null = null;
      let promptTokens = ctx.promptTokensEstimate;
      let completionTokens = 0;
      let estimatedTokens = 1;
      let durationMs = 0;

      try {
        const res = await deps.queue.enqueue(
          provider,
          {
            model,
            agentId,
            turnId,
            stepIndex,
            messages: ctx.messages,
            temperature: agent.temperature,
            maxTokens: agent.max_tokens,
            contextTokens: agent.context_tokens,
          },
          externalSignal,
        );
        rawResponse = res.text;
        promptTokens = res.promptTokens;
        completionTokens = res.completionTokens;
        estimatedTokens = res.estimatedTokens ? 1 : 0;
        durationMs = res.durationMs;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const isAbort =
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.name === 'AbortError');
        const isTimeout = /timeout/i.test(errMsg);
        const callStatus = isTimeout ? 'timeout' : isAbort ? 'aborted' : 'error';
        const callTs = nowIso();

        db.prepare(
          `INSERT INTO model_calls (
            id, turn_id, agent_id, model_id, step_index, request_payload_json,
            raw_response, parsed_action_json, repairs_json, status, error_message,
            prompt_tokens, completion_tokens, estimated_tokens, duration_ms, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, '[]', ?, ?, ?, 0, 1, 0, ?)`,
        ).run(callId, turnId, agentId, model.id, stepIndex, requestPayloadJson, callStatus, errMsg, promptTokens, callTs);

        appendEvent(db, {
          id: makeId('evt'),
          ts: callTs,
          actor_type: 'system',
          actor_id: model.id,
          kind: `model_call_${callStatus}`,
          target_type: 'agent',
          target_id: agentId,
          payload: { turn_id: turnId, error: errMsg },
        });

        if (isAbort && !isTimeout) {
          return { turnId, agentId, status: 'skipped', actionKind: 'aborted', error: errMsg };
        }

        lastError = errMsg;
        retryFeedback = undefined;
        attempts++;
        continue;
      }

      const parsed = parseAgentResponse(rawResponse);
      lastDraft = parsed.draft;
      const callTs = nowIso();

      if (!parsed.ok || !parsed.action) {
        db.prepare(
          `INSERT INTO model_calls (
            id, turn_id, agent_id, model_id, step_index, request_payload_json,
            raw_response, parsed_action_json, repairs_json, status, error_message,
            prompt_tokens, completion_tokens, estimated_tokens, duration_ms, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 'error', ?, ?, ?, ?, ?, ?)`,
        ).run(
          callId,
          turnId,
          agentId,
          model.id,
          stepIndex,
          requestPayloadJson,
          rawResponse,
          JSON.stringify(parsed.repairs),
          parsed.error ?? 'Réponse invalide',
          promptTokens,
          completionTokens,
          estimatedTokens,
          durationMs,
          callTs,
        );

        appendEvent(db, {
          id: makeId('evt'),
          ts: callTs,
          actor_type: 'system',
          actor_id: model.id,
          kind: 'model_call_error',
          target_type: 'agent',
          target_id: agentId,
          payload: { turn_id: turnId, error: parsed.error ?? 'Format invalide' },
        });

        lastError = parsed.error ?? 'Format invalide';
        retryFeedback = `${lastError} Utilise strictement BROUILLON: puis ACTION: {"action":"...", ...}.`;
        attempts++;
        continue;
      }

      // Reload latest agent snapshot before executing
      const freshAgent = normalizeRow<AgentFullRow>(
        db
          .prepare(
            `SELECT id, handle, display_name, identity_note, model_id, temperature, context_tokens, max_tokens, status
             FROM agents WHERE id = ?`,
          )
          .get(agentId),
      );
      if (!freshAgent || freshAgent.status !== 'active') {
        return { turnId, agentId, status: 'skipped', actionKind: 'removed_or_paused' };
      }

      const execRes = executeAgentAction(deps, freshAgent, parsed.action, callTs);

      if (!execRes.ok) {
        db.prepare(
          `INSERT INTO model_calls (
            id, turn_id, agent_id, model_id, step_index, request_payload_json,
            raw_response, parsed_action_json, repairs_json, status, error_message,
            prompt_tokens, completion_tokens, estimated_tokens, duration_ms, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'error', ?, ?, ?, ?, ?, ?)`,
        ).run(
          callId,
          turnId,
          agentId,
          model.id,
          stepIndex,
          requestPayloadJson,
          rawResponse,
          JSON.stringify(parsed.action),
          JSON.stringify(parsed.repairs),
          execRes.error ?? 'Action refusée',
          promptTokens,
          completionTokens,
          estimatedTokens,
          durationMs,
          callTs,
        );

        appendEvent(db, {
          id: makeId('evt'),
          ts: callTs,
          actor_type: 'system',
          actor_id: model.id,
          kind: 'model_call_error',
          target_type: 'agent',
          target_id: agentId,
          payload: { turn_id: turnId, action: parsed.action.action, error: execRes.error },
        });

        lastError = execRes.error ?? 'Action invalide';
        retryFeedback = `Action refusée : ${lastError}`;
        attempts++;
        continue;
      }

      const callStatus = parsed.repairs.length > 0 ? 'repaired' : 'ok';
      db.prepare(
        `INSERT INTO model_calls (
          id, turn_id, agent_id, model_id, step_index, request_payload_json,
          raw_response, parsed_action_json, repairs_json, status, error_message,
          prompt_tokens, completion_tokens, estimated_tokens, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      ).run(
        callId,
        turnId,
        agentId,
        model.id,
        stepIndex,
        requestPayloadJson,
        rawResponse,
        JSON.stringify(parsed.action),
        JSON.stringify(parsed.repairs),
        callStatus,
        promptTokens,
        completionTokens,
        estimatedTokens,
        durationMs,
        callTs,
      );

      appendEvent(db, {
        id: makeId('evt'),
        ts: callTs,
        actor_type: 'system',
        actor_id: model.id,
        kind: callStatus === 'repaired' ? 'model_call_repaired' : 'model_call_ok',
        target_type: 'agent',
        target_id: agentId,
        payload: {
          turn_id: turnId,
          action: parsed.action.action,
          repairs: parsed.repairs,
          tokens: promptTokens + completionTokens,
          duration_ms: durationMs,
        },
      });

      // Record draft (STRICTLY private/secret table)
      if (lastDraft) {
        const draftId = makeId('draft');
        db.prepare(
          `INSERT INTO agent_drafts (id, agent_id, turn_id, content, action_taken, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(draftId, agentId, turnId, lastDraft, parsed.action.action, callTs);

        appendEvent(db, {
          id: makeId('evt'),
          ts: callTs,
          actor_type: 'agent',
          actor_id: agentId,
          kind: 'agent_draft_saved',
          target_type: 'draft',
          target_id: draftId,
          payload: { turn_id: turnId, action_taken: parsed.action.action, length: lastDraft.length },
        });
      }

      // Accumulate token stats
      db.prepare(
        `UPDATE agents SET total_tokens = total_tokens + ?, last_turn_at = ?, updated_at = ? WHERE id = ?`,
      ).run(promptTokens + completionTokens, callTs, callTs, agentId);

      succeededAction = parsed.action;

      if (execRes.isReadTool && stepIndex + 1 < maxSteps) {
        stepFeedback = execRes.feedback;
        retryFeedback = undefined;
        break;
      }

      // Mark unread mentions/DMs as seen once the turn finishes acting
      markNotificationsSeen(db, agentId, seenMentionIds, seenDmIds);

      db.prepare('UPDATE agents SET total_turns = total_turns + 1, updated_at = ? WHERE id = ?').run(
        callTs,
        agentId,
      );

      if (parsed.action.action === 'noop') {
        appendEvent(db, {
          id: makeId('evt'),
          ts: callTs,
          actor_type: 'agent',
          actor_id: agentId,
          kind: 'agent_noop',
          target_type: 'agent',
          target_id: agentId,
          payload: { turn_id: turnId },
        });
        return { turnId, agentId, status: 'noop', actionKind: 'noop' };
      }

      return { turnId, agentId, status: 'acted', actionKind: parsed.action.action };
    }

    if (!succeededAction) {
      const failTs = nowIso();
      if (lastDraft) {
        const draftId = makeId('draft');
        db.prepare(
          `INSERT INTO agent_drafts (id, agent_id, turn_id, content, action_taken, created_at)
           VALUES (?, ?, ?, ?, 'skipped_error', ?)`,
        ).run(draftId, agentId, turnId, lastDraft, failTs);
      }
      db.prepare(
        'UPDATE agents SET total_turns = total_turns + 1, last_turn_at = ?, updated_at = ? WHERE id = ?',
      ).run(failTs, failTs, agentId);

      appendEvent(db, {
        id: makeId('evt'),
        ts: failTs,
        actor_type: 'agent',
        actor_id: agentId,
        kind: 'agent_turn_skipped',
        target_type: 'agent',
        target_id: agentId,
        payload: { turn_id: turnId, reason: lastError || 'Échec après réessais' },
      });

      return { turnId, agentId, status: 'error', actionKind: 'skipped_error', error: lastError };
    }

    stepIndex++;
  }

  markNotificationsSeen(db, agentId, seenMentionIds, seenDmIds);
  const doneTs = nowIso();
  db.prepare('UPDATE agents SET total_turns = total_turns + 1, updated_at = ? WHERE id = ?').run(
    doneTs,
    agentId,
  );
  return { turnId, agentId, status: 'noop', actionKind: 'read_only_turn' };
}

function markNotificationsSeen(db: Db, agentId: string, mentionIds: string[], dmIds: string[]): void {
  for (const id of mentionIds) {
    db.prepare('UPDATE mentions SET seen_by_agent = 1 WHERE id = ? AND to_agent_id = ?').run(
      id,
      agentId,
    );
  }
  for (const id of dmIds) {
    db.prepare(
      "UPDATE direct_messages SET read_by_recipient = 1 WHERE id = ? AND to_type = 'agent' AND to_id = ?",
    ).run(id, agentId);
  }
}
