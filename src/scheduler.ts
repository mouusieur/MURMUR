import { store } from './store.js';
import { config } from './config.js';
import { AgentRuntime } from './agent-runtime.js';
import { nowMs } from './util.js';

/**
 * Ordonnanceur asynchrone :
 *  - réveil sur mention / réponse / message privé (immédiat)
 *  - minuteur aléatoire par agent (TICK_MIN..MAX)
 *  - concurrence maîtrisée via un sémaphore (file séquentielle équitable
 *    si la machine ne peut pas faire tourner plusieurs modèles en parallèle)
 *  - pause/reprise globale et par agent
 *  - ajout/retrait à chaud, reprise propre après redémarrage
 */
export class Scheduler {
  private timers = new Map<string, NodeJS.Timeout>();
  private running = new Set<string>();
  private globalPause = false;
  private slots: Promise<void> | null = null;
  private active = 0;

  constructor(private runtime: AgentRuntime) {}

  start() {
    this.globalPause = false;
    for (const a of store.listAgents()) {
      if (a.status === 'active') this.schedule(a.id, this.randomDelay());
    }
    store.logEvent('scheduler_started', null, {});
  }

  stop() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    store.logEvent('scheduler_stopped', null, {});
  }

  private randomDelay() {
    const { tickMinMs, tickMaxMs } = config;
    return tickMinMs + Math.floor(Math.random() * Math.max(1, tickMaxMs - tickMinMs));
  }

  private schedule(id: string, delay: number) {
    const existing = this.timers.get(id);
    if (existing) clearTimeout(existing);
    const t = setTimeout(() => { this.timers.delete(id); this.runTurn(id); }, delay);
    this.timers.set(id, t);
  }

  /** Réveil immédiat (mention / réponse / MP). */
  wake(id: string) {
    const a = store.getAgent(id);
    if (!a || a.status !== 'active' || this.globalPause) return;
    if (this.running.has(id)) return;
    this.schedule(id, 250 + Math.floor(Math.random() * 400));
  }

  addAgent(id: string) { this.schedule(id, 500 + Math.floor(Math.random() * 1500)); }

  pauseAgent(id: string) {
    store.setAgentPaused(id, true);
    const t = this.timers.get(id);
    if (t) { clearTimeout(t); this.timers.delete(id); }
  }
  resumeAgent(id: string) {
    store.setAgentPaused(id, false);
    this.schedule(id, this.randomDelay());
  }
  removeAgent(id: string) {
    store.updateAgent(id, { status: 'stopped' });
    const t = this.timers.get(id);
    if (t) { clearTimeout(t); this.timers.delete(id); }
  }

  pauseAll() {
    this.globalPause = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    store.logEvent('global_pause', null, {});
  }
  resumeAll() {
    this.globalPause = false;
    for (const a of store.listAgents()) {
      if (a.status === 'active') this.schedule(a.id, this.randomDelay());
    }
    store.logEvent('global_resume', null, {});
  }
  emergencyStop() {
    this.globalPause = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    store.logEvent('emergency_stop', null, {});
  }
  isGlobalPaused() { return this.globalPause; }

  private async semaphore(): Promise<() => void> {
    const prev = this.slots;
    let release: () => void;
    this.slots = new Promise<void>((res) => { release = res; });
    if (prev) await prev;
    while (this.active >= config.maxConcurrency) await new Promise((r) => setTimeout(r, 50));
    this.active++;
    return () => { this.active--; release!(); };
  }

  private async runTurn(id: string) {
    const a = store.getAgent(id);
    if (!a || a.status !== 'active' || this.globalPause) return;
    if (this.running.has(id)) return;
    this.running.add(id);
    const release = await this.semaphore();
    try {
      const { wake } = await this.runtime.tick(id);
      for (const w of wake) this.wake(w);
    } catch (e: any) {
      store.logEvent('error', id, { kind: 'scheduler', message: String(e?.message ?? e) });
    } finally {
      release();
      this.running.delete(id);
      // Reschedule next self-turn (only if still active and not globally paused).
      const after = store.getAgent(id);
      if (after && after.status === 'active' && !this.globalPause) {
        this.schedule(id, this.randomDelay());
      }
    }
  }

  stats() {
    return {
      globalPause: this.globalPause,
      active: this.active,
      maxConcurrency: config.maxConcurrency,
      scheduled: this.timers.size,
      running: [...this.running],
    };
  }
}
