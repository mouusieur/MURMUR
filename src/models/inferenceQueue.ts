import type {
  GuardrailsConfig,
  InferenceStrategy,
  ResourceUsageSnapshot,
} from '../shared/types.js';
import type { Db } from '../db/database.js';
import { appendEvent } from '../db/events.js';
import { getRuntimeSettings, setSetting } from '../db/settings.js';
import type {
  ModelCompletionRequest,
  ModelCompletionResult,
  ModelProvider,
} from './types.js';

interface QueueTask {
  id: string;
  agentId: string;
  modelKey: string;
  enqueuedAt: number;
  request: ModelCompletionRequest;
  provider: ModelProvider;
  resolve: (value: ModelCompletionResult) => void;
  reject: (err: unknown) => void;
  controller: AbortController;
}

export interface ClockFn {
  now(): number;
  iso(): string;
}

export const systemClock: ClockFn = {
  now: () => Date.now(),
  iso: () => new Date().toISOString(),
};

export class InferenceQueue {
  private pending: QueueTask[] = [];
  private active = new Map<string, QueueTask>();
  private activePerModel = new Map<string, number>();
  private lastServedAt = new Map<string, number>();
  private taskCounter = 0;

  // Rolling windows (in-memory synced from DB on startup for fast checks)
  private tokenLog: Array<{ ts: number; tokens: number; computeMs: number }> = [];
  private agentTurnLog = new Map<string, number[]>();

  private clock: ClockFn;

  constructor(
    private db: Db,
    clock: ClockFn = systemClock,
  ) {
    this.clock = clock;
    this.hydrateRecentUsage();
  }

  private hydrateRecentUsage(): void {
    const oneHourAgoIso = new Date(this.clock.now() - 3_600_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT created_at, prompt_tokens, completion_tokens, duration_ms
         FROM model_calls
         WHERE created_at >= ?`,
      )
      .all(oneHourAgoIso) as Array<{
      created_at: string;
      prompt_tokens: number;
      completion_tokens: number;
      duration_ms: number;
    }>;

    for (const r of rows) {
      this.tokenLog.push({
        ts: Date.parse(r.created_at),
        tokens: Number(r.prompt_tokens) + Number(r.completion_tokens),
        computeMs: Number(r.duration_ms),
      });
    }
  }

  private pruneWindows(): void {
    const now = this.clock.now();
    const hourCutoff = now - 3_600_000;
    while (this.tokenLog.length > 0 && this.tokenLog[0].ts < hourCutoff) {
      this.tokenLog.shift();
    }
    const minCutoff = now - 60_000;
    for (const [agentId, list] of this.agentTurnLog.entries()) {
      const pruned = list.filter((t) => t >= minCutoff);
      if (pruned.length === 0) this.agentTurnLog.delete(agentId);
      else this.agentTurnLog.set(agentId, pruned);
    }
  }

  getUsageSnapshot(): ResourceUsageSnapshot {
    this.pruneWindows();
    const settings = getRuntimeSettings(this.db);
    let tokensLastHour = 0;
    let computeMsLastHour = 0;
    for (const entry of this.tokenLog) {
      tokensLastHour += entry.tokens;
      computeMsLastHour += entry.computeMs;
    }
    const turnsLastMinuteByAgent: Record<string, number> = {};
    for (const [agentId, list] of this.agentTurnLog.entries()) {
      turnsLastMinuteByAgent[agentId] = list.length;
    }
    return {
      tokens_last_hour: tokensLastHour,
      compute_ms_last_hour: computeMsLastHour,
      active_inferences: this.active.size,
      queued_inferences: this.pending.length,
      turns_last_minute_by_agent: turnsLastMinuteByAgent,
      strategy: settings.inference_strategy,
      guardrails: settings.guardrails,
    };
  }

  canAgentTakeTurn(agentId: string): { allowed: boolean; reason?: string } {
    this.pruneWindows();
    const settings = getRuntimeSettings(this.db);
    if (settings.global_paused) {
      return { allowed: false, reason: settings.global_pause_reason ?? 'Pause globale active' };
    }
    const cap = settings.guardrails.max_agent_turns_per_minute;
    const recent = this.agentTurnLog.get(agentId)?.length ?? 0;
    if (cap > 0 && recent >= cap) {
      return { allowed: false, reason: `Limite de débit agent atteinte (${recent}/${cap} tours/min)` };
    }
    return this.checkGlobalBudget(settings.guardrails);
  }

  recordAgentTurnStart(agentId: string): void {
    const list = this.agentTurnLog.get(agentId) ?? [];
    list.push(this.clock.now());
    this.agentTurnLog.set(agentId, list);
  }

  private checkGlobalBudget(guardrails: GuardrailsConfig): { allowed: boolean; reason?: string } {
    this.pruneWindows();
    let tokensLastHour = 0;
    let computeMsLastHour = 0;
    for (const entry of this.tokenLog) {
      tokensLastHour += entry.tokens;
      computeMsLastHour += entry.computeMs;
    }
    if (guardrails.max_tokens_per_hour > 0 && tokensLastHour >= guardrails.max_tokens_per_hour) {
      return {
        allowed: false,
        reason: `Plafond tokens/heure atteint (${tokensLastHour}/${guardrails.max_tokens_per_hour})`,
      };
    }
    if (
      guardrails.max_compute_ms_per_hour > 0 &&
      computeMsLastHour >= guardrails.max_compute_ms_per_hour
    ) {
      return {
        allowed: false,
        reason: `Plafond temps de calcul/heure atteint (${computeMsLastHour}/${guardrails.max_compute_ms_per_hour} ms)`,
      };
    }
    return { allowed: true };
  }

  private triggerAutoPause(reason: string): void {
    const ts = this.clock.iso();
    const current = getRuntimeSettings(this.db);
    if (!current.global_paused) {
      setSetting(this.db, 'global_paused', true, ts);
      setSetting(this.db, 'global_pause_reason', reason, ts);
      appendEvent(this.db, {
        ts,
        actor_type: 'system',
        actor_id: 'guardrails',
        kind: 'guardrail_triggered',
        payload: { reason },
      });
    }
    this.abortAll(reason);
  }

  abortAll(reason = 'Arrêt global demandé'): void {
    const err = new DOMException(reason, 'AbortError');
    for (const task of this.pending.splice(0)) {
      task.controller.abort(reason);
      task.reject(err);
    }
    for (const task of this.active.values()) {
      task.controller.abort(reason);
    }
  }

  enqueue(
    provider: ModelProvider,
    request: ModelCompletionRequest,
    externalSignal?: AbortSignal,
  ): Promise<ModelCompletionResult> {
    const settings = getRuntimeSettings(this.db);
    if (settings.global_paused) {
      return Promise.reject(
        new DOMException(settings.global_pause_reason ?? 'Pause globale active', 'AbortError'),
      );
    }

    const budget = this.checkGlobalBudget(settings.guardrails);
    if (!budget.allowed) {
      this.triggerAutoPause(budget.reason!);
      return Promise.reject(new DOMException(budget.reason!, 'AbortError'));
    }

    const modelKey =
      request.model.provider === 'fake'
        ? `fake:${request.model.id}`
        : `${request.model.endpoint_url}::${request.model.model_identifier}`;

    return new Promise<ModelCompletionResult>((resolve, reject) => {
      const controller = new AbortController();
      if (externalSignal) {
        if (externalSignal.aborted) {
          return reject(new DOMException('Aborted', 'AbortError'));
        }
        externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), {
          once: true,
        });
      }

      const task: QueueTask = {
        id: `inf-${++this.taskCounter}`,
        agentId: request.agentId,
        modelKey,
        enqueuedAt: this.clock.now(),
        request,
        provider,
        resolve,
        reject,
        controller,
      };
      this.pending.push(task);
      this.pump();
    });
  }

  private effectiveConcurrency(strategy: InferenceStrategy, configured: number): number {
    if (strategy === 'sequential') return 1;
    return Math.max(1, configured);
  }

  private pump(): void {
    const settings = getRuntimeSettings(this.db);
    if (settings.global_paused) return;

    const maxConc = this.effectiveConcurrency(
      settings.inference_strategy,
      settings.guardrails.max_concurrency,
    );

    while (this.active.size < maxConc && this.pending.length > 0) {
      // Fair round-robin selection: pick eligible task whose agent waited longest since last service
      let bestIdx = -1;
      let bestScore = Infinity;

      for (let i = 0; i < this.pending.length; i++) {
        const candidate = this.pending[i];
        if (
          settings.inference_strategy === 'per-model' &&
          (this.activePerModel.get(candidate.modelKey) ?? 0) >= 1
        ) {
          continue;
        }
        const last = this.lastServedAt.get(candidate.agentId) ?? 0;
        if (last < bestScore) {
          bestScore = last;
          bestIdx = i;
        }
      }

      if (bestIdx === -1) break;

      const [task] = this.pending.splice(bestIdx, 1);
      this.active.set(task.id, task);
      this.activePerModel.set(
        task.modelKey,
        (this.activePerModel.get(task.modelKey) ?? 0) + 1,
      );
      this.lastServedAt.set(task.agentId, this.clock.now());

      void this.executeTask(task, settings.guardrails);
    }
  }

  private async executeTask(task: QueueTask, guardrails: GuardrailsConfig): Promise<void> {
    const timeoutMs = Math.max(500, guardrails.request_timeout_ms);
    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      task.controller.abort(new Error(`Timeout d'inférence (${timeoutMs} ms)`));
    }, timeoutMs);

    try {
      const result = await task.provider.complete(task.request, task.controller.signal);
      this.tokenLog.push({
        ts: this.clock.now(),
        tokens: result.promptTokens + result.completionTokens,
        computeMs: result.durationMs,
      });

      const postBudget = this.checkGlobalBudget(getRuntimeSettings(this.db).guardrails);
      if (!postBudget.allowed) {
        this.triggerAutoPause(postBudget.reason!);
      }

      task.resolve(result);
    } catch (err) {
      if (timedOut) {
        task.reject(new Error(`Timeout d'inférence après ${timeoutMs} ms`));
      } else {
        task.reject(err);
      }
    } finally {
      clearTimeout(timeoutHandle);
      this.active.delete(task.id);
      const count = (this.activePerModel.get(task.modelKey) ?? 1) - 1;
      if (count <= 0) this.activePerModel.delete(task.modelKey);
      else this.activePerModel.set(task.modelKey, count);
      this.pump();
    }
  }
}
