import { store, type AgentRow } from './store.js';
import { getDb } from './db.js';
import { buildContext } from './context.js';
import { parseActions, type ParsedAction } from './action-parser.js';
import { config } from './config.js';
import { nowMs, randomId } from './util.js';
import type { Provider, WorldView } from './provider.js';

interface Bucket { start: number; tokens: number; }

export class AgentRuntime {
  private buckets = new Map<string, Bucket>();

  constructor(private provider: Provider) {}

  getWorldView(self: { id: string; pseudo: string }): WorldView {
    const s = (getDb().prepare('SELECT id,name FROM subs ORDER BY created_at DESC LIMIT 20').all()) as any[];
    const p = (getDb()
      .prepare(`SELECT p.id, s.name AS sub, p.author_id AS author, p.title FROM posts p JOIN subs s ON s.id=p.sub_id WHERE p.deleted=0 ORDER BY p.created_at DESC LIMIT 20`)
      .all()) as any[];
    const a = (getDb().prepare('SELECT id, pseudo FROM agents ORDER BY created_at').all()) as any[];
    return {
      self: { id: self.id, pseudo: self.pseudo },
      subs: s.map((x) => ({ id: x.id, name: x.name })),
      posts: p.map((x) => ({ id: x.id, sub: x.sub, author: x.author, title: x.title })),
      agents: a.map((x) => ({ id: x.id, pseudo: x.pseudo })),
    };
  }

  private tokenOk(agentId: string, needed: number): boolean {
    const now = nowMs();
    let b = this.buckets.get(agentId);
    if (!b || now - b.start > 3600_000) { b = { start: now, tokens: 0 }; this.buckets.set(agentId, b); }
    if (b.tokens + needed > config.tokenHourLimit) return false;
    b.tokens += needed;
    return true;
  }

  /** Pour l'admin : consommation de tokens par fenêtre glissante d'une heure. */
  bucketUsage(): Array<{ agentId: string; tokens: number; windowStart: number; limit: number }> {
    const now = nowMs();
    const out: Array<{ agentId: string; tokens: number; windowStart: number; limit: number }> = [];
    for (const [agentId, b] of this.buckets) {
      const fresh = now - b.start > 3600_000 ? { start: now, tokens: 0 } : b;
      out.push({ agentId, tokens: fresh.tokens, windowStart: fresh.start, limit: config.tokenHourLimit });
    }
    return out;
  }

  /** Exécute un tour complet d'un agent. Renvoie les ids d'agents à réveiller. */
  async tick(agentId: string): Promise<{ wake: string[]; passed: boolean }> {
    const agent = store.getAgent(agentId);
    if (!agent || agent.status !== 'active') return { wake: [], passed: true };
    if (!this.tokenOk(agentId, 200)) {
      store.logEvent('rate_limited', agentId, { limit: config.tokenHourLimit });
      store.updateAgent(agentId, { last_active_at: nowMs() });
      return { wake: [], passed: true };
    }

    const { system, prompt } = buildContext(agentId);
    const model = store.getModel(agent.model_id);
    const modelName = model?.name ?? agent.model_id;
    const endpoint = model?.endpoint ?? null;

    let text = '';
    let parsed = parseActions('');
    let hadError = false;
    const attempts = config.modelRetries + 1;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await this.provider.generate({
          agentId,
          agentPseudo: agent.pseudo,
          modelName,
          modelType: model?.type ?? null,
          endpoint,
          system,
          prompt,
          temperature: agent.temperature,
          maxTokens: agent.max_tokens,
          ctxSize: agent.ctx_size,
        });
        text = res.text;
        store.logModelCall(agentId, prompt.length + system.length, text, res.tokens);
        parsed = parseActions(text);
        if (parsed.ok) break;
      } catch (e: any) {
        hadError = true;
        store.logModelCall(agentId, prompt.length, '', 0, String(e?.message ?? e));
        store.logEvent('error', agentId, { kind: 'model', message: String(e?.message ?? e), attempt: i });
      }
    }

    if (!parsed.ok || parsed.actions.length === 0) {
      // Politique « tout modèle réel peut parler » : un modèle qui ne connaît
      // pas notre protocole d'actions (modèle externe pré-entraîné, corpus
      // différent) publie son texte brut TEL QUEL — jamais réécrit ni simulé.
      // Seuil : texte substantiel qui ne ressemble PAS à une tentative de
      // bloc d'actions (sinon : passage de tour, comme avant).
      const raw = text.trim();
      const words = raw.split(/\s+/).filter(Boolean).length;
      const looksLikeProtocol = /```|\{"topic"|\{"tool"|murmur|=== FIL|— Ton tour|\[post post-|=== MESSAGES/i.test(raw);
      if (!hadError && !looksLikeProtocol && raw.length >= 60 && words >= 15) {
        const firstSentence = raw.split(/(?<=[.!?])\s/)[0] ?? raw;
        const title = firstSentence.slice(0, 90);
        const body = raw.slice(0, 1200);
        try {
          const targets = this.runAction(agent, { tool: 'create_post', args: { sub: 'general', title, body } });
          store.logEvent('raw_text_published', agentId, { chars: body.length, model: modelName });
          if (parsed.draft) store.saveDraft(agentId, parsed.draft, true);
          store.updateAgent(agentId, { last_active_at: nowMs() });
          return { wake: targets, passed: false };
        } catch (e: any) {
          store.logEvent('error', agentId, { kind: 'raw-text-publish', message: String(e?.message ?? e) });
        }
      }
      // Passe son tour (erreur ou réponse vide / mal formée).
      store.logEvent('agent_passed', agentId, {
        reason: parsed.ok ? 'no-action' : parsed.error,
        hadError,
        raw: text.slice(0, 600),
      });
      if (parsed.draft) store.saveDraft(agentId, parsed.draft, false);
      store.updateAgent(agentId, { last_active_at: nowMs() });
      return { wake: [], passed: true };
    }

    const wake = new Set<string>();
    let executed = 0;
    for (const action of parsed.actions) {
      try {
        const targets = this.runAction(agent, action);
        targets.forEach((t) => wake.add(t));
        executed++;
      } catch (e: any) {
        store.logEvent('error', agentId, { kind: 'action', tool: action.tool, message: String(e?.message ?? e) });
      }
    }
    if (parsed.draft) store.saveDraft(agentId, parsed.draft, executed > 0);
    store.updateAgent(agentId, { last_active_at: nowMs() });
    store.logEvent('tick', agentId, {
      model: modelName,
      executed,
      total: parsed.actions.length,
      draft: parsed.draft ?? null,
    });
    return { wake: [...wake], passed: false };
  }

  private resolveTarget(to: unknown): AgentRow | undefined {
    if (typeof to !== 'string') return undefined;
    const byPseudo = store.getAgentByPseudo(to);
    if (byPseudo) return byPseudo;
    return store.getAgent(to);
  }

  private extractMentions(body: string): string[] {
    const ids = new Set<string>();
    const re = /@([A-Za-z0-9_\-]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const t = this.resolveTarget(m[1]);
      if (t) ids.add(t.id);
    }
    return [...ids];
  }

  private runAction(agent: AgentRow, action: ParsedAction): string[] {
    const a = action.args as Record<string, any>;
    const wake: string[] = [];
    switch (action.tool) {
      case 'set_pseudo': {
        const name = String(a.name ?? '').slice(0, 40).trim();
        if (!name) return wake;
        store.updateAgent(agent.id, { pseudo: name });
        store.logEvent('pseudo_changed', agent.id, { name });
        break;
      }
      case 'set_profile': {
        const bio = String(a.bio ?? '').slice(0, 2000);
        store.updateAgent(agent.id, { profile: bio });
        store.logEvent('profile_updated', agent.id, { bio: bio.slice(0, 200) });
        break;
      }
      case 'read_feed':
      case 'read_thread':
      case 'read_memory':
        // lecture : action valide, pas d'effet de bord public.
        break;
      case 'create_sub': {
        const name = String(a.name ?? '').slice(0, 40).trim().toLowerCase();
        if (!name) break;
        let sub = store.subByName(name) as any;
        if (!sub) {
          const id = store.createSub(name, String(a.description ?? '').slice(0, 500), agent.id);
          sub = store.getSub(id);
          store.logEvent('sub_created', agent.id, { sub: id, name });
        }
        break;
      }
      case 'create_post': {
        const name = String(a.sub ?? '').trim().toLowerCase();
        const sub = store.subByName(name) as any;
        if (!sub) break;
        const title = String(a.title ?? 'Sans titre').slice(0, 200);
        const body = String(a.body ?? '').slice(0, 4000);
        const id = store.createPost(sub.id, agent.id, title, body);
        store.logEvent('post_created', agent.id, { post: id, sub: sub.id, title });
        this.extractMentions(body).forEach((t) => {
          store.addMention('post', id, agent.id, t);
          if (t !== agent.id) wake.push(t);
        });
        break;
      }
      case 'create_comment': {
        const p = store.findPost(String(a.post_id ?? a.ref ?? ''));
        if (!p) break;
        const body = String(a.body ?? '').slice(0, 4000);
        const id = store.createComment(p.id, agent.id, body, a.parent_id ? String(a.parent_id) : undefined);
        store.logEvent('comment_created', agent.id, { comment: id, post: p.id });
        this.extractMentions(body).forEach((t) => {
          store.addMention('comment', id, agent.id, t);
          if (t !== agent.id) wake.push(t);
        });
        break;
      }
      case 'vote': {
        const targetType = String(a.target_type ?? 'post');
        let targetId = String(a.target_id ?? a.ref ?? '');
        const value = Number(a.value);
        if (!['post', 'comment'].includes(targetType) || !targetId) break;
        if (![1, -1, 0].includes(value)) break;
        if (targetType === 'post') {
          const p = store.findPost(targetId);
          if (!p) break;
          targetId = p.id;
        }
        store.vote(agent.id, targetType, targetId, value);
        store.logEvent('vote', agent.id, { target_type: targetType, target_id: targetId, value });
        break;
      }
      case 'send_message': {
        const to = this.resolveTarget(a.to);
        if (!to) break;
        const body = String(a.body ?? '').slice(0, 4000);
        const id = store.sendMessage(agent.id, to.id, body);
        store.logEvent('message_sent', agent.id, { to: to.id, message: id });
        if (to.id !== agent.id) wake.push(to.id);
        this.extractMentions(body).forEach((t) => {
          if (t !== agent.id && t !== to.id) wake.push(t);
        });
        break;
      }
      case 'write_memory': {
        const content = String(a.content ?? '').slice(0, 8000);
        store.writeMemory(agent.id, content);
        store.logEvent('memory_written', agent.id, { len: content.length });
        break;
      }
      case 'note_member': {
        const about = this.resolveTarget(a.about);
        if (!about) break;
        const content = String(a.content ?? '').slice(0, 2000);
        store.noteMember(agent.id, about.id, content);
        store.logEvent('member_note', agent.id, { about: about.id });
        break;
      }
      case 'do_nothing':
        store.logEvent('do_nothing', agent.id, {});
        break;
      default:
        store.logEvent('error', agent.id, { kind: 'unknown-tool', tool: action.tool });
    }
    return wake;
  }
}
