import crypto from 'node:crypto';
import { normalizeRow, normalizeRows, withTransaction, type Db } from '../db/database.js';
import { appendEvent } from '../db/events.js';
import { getRuntimeSettings, setSetting } from '../db/settings.js';
import type { InferenceQueue } from '../models/inferenceQueue.js';
import type { ModelProvider } from '../models/types.js';
import { runAgentTurn, type TurnOutcome } from './agentExecutor.js';

export interface SchedulerOptions {
  db: Db;
  queue: InferenceQueue;
  getProvider: (kind: 'local_openai' | 'fake') => ModelProvider;
  tickMs?: number;
  nowMs?: () => number;
  rand?: () => number;
  makeId?: (prefix?: string) => string;
}

export interface AddAgentInput {
  id?: string;
  model_id: string;
  temperature?: number;
  context_tokens?: number;
  max_tokens?: number;
  min_wake_ms?: number;
  max_wake_ms?: number;
  initial_delay_ms?: number;
}

function generateNeutralAgentId(db: Db): string {
  for (let i = 0; i < 20; i++) {
    const hex = crypto.randomBytes(1).toString('hex');
    const id = `agent-${hex}`;
    const exists = db.prepare('SELECT 1 FROM agents WHERE id = ?').get(id);
    if (!exists) return id;
  }
  return `agent-${crypto.randomBytes(3).toString('hex')}`;
}

export class AgentScheduler {
  private timer: NodeJS.Timeout | null = null;
  private runningAgents = new Set<string>();
  private tickMs: number;
  private nowMs: () => number;
  private rand: () => number;
  private makeId: (prefix?: string) => string;
  private stopped = false;

  constructor(private options: SchedulerOptions) {
    this.tickMs = options.tickMs ?? 500;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.rand = options.rand ?? Math.random;
    this.makeId = options.makeId ?? ((p) => (p ? `${p}-${crypto.randomUUID().slice(0, 8)}` : crypto.randomUUID()));
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  /**
   * Reprise propre apres redemarrage : remet les taches 'running' en 'pending'
   * et s'assure que chaque agent actif a un prochain reveil planifie.
   */
  recover(): void {
    const db = this.options.db;
    const ts = this.nowIso();

    db.prepare("UPDATE wake_queue SET status = 'pending' WHERE status = 'running'").run();

    const activeAgents = normalizeRows<{
      id: string;
      min_wake_ms: number;
      max_wake_ms: number;
    }>(db.prepare("SELECT id, min_wake_ms, max_wake_ms FROM agents WHERE status = 'active'").all());

    for (const agent of activeAgents) {
      const hasPending = db
        .prepare("SELECT 1 FROM wake_queue WHERE agent_id = ? AND status = 'pending' LIMIT 1")
        .get(agent.id);
      if (!hasPending) {
        this.scheduleTimerWake(agent.id, agent.min_wake_ms, agent.max_wake_ms);
      }
    }

    appendEvent(db, {
      id: this.makeId('evt'),
      ts,
      actor_type: 'system',
      actor_id: 'scheduler',
      kind: 'scheduler_recovered',
      payload: { active_agents: activeAgents.length },
    });
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.recover();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.options.queue.abortAll('Ordonnanceur arrêté');
  }

  addAgentHot(input: AddAgentInput): string {
    const db = this.options.db;
    const model = db.prepare('SELECT id FROM models WHERE id = ?').get(input.model_id);
    if (!model) {
      throw new Error(`Modèle introuvable : ${input.model_id}`);
    }

    const id = input.id?.trim() || generateNeutralAgentId(db);
    const temperature = Math.min(Math.max(input.temperature ?? 0.7, 0), 2);
    const contextTokens = Math.min(Math.max(Math.floor(input.context_tokens ?? 4096), 512), 131072);
    const maxTokens = Math.min(Math.max(Math.floor(input.max_tokens ?? 512), 64), Math.floor(contextTokens / 2));
    const minWakeMs = Math.max(250, Math.floor(input.min_wake_ms ?? 12000));
    const maxWakeMs = Math.max(minWakeMs, Math.floor(input.max_wake_ms ?? 30000));
    const ts = this.nowIso();

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO agents (
          id, handle, display_name, identity_note, model_id,
          temperature, context_tokens, max_tokens, status,
          min_wake_ms, max_wake_ms, next_wake_at,
          created_at, updated_at
        ) VALUES (?, NULL, NULL, '', ?, ?, ?, ?, 'active', ?, ?, NULL, ?, ?)`,
      ).run(id, input.model_id, temperature, contextTokens, maxTokens, minWakeMs, maxWakeMs, ts, ts);

      db.prepare(
        `INSERT INTO agent_memory (agent_id, content, summary, updated_at)
         VALUES (?, '', '', ?)`,
      ).run(id, ts);

      appendEvent(db, {
        id: this.makeId('evt'),
        ts,
        actor_type: 'admin',
        actor_id: 'admin',
        kind: 'agent_added',
        target_type: 'agent',
        target_id: id,
        payload: {
          model_id: input.model_id,
          temperature,
          context_tokens: contextTokens,
          max_tokens: maxTokens,
        },
      });
    });

    const delay = input.initial_delay_ms ?? Math.min(1500, minWakeMs);
    this.scheduleWakeAt(id, 'initial', null, this.nowMs() + delay);
    return id;
  }

  pauseAgent(agentId: string): void {
    const db = this.options.db;
    const ts = this.nowIso();
    const row = normalizeRow<{ status: string }>(
      db.prepare('SELECT status FROM agents WHERE id = ?').get(agentId),
    );
    if (!row || row.status === 'removed') throw new Error(`Agent introuvable : ${agentId}`);
    db.prepare("UPDATE agents SET status = 'paused', updated_at = ? WHERE id = ?").run(ts, agentId);
    appendEvent(db, {
      id: this.makeId('evt'),
      ts,
      actor_type: 'admin',
      actor_id: 'admin',
      kind: 'agent_paused',
      target_type: 'agent',
      target_id: agentId,
    });
  }

  resumeAgent(agentId: string): void {
    const db = this.options.db;
    const ts = this.nowIso();
    const row = normalizeRow<{ status: string; min_wake_ms: number; max_wake_ms: number }>(
      db.prepare('SELECT status, min_wake_ms, max_wake_ms FROM agents WHERE id = ?').get(agentId),
    );
    if (!row || row.status === 'removed') throw new Error(`Agent introuvable : ${agentId}`);
    db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ?").run(ts, agentId);
    appendEvent(db, {
      id: this.makeId('evt'),
      ts,
      actor_type: 'admin',
      actor_id: 'admin',
      kind: 'agent_resumed',
      target_type: 'agent',
      target_id: agentId,
    });
    this.scheduleWakeAt(agentId, 'initial', null, this.nowMs() + 500);
  }

  removeAgentHot(agentId: string): void {
    const db = this.options.db;
    const ts = this.nowIso();
    const row = normalizeRow<{ status: string }>(
      db.prepare('SELECT status FROM agents WHERE id = ?').get(agentId),
    );
    if (!row) throw new Error(`Agent introuvable : ${agentId}`);
    withTransaction(db, () => {
      db.prepare("UPDATE agents SET status = 'removed', next_wake_at = NULL, updated_at = ? WHERE id = ?").run(
        ts,
        agentId,
      );
      db.prepare(
        "UPDATE wake_queue SET status = 'cancelled' WHERE agent_id = ? AND status = 'pending'",
      ).run(agentId);
      appendEvent(db, {
        id: this.makeId('evt'),
        ts,
        actor_type: 'admin',
        actor_id: 'admin',
        kind: 'agent_removed',
        target_type: 'agent',
        target_id: agentId,
      });
    });
  }

  globalPause(reason = 'Pause globale demandée par l’admin'): void {
    const ts = this.nowIso();
    setSetting(this.options.db, 'global_paused', true, ts);
    setSetting(this.options.db, 'global_pause_reason', reason, ts);
    this.options.queue.abortAll(reason);
    appendEvent(this.options.db, {
      id: this.makeId('evt'),
      ts,
      actor_type: 'admin',
      actor_id: 'admin',
      kind: 'global_paused',
      payload: { reason },
    });
  }

  globalStop(): void {
    const ts = this.nowIso();
    const reason = 'ARRÊT GLOBAL D’URGENCE activé par l’admin';
    setSetting(this.options.db, 'global_paused', true, ts);
    setSetting(this.options.db, 'global_pause_reason', reason, ts);
    this.options.queue.abortAll(reason);
    this.options.db
      .prepare("UPDATE wake_queue SET status = 'cancelled' WHERE status IN ('pending', 'running')")
      .run();
    appendEvent(this.options.db, {
      id: this.makeId('evt'),
      ts,
      actor_type: 'admin',
      actor_id: 'admin',
      kind: 'global_stop',
      payload: { reason },
    });
  }

  globalResume(): void {
    const ts = this.nowIso();
    setSetting(this.options.db, 'global_paused', false, ts);
    setSetting(this.options.db, 'global_pause_reason', null, ts);
    appendEvent(this.options.db, {
      id: this.makeId('evt'),
      ts,
      actor_type: 'admin',
      actor_id: 'admin',
      kind: 'global_resumed',
    });
    const actives = normalizeRows<{ id: string; min_wake_ms: number; max_wake_ms: number }>(
      this.options.db
        .prepare("SELECT id, min_wake_ms, max_wake_ms FROM agents WHERE status = 'active'")
        .all(),
    );
    for (const a of actives) {
      const hasPending = this.options.db
        .prepare("SELECT 1 FROM wake_queue WHERE agent_id = ? AND status = 'pending' LIMIT 1")
        .get(a.id);
      if (!hasPending) {
        this.scheduleWakeAt(a.id, 'timer', null, this.nowMs() + 500 + Math.floor(this.rand() * 1500));
      }
    }
  }

  scheduleWake(agentId: string, reason: 'mention' | 'reply' | 'dm', refId: string): void {
    const agent = normalizeRow<{ status: string }>(
      this.options.db.prepare('SELECT status FROM agents WHERE id = ?').get(agentId),
    );
    if (!agent || agent.status !== 'active') return;
    // Slight reactive delay so event triggers look natural and avoid tight spin
    this.scheduleWakeAt(agentId, reason, refId, this.nowMs() + 800);
  }

  scheduleManualWake(agentId: string): void {
    const ts = this.nowIso();
    appendEvent(this.options.db, {
      id: this.makeId('evt'),
      ts,
      actor_type: 'admin',
      actor_id: 'admin',
      kind: 'admin_manual_wake',
      target_type: 'agent',
      target_id: agentId,
    });
    this.scheduleWakeAt(agentId, 'manual', null, this.nowMs());
  }

  private scheduleTimerWake(agentId: string, minMs: number, maxMs: number): void {
    const span = Math.max(0, maxMs - minMs);
    const delay = minMs + Math.floor(this.rand() * span);
    this.scheduleWakeAt(agentId, 'timer', null, this.nowMs() + delay);
  }

  private scheduleWakeAt(
    agentId: string,
    reason: 'initial' | 'timer' | 'mention' | 'reply' | 'dm' | 'manual',
    refId: string | null,
    runAtMs: number,
  ): void {
    const db = this.options.db;
    const runAtIso = new Date(runAtMs).toISOString();
    const ts = this.nowIso();

    db.prepare(
      `INSERT INTO wake_queue (id, agent_id, reason, ref_id, run_at, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(this.makeId('wake'), agentId, reason, refId, runAtIso, ts);

    db.prepare(
      `UPDATE agents
       SET next_wake_at = CASE
         WHEN next_wake_at IS NULL OR next_wake_at > ? THEN ?
         ELSE next_wake_at
       END,
       updated_at = ?
       WHERE id = ?`,
    ).run(runAtIso, runAtIso, ts, agentId);
  }

  async tick(): Promise<TurnOutcome[]> {
    if (this.stopped) return [];
    const settings = getRuntimeSettings(this.options.db);
    if (settings.global_paused) return [];

    const nowIso = this.nowIso();
    const db = this.options.db;

    const dueRows = normalizeRows<{
      id: string;
      agent_id: string;
      reason: string;
      run_at: string;
    }>(
      db
        .prepare(
          `SELECT w.id, w.agent_id, w.reason, w.run_at
           FROM wake_queue w
           JOIN agents a ON a.id = w.agent_id
           WHERE w.status = 'pending' AND w.run_at <= ? AND a.status = 'active'
           ORDER BY w.run_at ASC
           LIMIT 10`,
        )
        .all(nowIso),
    );

    const outcomes: Promise<TurnOutcome>[] = [];

    for (const row of dueRows) {
      if (this.runningAgents.has(row.agent_id)) continue;

      this.runningAgents.add(row.agent_id);
      // Coalesce any other overdue wakes for the same agent into this single wake
      db.prepare(
        `UPDATE wake_queue SET status = 'done'
         WHERE agent_id = ? AND status = 'pending' AND run_at <= ? AND id != ?`,
      ).run(row.agent_id, nowIso, row.id);
      db.prepare("UPDATE wake_queue SET status = 'running' WHERE id = ?").run(row.id);

      const p = runAgentTurn(
        {
          db,
          queue: this.options.queue,
          getProvider: this.options.getProvider,
          wakeCallback: this,
          nowIso: () => this.nowIso(),
          makeId: this.makeId,
        },
        row.agent_id,
      )
        .finally(() => {
          this.runningAgents.delete(row.agent_id);
          db.prepare("UPDATE wake_queue SET status = 'done' WHERE id = ?").run(row.id);

          const agent = normalizeRow<{
            status: string;
            min_wake_ms: number;
            max_wake_ms: number;
          }>(
            db
              .prepare('SELECT status, min_wake_ms, max_wake_ms FROM agents WHERE id = ?')
              .get(row.agent_id),
          );
          if (agent && agent.status === 'active') {
            const hasPending = db
              .prepare(
                "SELECT 1 FROM wake_queue WHERE agent_id = ? AND status = 'pending' LIMIT 1",
              )
              .get(row.agent_id);
            if (!hasPending) {
              this.scheduleTimerWake(row.agent_id, agent.min_wake_ms, agent.max_wake_ms);
            }
            const nextRow = normalizeRow<{ next_at: string | null }>(
              db
                .prepare(
                  "SELECT MIN(run_at) AS next_at FROM wake_queue WHERE agent_id = ? AND status = 'pending'",
                )
                .get(row.agent_id),
            );
            db.prepare('UPDATE agents SET next_wake_at = ? WHERE id = ?').run(
              nextRow?.next_at ?? null,
              row.agent_id,
            );
          }
        });

      outcomes.push(p);
    }

    return Promise.all(outcomes);
  }
}
