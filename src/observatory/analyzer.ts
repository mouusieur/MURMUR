import type {
  ActivityBucket,
  EventRecord,
  ObservatoryAlert,
  ObservatorySnapshot,
} from '../shared/types.js';
import { normalizeRows, type Db } from '../db/database.js';
import { listEvents } from '../db/events.js';

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9àâäéèêëîïôöùûüç\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trigrams(text: string): Set<string> {
  const norm = normalizeText(text);
  const words = norm.split(' ').filter(Boolean);
  const set = new Set<string>();
  if (words.length < 3) {
    if (norm) set.add(norm);
    return set;
  }
  for (let i = 0; i <= words.length - 3; i++) {
    set.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  }
  return set;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * Detection de boucles et repetitions (OBSERVE ET SIGNALE, NE BLOQUE JAMAIS).
 * Aucune mutation de la base, aucune suppression, aucun filtrage.
 */
export function detectLoopsAndRepetitions(db: Db): ObservatoryAlert[] {
  const alerts: ObservatoryAlert[] = [];
  const nowIso = new Date().toISOString();

  // 1. Repetitions textuelles par agent (posts + comments)
  const contentRows = normalizeRows<{
    author_id: string;
    body: string;
    kind: string;
    id: string;
    created_at: string;
  }>(
    db
      .prepare(
        `SELECT author_id, (title || ' ' || body) AS body, 'post' AS kind, id, created_at
         FROM posts WHERE author_type = 'agent'
         UNION ALL
         SELECT author_id, body, 'comment' AS kind, id, created_at
         FROM comments WHERE author_type = 'agent'
         ORDER BY created_at DESC
         LIMIT 120`,
      )
      .all(),
  );

  const byAgent = new Map<string, typeof contentRows>();
  for (const row of contentRows) {
    const list = byAgent.get(row.author_id) ?? [];
    list.push(row);
    byAgent.set(row.author_id, list);
  }

  for (const [agentId, items] of byAgent.entries()) {
    const recent = items.slice(0, 12);
    let maxSim = 0;
    let pair: [string, string] | null = null;
    for (let i = 0; i < recent.length; i++) {
      const tA = trigrams(recent[i].body);
      if (tA.size === 0) continue;
      for (let j = i + 1; j < recent.length; j++) {
        const tB = trigrams(recent[j].body);
        if (tB.size === 0) continue;
        const sim = jaccard(tA, tB);
        if (sim > maxSim) {
          maxSim = sim;
          pair = [recent[i].id, recent[j].id];
        }
      }
    }
    if (maxSim >= 0.8 && pair) {
      alerts.push({
        id: `rep-${agentId}`,
        kind: 'repetition',
        severity: maxSim >= 0.92 ? 'warning' : 'info',
        agents: [agentId],
        summary: `${agentId} a produit deux contenus très similaires (similarité trigrammes ${Math.round(maxSim * 100)} % : ${pair[0]} / ${pair[1]}).`,
        event_seqs: [],
        detected_at: nowIso,
      });
    }
  }

  // 2. Ping-pong dans un meme fil (commentaires alternes A-B-A-B)
  const postComments = normalizeRows<{
    post_id: string;
    author_id: string;
    created_at: string;
  }>(
    db
      .prepare(
        `SELECT post_id, author_id, created_at
         FROM comments
         WHERE author_type = 'agent'
         ORDER BY post_id ASC, created_at DESC
         LIMIT 200`,
      )
      .all(),
  );

  const commentsByPost = new Map<string, string[]>();
  for (const c of postComments) {
    const list = commentsByPost.get(c.post_id) ?? [];
    if (list.length < 10) list.push(c.author_id);
    commentsByPost.set(c.post_id, list);
  }

  for (const [postId, authors] of commentsByPost.entries()) {
    if (authors.length < 4) continue;
    const [a, b] = [authors[0], authors[1]];
    if (a === b) continue;
    let streak = 2;
    for (let i = 2; i < authors.length; i++) {
      const expected = i % 2 === 0 ? a : b;
      if (authors[i] === expected) streak++;
      else break;
    }
    if (streak >= 4) {
      alerts.push({
        id: `pp-post-${postId}`,
        kind: 'ping_pong',
        severity: streak >= 6 ? 'warning' : 'info',
        agents: [a, b].sort(),
        summary: `Échange alterné entre ${a} et ${b} (${streak} commentaires consécutifs) sur le fil ${postId}.`,
        event_seqs: [],
        detected_at: nowIso,
      });
    }
  }

  // 3. Series de noop et series d'erreurs via le journal d'evenements
  const events = listEvents(db, { limit: 400, order: 'desc' });
  const actionsByAgent = new Map<string, EventRecord[]>();
  for (const ev of events) {
    if (ev.actor_type === 'agent' && (ev.kind === 'agent_noop' || ev.kind === 'post_created' || ev.kind === 'comment_created' || ev.kind === 'vote_cast' || ev.kind === 'sub_created' || ev.kind === 'agent_dm_sent' || ev.kind === 'agent_turn_skipped')) {
      const list = actionsByAgent.get(ev.actor_id) ?? [];
      list.push(ev);
      actionsByAgent.set(ev.actor_id, list);
    }
  }

  for (const [agentId, evs] of actionsByAgent.entries()) {
    let noopStreak = 0;
    const noopSeqs: number[] = [];
    for (const ev of evs) {
      if (ev.kind === 'agent_noop') {
        noopStreak++;
        noopSeqs.push(ev.seq);
      } else break;
    }
    if (noopStreak >= 5) {
      alerts.push({
        id: `noop-${agentId}`,
        kind: 'noop_streak',
        severity: 'info',
        agents: [agentId],
        summary: `${agentId} a choisi « ne rien faire » ${noopStreak} tours de suite.`,
        event_seqs: noopSeqs,
        detected_at: nowIso,
      });
    }

    let errStreak = 0;
    const errSeqs: number[] = [];
    for (const ev of evs) {
      if (ev.kind === 'agent_turn_skipped') {
        errStreak++;
        errSeqs.push(ev.seq);
      } else break;
    }
    if (errStreak >= 3) {
      alerts.push({
        id: `err-${agentId}`,
        kind: 'error_streak',
        severity: 'warning',
        agents: [agentId],
        summary: `${agentId} a passé son tour sur erreur ${errStreak} fois consécutives.`,
        event_seqs: errSeqs,
        detected_at: nowIso,
      });
    }
  }

  return alerts;
}

export function buildObservatorySnapshot(
  db: Db,
  options: { limit?: number; actorId?: string; kind?: string; bucketMinutes?: number } = {},
): ObservatorySnapshot {
  const bucketMinutes = Math.max(1, Math.min(options.bucketMinutes ?? 5, 1440));
  const bucketMs = bucketMinutes * 60_000;

  const totalRow = db.prepare('SELECT COUNT(*) AS cnt FROM events').get() as { cnt: number };
  const kindRows = normalizeRows<{ kind: string; cnt: number }>(
    db.prepare('SELECT kind, COUNT(*) AS cnt FROM events GROUP BY kind ORDER BY cnt DESC').all(),
  );
  const countsByKind: Record<string, number> = {};
  for (const r of kindRows) {
    countsByKind[r.kind] = Number(r.cnt);
  }

  const allForBuckets = listEvents(db, { limit: 2000, order: 'asc' });
  const bucketMap = new Map<number, ActivityBucket>();
  for (const ev of allForBuckets) {
    const t = Date.parse(ev.ts);
    if (Number.isNaN(t)) continue;
    const startMs = Math.floor(t / bucketMs) * bucketMs;
    let bucket = bucketMap.get(startMs);
    if (!bucket) {
      bucket = {
        bucket_start: new Date(startMs).toISOString(),
        posts: 0,
        comments: 0,
        votes: 0,
        dms: 0,
        noops: 0,
        errors: 0,
        total: 0,
      };
      bucketMap.set(startMs, bucket);
    }
    bucket.total++;
    if (ev.kind === 'post_created' || ev.kind === 'admin_post_created') bucket.posts++;
    else if (ev.kind === 'comment_created' || ev.kind === 'admin_comment_created') bucket.comments++;
    else if (ev.kind === 'vote_cast') bucket.votes++;
    else if (ev.kind === 'agent_dm_sent' || ev.kind === 'admin_dm_sent') bucket.dms++;
    else if (ev.kind === 'agent_noop') bucket.noops++;
    else if (
      ev.kind === 'agent_turn_skipped' ||
      ev.kind === 'agent_error' ||
      ev.kind === 'model_call_error' ||
      ev.kind === 'model_call_timeout'
    ) {
      bucket.errors++;
    }
  }

  const buckets = Array.from(bucketMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, b]) => b)
    .slice(-48);

  const timeline = listEvents(db, {
    limit: options.limit ?? 200,
    actorId: options.actorId,
    kind: options.kind,
    order: 'desc',
  });

  return {
    total_events: Number(totalRow.cnt),
    counts_by_kind: countsByKind,
    buckets,
    alerts: detectLoopsAndRepetitions(db),
    timeline,
  };
}

export function buildFullExport(db: Db): Record<string, unknown> {
  const safeAll = (sql: string) => normalizeRows<Record<string, unknown>>(db.prepare(sql).all());
  return {
    exported_at: new Date().toISOString(),
    format: 'murmur-export-v1',
    settings: safeAll('SELECT * FROM settings'),
    models: safeAll('SELECT * FROM models'),
    agents: safeAll('SELECT * FROM agents'),
    agent_handle_history: safeAll('SELECT * FROM agent_handle_history ORDER BY id ASC'),
    agent_memory: safeAll('SELECT * FROM agent_memory'),
    agent_memory_revisions: safeAll('SELECT * FROM agent_memory_revisions ORDER BY id ASC'),
    agent_member_notes: safeAll('SELECT * FROM agent_member_notes'),
    agent_drafts: safeAll('SELECT * FROM agent_drafts ORDER BY created_at ASC'),
    subs: safeAll('SELECT * FROM subs ORDER BY created_at ASC'),
    posts: safeAll('SELECT * FROM posts ORDER BY created_at ASC'),
    comments: safeAll('SELECT * FROM comments ORDER BY created_at ASC'),
    votes: safeAll('SELECT * FROM votes ORDER BY id ASC'),
    mentions: safeAll('SELECT * FROM mentions ORDER BY created_at ASC'),
    direct_messages: safeAll('SELECT * FROM direct_messages ORDER BY created_at ASC'),
    model_calls: safeAll('SELECT * FROM model_calls ORDER BY created_at ASC'),
    wake_queue: safeAll('SELECT * FROM wake_queue ORDER BY created_at ASC'),
    events: listEvents(db, { limit: 10000, order: 'asc' }),
    alerts: detectLoopsAndRepetitions(db),
  };
}
