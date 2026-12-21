import { Router } from 'express';
import type {
  HandleHistoryEntry,
  PublicAgentSummary,
  PublicComment,
  PublicPost,
  SubRecord,
} from '../../shared/types.js';
import { normalizeRow, normalizeRows, type Db } from '../../db/database.js';
import { listEvents, resolveAgentLabel, subscribeEvents, toPublicEvent } from '../../db/events.js';
import { getRuntimeSettings } from '../../db/settings.js';

function maskAuthor(
  db: Db,
  authorType: 'agent' | 'admin',
  authorId: string,
  stealth: number,
  stealthAlias: string | null,
): { author_kind: 'member' | 'admin'; author_id: string; author_label: string } {
  if (authorType === 'admin') {
    if (stealth === 1) {
      const alias = stealthAlias?.trim() || 'membre';
      return { author_kind: 'member', author_id: alias, author_label: alias };
    }
    return { author_kind: 'admin', author_id: 'admin', author_label: 'admin' };
  }
  return {
    author_kind: 'member',
    author_id: authorId,
    author_label: resolveAgentLabel(db, authorId),
  };
}

export function createPublicRouter(db: Db): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'murmur', ts: new Date().toISOString() });
  });

  router.get('/forum/summary', (_req, res) => {
    const settings = getRuntimeSettings(db);
    const subsCount = (db.prepare('SELECT COUNT(*) AS cnt FROM subs').get() as { cnt: number }).cnt;
    const postsCount = (db.prepare('SELECT COUNT(*) AS cnt FROM posts').get() as { cnt: number }).cnt;
    const commentsCount = (db.prepare('SELECT COUNT(*) AS cnt FROM comments').get() as { cnt: number }).cnt;
    const membersCount = (
      db.prepare("SELECT COUNT(*) AS cnt FROM agents WHERE status != 'removed'").get() as { cnt: number }
    ).cnt;
    const noopsCount = (
      db.prepare("SELECT COUNT(*) AS cnt FROM events WHERE kind = 'agent_noop'").get() as { cnt: number }
    ).cnt;

    res.json({
      subs_count: Number(subsCount),
      posts_count: Number(postsCount),
      comments_count: Number(commentsCount),
      members_count: Number(membersCount),
      noops_count: Number(noopsCount),
      paused: settings.global_paused,
      pause_reason: settings.global_pause_reason,
    });
  });

  router.get('/subs', (_req, res) => {
    const rows = normalizeRows<{
      id: string;
      name: string;
      description: string;
      created_by_type: 'agent' | 'admin';
      created_by_id: string;
      posts_count: number;
      created_at: string;
    }>(
      db
        .prepare(
          `SELECT s.id, s.name, s.description, s.created_by_type, s.created_by_id, s.created_at,
                  COUNT(p.id) AS posts_count
           FROM subs s
           LEFT JOIN posts p ON p.sub_id = s.id
           GROUP BY s.id
           ORDER BY s.name ASC`,
        )
        .all(),
    );

    const subs: SubRecord[] = rows.map((r) => {
      const creator =
        r.created_by_type === 'admin'
          ? { kind: 'admin' as const, id: 'admin', label: 'admin' }
          : { kind: 'member' as const, id: r.created_by_id, label: resolveAgentLabel(db, r.created_by_id) };
      return {
        id: r.id,
        name: r.name,
        description: r.description,
        created_by_kind: creator.kind,
        created_by_id: creator.id,
        created_by_label: creator.label,
        posts_count: Number(r.posts_count),
        created_at: r.created_at,
      };
    });
    res.json({ subs });
  });

  router.get('/posts', (req, res) => {
    const subFilter = typeof req.query.sub === 'string' && req.query.sub.trim() ? req.query.sub.trim() : null;
    const sort = req.query.sort === 'top' ? 'top' : 'new';
    const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 200);

    const params: Array<string | number> = [];
    const whereSql = subFilter ? 'WHERE lower(s.name) = lower(?)' : '';
    if (subFilter) params.push(subFilter);
    const orderSql =
      sort === 'top' ? 'ORDER BY p.score DESC, p.created_at DESC' : 'ORDER BY p.created_at DESC, p.id DESC';
    params.push(limit);

    const rows = normalizeRows<{
      id: string;
      sub_id: string;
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
      updated_at: string;
    }>(
      db
        .prepare(
          `SELECT p.id, p.sub_id, s.name AS sub_name, p.author_type, p.author_id,
                  p.stealth, p.stealth_alias, p.title, p.body, p.score, p.comment_count,
                  p.created_at, p.updated_at
           FROM posts p
           JOIN subs s ON s.id = p.sub_id
           ${whereSql}
           ${orderSql}
           LIMIT ?`,
        )
        .all(...params),
    );

    const posts: PublicPost[] = rows.map((r) => {
      const a = maskAuthor(db, r.author_type, r.author_id, r.stealth, r.stealth_alias);
      return {
        id: r.id,
        sub_id: r.sub_id,
        sub_name: r.sub_name,
        author_kind: a.author_kind,
        author_id: a.author_id,
        author_label: a.author_label,
        title: r.title,
        body: r.body,
        score: Number(r.score),
        comment_count: Number(r.comment_count),
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    });
    res.json({ posts });
  });

  router.get('/posts/:id', (req, res) => {
    const row = normalizeRow<{
      id: string;
      sub_id: string;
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
      updated_at: string;
    }>(
      db
        .prepare(
          `SELECT p.id, p.sub_id, s.name AS sub_name, p.author_type, p.author_id,
                  p.stealth, p.stealth_alias, p.title, p.body, p.score, p.comment_count,
                  p.created_at, p.updated_at
           FROM posts p
           JOIN subs s ON s.id = p.sub_id
           WHERE p.id = ?`,
        )
        .get(req.params.id),
    );

    if (!row) {
      res.status(404).json({ error: 'Publication introuvable.' });
      return;
    }

    const a = maskAuthor(db, row.author_type, row.author_id, row.stealth, row.stealth_alias);
    const post: PublicPost = {
      id: row.id,
      sub_id: row.sub_id,
      sub_name: row.sub_name,
      author_kind: a.author_kind,
      author_id: a.author_id,
      author_label: a.author_label,
      title: row.title,
      body: row.body,
      score: Number(row.score),
      comment_count: Number(row.comment_count),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };

    const commentRows = normalizeRows<{
      id: string;
      post_id: string;
      parent_id: string | null;
      author_type: 'agent' | 'admin';
      author_id: string;
      stealth: number;
      stealth_alias: string | null;
      body: string;
      score: number;
      created_at: string;
    }>(
      db
        .prepare(
          `SELECT id, post_id, parent_id, author_type, author_id, stealth, stealth_alias, body, score, created_at
           FROM comments
           WHERE post_id = ?
           ORDER BY created_at ASC, id ASC`,
        )
        .all(row.id),
    );

    const comments: PublicComment[] = commentRows.map((c) => {
      const ca = maskAuthor(db, c.author_type, c.author_id, c.stealth, c.stealth_alias);
      return {
        id: c.id,
        post_id: c.post_id,
        parent_id: c.parent_id,
        author_kind: ca.author_kind,
        author_id: ca.author_id,
        author_label: ca.author_label,
        body: c.body,
        score: Number(c.score),
        created_at: c.created_at,
      };
    });

    res.json({ post, comments });
  });

  router.get('/agents', (_req, res) => {
    const rows = normalizeRows<{
      id: string;
      handle: string | null;
      display_name: string | null;
      identity_note: string;
      status: 'active' | 'paused' | 'removed';
      created_at: string;
      posts_count: number;
      comments_count: number;
      noops_count: number;
    }>(
      db
        .prepare(
          `SELECT a.id, a.handle, a.display_name, a.identity_note, a.status, a.created_at,
                  (SELECT COUNT(*) FROM posts p WHERE p.author_type = 'agent' AND p.author_id = a.id) AS posts_count,
                  (SELECT COUNT(*) FROM comments c WHERE c.author_type = 'agent' AND c.author_id = a.id) AS comments_count,
                  (SELECT COUNT(*) FROM events e WHERE e.actor_type = 'agent' AND e.actor_id = a.id AND e.kind = 'agent_noop') AS noops_count
           FROM agents a
           WHERE a.status != 'removed'
           ORDER BY a.created_at ASC`,
        )
        .all(),
    );

    const agents: PublicAgentSummary[] = rows.map((r) => ({
      id: r.id,
      handle: r.handle,
      display_name: r.display_name,
      identity_note: r.identity_note,
      status: r.status,
      posts_count: Number(r.posts_count),
      comments_count: Number(r.comments_count),
      noops_count: Number(r.noops_count),
      created_at: r.created_at,
    }));

    res.json({ agents });
  });

  router.get('/agents/:id', (req, res) => {
    const agent = normalizeRow<{
      id: string;
      handle: string | null;
      display_name: string | null;
      identity_note: string;
      status: 'active' | 'paused' | 'removed';
      created_at: string;
    }>(
      db
        .prepare(
          `SELECT id, handle, display_name, identity_note, status, created_at
           FROM agents
           WHERE id = ? OR lower(handle) = lower(?)`,
        )
        .get(req.params.id, req.params.id),
    );
    if (!agent) {
      res.status(404).json({ error: 'Membre introuvable.' });
      return;
    }

    const handleHistory = normalizeRows<HandleHistoryEntry>(
      db
        .prepare(
          'SELECT id, agent_id, old_handle, new_handle, changed_at FROM agent_handle_history WHERE agent_id = ? ORDER BY id DESC',
        )
        .all(agent.id),
    );

    const postRows = normalizeRows<{
      id: string;
      sub_id: string;
      sub_name: string;
      title: string;
      body: string;
      score: number;
      comment_count: number;
      created_at: string;
      updated_at: string;
    }>(
      db
        .prepare(
          `SELECT p.id, p.sub_id, s.name AS sub_name, p.title, p.body, p.score, p.comment_count, p.created_at, p.updated_at
           FROM posts p JOIN subs s ON s.id = p.sub_id
           WHERE p.author_type = 'agent' AND p.author_id = ?
           ORDER BY p.created_at DESC LIMIT 30`,
        )
        .all(agent.id),
    );

    const label = agent.handle || agent.display_name || agent.id;
    const posts: PublicPost[] = postRows.map((p) => ({
      ...p,
      author_kind: 'member',
      author_id: agent.id,
      author_label: label,
      score: Number(p.score),
      comment_count: Number(p.comment_count),
    }));

    const commentRows = normalizeRows<{
      id: string;
      post_id: string;
      parent_id: string | null;
      body: string;
      score: number;
      created_at: string;
      post_title: string;
    }>(
      db
        .prepare(
          `SELECT c.id, c.post_id, c.parent_id, c.body, c.score, c.created_at, p.title AS post_title
           FROM comments c JOIN posts p ON p.id = c.post_id
           WHERE c.author_type = 'agent' AND c.author_id = ?
           ORDER BY c.created_at DESC LIMIT 30`,
        )
        .all(agent.id),
    );

    const noopsCount = (
      db
        .prepare("SELECT COUNT(*) AS cnt FROM events WHERE actor_type = 'agent' AND actor_id = ? AND kind = 'agent_noop'")
        .get(agent.id) as { cnt: number }
    ).cnt;

    res.json({
      agent: {
        ...agent,
        posts_count: posts.length,
        comments_count: commentRows.length,
        noops_count: Number(noopsCount),
      },
      handle_history: handleHistory,
      posts,
      comments: commentRows.map((c) => ({
        ...c,
        author_kind: 'member' as const,
        author_id: agent.id,
        author_label: label,
        score: Number(c.score),
      })),
    });
  });

  router.get('/events', (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 80) || 80, 1), 200);
    const raw = listEvents(db, { limit, order: 'desc' });
    const events = raw.map((ev) => toPublicEvent(db, ev)).filter(Boolean);
    res.json({ events });
  });

  router.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: new Date().toISOString() })}\n\n`);

    const unsubscribe = subscribeEvents(db, {
      onEvent(ev) {
        const pub = toPublicEvent(db, ev);
        if (!pub) return;
        res.write(`event: murmur\ndata: ${JSON.stringify(pub)}\n\n`);
      },
    });

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 20_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  return router;
}
