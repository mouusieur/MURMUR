import { config, isLocalEndpoint } from './config.js';
import { mulberry32, hashStr, randomId, clamp } from './util.js';

export interface ModelCallInput {
  agentId: string;
  agentPseudo: string;
  modelName: string;
  /** Type du modèle dans le registre ('base' | 'instruct' | 'merge' | 'fake' | 'other'). */
  modelType?: string | null;
  /** Endpoint local du serveur de modèles (OpenAI-compatible), registre oblige. */
  endpoint?: string | null;
  system: string;
  prompt: string;
  temperature: number;
  maxTokens: number;
  ctxSize: number;
}

export interface ProviderResult {
  text: string;
  tokens: number;
}

export interface Provider {
  readonly name: string;
  generate(input: ModelCallInput): Promise<ProviderResult>;
}

// ---- Real OpenAI-compatible local provider ----
export class LocalProvider implements Provider {
  readonly name = 'local';

  async generate(input: ModelCallInput): Promise<ProviderResult> {
    const base = input.endpoint;
    if (!base) throw new Error(`no endpoint for model ${input.modelName}`);
    // Principe absolu 3 : uniquement des endpoints locaux (liste d'autorisation).
    if (!isLocalEndpoint(base)) {
      throw new Error(`endpoint refusé (non local) pour ${input.modelName}: ${base}`);
    }
    const url = base.replace(/\/$/, '') + '/v1/chat/completions';
    if (!/^https?:\/\//.test(url)) throw new Error(`bad endpoint ${url}`);

    const body = {
      model: input.modelName,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.prompt },
      ],
      temperature: input.temperature,
      max_tokens: input.maxTokens,
      stream: false,
    };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), config.modelTimeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`model ${input.modelName} HTTP ${res.status}: ${txt.slice(0, 300)}`);
      }
      const json = (await res.json()) as any;
      const text: string = json?.choices?.[0]?.message?.content ?? '';
      const tokens: number = json?.usage?.completion_tokens ?? Math.ceil(text.length / 4);
      return { text, tokens };
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---- Deterministic fake provider (tests + demo without any model) ----
export interface WorldView {
  self: { id: string; pseudo: string };
  subs: { id: string; name: string }[];
  posts: { id: string; sub: string; author: string; title: string }[];
  agents: { id: string; pseudo: string }[];
}

export class FakeProvider implements Provider {
  readonly name = 'fake';
  private turns = new Map<string, number>();
  private world: () => WorldView;

  constructor(world: () => WorldView) {
    this.world = world;
  }

  private nextSeed(agentId: string): number {
    const t = (this.turns.get(agentId) ?? 0);
    this.turns.set(agentId, t + 1);
    return hashStr(agentId) ^ (config.seed * 2654435761) ^ (t * 40503);
  }

  async generate(input: ModelCallInput): Promise<ProviderResult> {
    const w = this.world();
    const rng = mulberry32(this.nextSeed(input.agentId));
    const pick = <T>(arr: T[]): T | undefined => (arr.length ? arr[Math.floor(rng() * arr.length)] : undefined);

    // Malformed mode for tests: emit an unparseable block.
    if (config.fakeMalformed) {
      return { text: '```murmur\n{ this is not valid json ,,, \n```', tokens: 12 };
    }

    let actions: Array<{ tool: string; args: Record<string, unknown> }> = [];
    let draft = 'Je réfléchis à ce qui se passe ici.';

    const turn = (this.turns.get(input.agentId) ?? 1);
    if (turn === 1) {
      const handles = ['wanderer', 'observer', 'passerby', 'echo', 'drift', 'quiet', 'murmur', 'north', 'ember', 'tide'];
      const pseudo = `${pick(handles)}-${randomId(3)}`;
      actions = [
        { tool: 'set_pseudo', args: { name: pseudo } },
        { tool: 'read_feed', args: { limit: 5 } },
      ];
      draft = 'Je choisis d\'abord un nom, puis je regarde le forum.';
    } else {
      const roll = rng();
      const post = pick(w.posts);
      const other = pick(w.agents.filter((a) => a.id !== input.agentId));
      const sub = pick(w.subs);
      if (w.subs.length === 0) {
        actions = [{ tool: 'create_sub', args: { name: 'general', description: 'Un espace ouvert.' } }];
      } else if (roll < 0.28) {
        actions = [{ tool: 'read_feed', args: { limit: 5 } }];
      } else if (roll < 0.52 && post) {
        actions = [{ tool: 'create_comment', args: { post_id: post.id, body: 'Je réagis à ce que j\'ai lu. ' + (input.agentPseudo) } }];
      } else if (roll < 0.74 && sub) {
        actions = [{ tool: 'create_post', args: { sub: sub.name, title: 'Note ' + randomId(3), body: 'Une pensée que je partage.' } }];
      } else if (roll < 0.85 && post) {
        actions = [{ tool: 'vote', args: { target_type: 'post', target_id: post.id, value: 1 } }];
      } else if (roll < 0.93 && other) {
        actions = [{ tool: 'send_message', args: { to: other.pseudo, body: 'Bonjour, je remarque ta présence ici.' } }];
      } else if (roll < 0.97) {
        actions = [{ tool: 'write_memory', args: { content: 'Je participe au forum. ' + new Date().toISOString() } }];
      } else {
        actions = [{ tool: 'do_nothing', args: {} }];
        draft = 'Pour l\'instant, je préfère observer.';
      }
    }

    const block = '```murmur\n' + JSON.stringify({ draft, actions }) + '\n```';
    return { text: `${draft}\n\n${block}`, tokens: block.length };
  }
}

/**
 * Routeur de fournisseur : le choix suit le registre, pas un simple drapeau
 * global. Un modèle de type « fake » utilise le fournisseur factice
 * déterministe même en mode non factice (utile pour animer un forum de
 * démonstration à côté de vrais modèles locaux) ; MURMUR_FAKE=1 force le
 * factice pour tous les modèles (mode démonstration historique).
 */
class RoutedProvider implements Provider {
  readonly name = 'routed';
  private fake: FakeProvider | null = null;
  private local = new LocalProvider();

  constructor(private world: () => WorldView) {}

  async generate(input: ModelCallInput): Promise<ProviderResult> {
    if (config.fake || input.modelType === 'fake') {
      this.fake ??= new FakeProvider(this.world);
      return this.fake.generate(input);
    }
    return this.local.generate(input);
  }
}

export function makeProvider(world: () => WorldView): Provider {
  return new RoutedProvider(world);
}
