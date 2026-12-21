import crypto from 'node:crypto';
import type { EventRecord, PublicEventRecord } from '../shared/types.js';
import { normalizeRow, normalizeRows, type Db } from './database.js';

export interface AppendEventInput {
  id?: string;
  ts?: string;
  actor_type: 'agent' | 'admin' | 'system';
  actor_id: string;
  kind: string;
  target_type?: string | null;
  target_id?: string | null;
  stealth?: boolean;
  payload?: Record<string, unknown>;
}

/**
 * Evenements qui ne sortent JAMAIS sur le flux public ni dans la vue des agents.
 * Les lectures secretes admin ne passent PAS par cette table (zero ecriture, zero trace).
 */
export const PRIVATE_EVENT_KINDS = new Set<string>([
  'agent_draft_saved',
  'agent_memory_written',
  'agent_memory_compacted',
  'agent_member_note_updated',
  'agent_dm_sent',
  'admin_dm_sent',
  'model_call_ok',
  'model_call_repaired',
  'model_call_error',
  'model_call_timeout',
  'model_call_aborted',
  'admin_transparency_changed',
  'admin_disclose_flag_changed',
  'admin_environment_updated',
  'admin_guardrails_updated',
  'admin_model_registered',
  'admin_model_updated',
  'admin_manual_wake',
  'guardrail_triggered',
]);

export interface EventListener {
  onEvent(event: EventRecord): void;
}

const listenersByDb = new WeakMap<Db, Set<EventListener>>();

export function subscribeEvents(db: Db, listener: EventListener): () => void {
  let set = listenersByDb.get(db);
  if (!set) {
    set = new Set();
    listenersByDb.set(db, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

export function appendEvent(db: Db, input: AppendEventInput): EventRecord {
  const id = input.id ?? crypto.randomUUID();
  const ts = input.ts ?? new Date().toISOString();
  const payload = input.payload ?? {};
  const stealth = input.stealth ? 1 : 0;

  const result = db
    .prepare(
      `INSERT INTO events (id, ts, actor_type, actor_id, kind, target_type, target_id, stealth, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      ts,
      input.actor_type,
      input.actor_id,
      input.kind,
      input.target_type ?? null,
      input.target_id ?? null,
      stealth,
      JSON.stringify(payload),
    );

  const event: EventRecord = {
    seq: Number(result.lastInsertRowid),
    id,
    ts,
    actor_type: input.actor_type,
    actor_id: input.actor_id,
    kind: input.kind,
    target_type: input.target_type ?? null,
    target_id: input.target_id ?? null,
    stealth,
    payload,
  };

  const set = listenersByDb.get(db);
  if (set) {
    for (const listener of set) {
      try {
        listener.onEvent(event);
      } catch {
        // listener errors must never break writes
      }
    }
  }
  return event;
}

interface RawEventRow {
  seq: number;
  id: string;
  ts: string;
  actor_type: 'agent' | 'admin' | 'system';
  actor_id: string;
  kind: string;
  target_type: string | null;
  target_id: string | null;
  stealth: number;
  payload_json: string;
}

function hydrateEvent(row: RawEventRow): EventRecord {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch {
    payload = { raw: row.payload_json };
  }
  return {
    seq: row.seq,
    id: row.id,
    ts: row.ts,
    actor_type: row.actor_type,
    actor_id: row.actor_id,
    kind: row.kind,
    target_type: row.target_type,
    target_id: row.target_id,
    stealth: row.stealth,
    payload,
  };
}

export function listEvents(
  db: Db,
  options: {
    limit?: number;
    sinceSeq?: number;
    actorId?: string;
    kind?: string;
    order?: 'asc' | 'desc';
  } = {},
): EventRecord[] {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (options.sinceSeq !== undefined) {
    where.push('seq > ?');
    params.push(options.sinceSeq);
  }
  if (options.actorId) {
    where.push('actor_id = ?');
    params.push(options.actorId);
  }
  if (options.kind) {
    where.push('kind = ?');
    params.push(options.kind);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const dir = options.order === 'asc' ? 'ASC' : 'DESC';
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 10000);
  params.push(limit);

  const rows = normalizeRows<RawEventRow>(
    db
      .prepare(`SELECT * FROM events ${whereSql} ORDER BY seq ${dir} LIMIT ?`)
      .all(...params),
  );
  return rows.map(hydrateEvent);
}

export function resolveAgentLabel(db: Db, agentId: string): string {
  const row = normalizeRow<{ handle: string | null; display_name: string | null }>(
    db.prepare('SELECT handle, display_name FROM agents WHERE id = ?').get(agentId),
  );
  if (!row) return agentId;
  return row.handle || row.display_name || agentId;
}

/**
 * Redacte un evenement pour le flux public :
 * - retourne null pour les evenements internes/secrets
 * - masque l'identite admin quand stealth = 1
 */
export function toPublicEvent(db: Db, ev: EventRecord): PublicEventRecord | null {
  if (PRIVATE_EVENT_KINDS.has(ev.kind)) return null;

  if (ev.stealth === 1 && ev.actor_type === 'admin') {
    const alias =
      typeof ev.payload.stealth_alias === 'string' && ev.payload.stealth_alias.trim()
        ? ev.payload.stealth_alias.trim()
        : 'membre';
    const cleanPayload = { ...ev.payload };
    delete cleanPayload.stealth_alias;
    delete cleanPayload.stealth;
    delete cleanPayload.admin_note;
    return {
      seq: ev.seq,
      id: ev.id,
      ts: ev.ts,
      actor_kind: 'member',
      actor_id: alias,
      actor_label: alias,
      kind: ev.kind.replace(/^admin_/, 'agent_'),
      target_type: ev.target_type,
      target_id: ev.target_id,
      payload: cleanPayload,
    };
  }

  let actorKind: 'member' | 'admin' | 'system' = 'system';
  let actorLabel = ev.actor_id;
  if (ev.actor_type === 'agent') {
    actorKind = 'member';
    actorLabel = resolveAgentLabel(db, ev.actor_id);
  } else if (ev.actor_type === 'admin') {
    actorKind = 'admin';
    actorLabel = 'admin';
  } else {
    actorKind = 'system';
    actorLabel = 'système';
  }

  const safePayload = { ...ev.payload };
  delete safePayload.draft;
  delete safePayload.memory;
  delete safePayload.error_raw;
  delete safePayload.stealth;
  delete safePayload.stealth_alias;

  return {
    seq: ev.seq,
    id: ev.id,
    ts: ev.ts,
    actor_kind: actorKind,
    actor_id: ev.actor_id,
    actor_label: actorLabel,
    kind: ev.kind,
    target_type: ev.target_type,
    target_id: ev.target_id,
    payload: safePayload,
  };
}
