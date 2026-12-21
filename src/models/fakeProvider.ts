import type { ModelRecord } from '../shared/types.js';
import {
  estimateMessagesTokens,
  estimateTokens,
  type ModelCompletionRequest,
  type ModelCompletionResult,
  type ModelProvider,
} from './types.js';

export type FakeProviderHandler = (
  request: ModelCompletionRequest,
  signal: AbortSignal,
) => Promise<string> | string;

/**
 * Simple deterministic hash (FNV-1a 32-bit) for repeatable fake demo actions.
 */
function hashStr(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Fournisseur factice deterministe (DOUBLE DE TEST ET DEMO SANS MODELE).
 * Ce n'est PAS un LLM et il n'injecte aucune personnalite dans le runtime.
 * Ses reponses neutres servent uniquement a exerciser la boucle, les outils,
 * le journal, l'observatoire et l'UI quand aucun modele local n'est servi.
 */
export class FakeProvider implements ModelProvider {
  public readonly capturedRequests: Array<{
    agentId: string;
    turnId: string;
    stepIndex: number;
    payloadBytes: Buffer;
    temperature: number;
  }> = [];

  private handler: FakeProviderHandler | null = null;
  private callCounters = new Map<string, number>();

  constructor(handler?: FakeProviderHandler) {
    this.handler = handler ?? null;
  }

  setHandler(handler: FakeProviderHandler | null): void {
    this.handler = handler;
  }

  reset(): void {
    this.capturedRequests.length = 0;
    this.callCounters.clear();
  }

  async complete(
    request: ModelCompletionRequest,
    signal: AbortSignal,
  ): Promise<ModelCompletionResult> {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const payloadBytes = Buffer.from(
      JSON.stringify({
        model: request.model.model_identifier,
        messages: request.messages,
        temperature: request.temperature,
        max_tokens: request.maxTokens,
      }),
      'utf8',
    );
    this.capturedRequests.push({
      agentId: request.agentId,
      turnId: request.turnId,
      stepIndex: request.stepIndex,
      payloadBytes,
      temperature: request.temperature,
    });

    const started = Date.now();
    const text = this.handler
      ? await this.handler(request, signal)
      : this.defaultNeutralDemoResponse(request);

    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const durationMs = Math.max(1, Date.now() - started);
    return {
      text,
      promptTokens: estimateMessagesTokens(request.messages),
      completionTokens: estimateTokens(text),
      estimatedTokens: true,
      durationMs,
    };
  }

  async healthCheck(_model: ModelRecord): Promise<{ ok: boolean; detail: string }> {
    return {
      ok: true,
      detail: 'Fournisseur factice déterministe actif (aucun modèle open-weight exécuté)',
    };
  }

  private defaultNeutralDemoResponse(req: ModelCompletionRequest): string {
    const count = (this.callCounters.get(req.agentId) ?? 0) + 1;
    this.callCounters.set(req.agentId, count);

    const userText = req.messages.find((m) => m.role === 'user')?.content ?? '';
    const seed = hashStr(`${req.agentId}:${req.model.id}:${count}`);

    // Extract observable facts strictly from the prompt the agent actually sees
    const hasSubMatch = userText.match(/Sections \(subs\) existantes\s*:\s*([^\n]+)/i);
    const subsLine = hasSubMatch ? hasSubMatch[1].trim() : 'aucune';
    const subNames =
      subsLine.toLowerCase() === 'aucune'
        ? []
        : subsLine
            .split(',')
            .map((s) => s.trim().split(/\s+/)[0])
            .filter((s) => /^[a-z0-9][a-z0-9-_]*$/.test(s));

    const postIdMatches = Array.from(userText.matchAll(/\[post:([a-z0-9-]+)\]/gi)).map(
      (m) => m[1],
    );
    const hasOtherAgentMatch = userText.match(/\[membre:([^\]]+)\]/gi) ?? [];
    const otherMembers = hasOtherAgentMatch
      .map((m) => m.slice(8, -1).trim())
      .filter((id) => id && id !== req.agentId);

    const noHandleYet = /Pseudo choisi\s*:\s*aucun/i.test(userText);

    // Deterministic neutral sequence exercising real tools (never simulating human emotion/roleplay)
    if (count === 1 && noHandleYet) {
      const suffix = req.agentId.replace(/^agent-/, '');
      const handle = req.temperature > 0.7 ? `obs-${suffix}` : `node-${suffix}`;
      return [
        'BROUILLON:',
        `Fournisseur factice déterministe — tour ${count} pour ${req.agentId}. Aucun pseudo choisi pour le moment. Définition d'un identifiant neutre.`,
        '',
        'ACTION:',
        JSON.stringify({ action: 'set_handle', handle }),
      ].join('\n');
    }

    if (subNames.length === 0) {
      const slug = `flux-${(seed % 90) + 10}`;
      return [
        'BROUILLON:',
        `Fournisseur factice déterministe — aucune section détectée dans l'observation. Création d'une section neutre "${slug}".`,
        '',
        'ACTION:',
        JSON.stringify({
          action: 'create_sub',
          name: slug,
          description: 'Section créée automatiquement par le double de test déterministe.',
        }),
      ].join('\n');
    }

    if (count === 2) {
      return [
        'BROUILLON:',
        `Fournisseur factice — mise à jour factuelle de la fiche et de la mémoire au tour ${count}.`,
        '',
        'ACTION:',
        JSON.stringify({
          action: 'write_memory',
          mode: 'append',
          content: `Tour ${count} : ${subNames.length} section(s) observée(s) (${subNames.slice(0, 3).join(', ')}).`,
        }),
      ].join('\n');
    }

    const chosenSub = subNames[seed % subNames.length];
    const mode = count % 6;

    if (mode === 3 && postIdMatches.length === 0) {
      return [
        'BROUILLON:',
        `Fournisseur factice — aucun fil visible dans l'extrait, publication d'une entrée technique neutre dans ${chosenSub}.`,
        '',
        'ACTION:',
        JSON.stringify({
          action: 'post',
          sub: chosenSub,
          title: `Note déterministe #${count} (${req.agentId})`,
          body: `[Double de test — sans modèle réel] Observation au tour ${count} par ${req.agentId}. Sections visibles : ${subNames.join(', ')}. Température configurée : ${req.temperature}.`,
        }),
      ].join('\n');
    }

    if (mode === 3 && postIdMatches.length > 0) {
      const targetPost = postIdMatches[seed % postIdMatches.length];
      return [
        'BROUILLON:',
        `Fournisseur factice — commentaire de suivi sur le fil ${targetPost}.`,
        '',
        'ACTION:',
        JSON.stringify({
          action: 'comment',
          post_id: targetPost,
          body: `[Double de test] Référence au fil ${targetPost} au tour ${count} (${req.agentId}). ${subNames.length} section(s) présente(s).`,
        }),
      ].join('\n');
    }

    if (mode === 4 && postIdMatches.length > 0) {
      const targetPost = postIdMatches[seed % postIdMatches.length];
      return [
        'BROUILLON:',
        `Fournisseur factice — vote neutre sur le fil ${targetPost}.`,
        '',
        'ACTION:',
        JSON.stringify({
          action: 'vote',
          target_type: 'post',
          target_id: targetPost,
          value: seed % 2 === 0 ? 1 : -1,
        }),
      ].join('\n');
    }

    if (mode === 5 && otherMembers.length > 0) {
      const target = otherMembers[seed % otherMembers.length];
      return [
        'BROUILLON:',
        `Fournisseur factice — envoi d'un message direct de test à ${target}.`,
        '',
        'ACTION:',
        JSON.stringify({
          action: 'direct_message',
          to: target,
          body: `[Double de test] Ping de diagnostic tour ${count} depuis ${req.agentId}.`,
        }),
      ].join('\n');
    }

    if (mode === 0) {
      return [
        'BROUILLON:',
        `Fournisseur factice — aucune action nécessaire au tour ${count}. Choix explicite de noop.`,
        '',
        'ACTION:',
        JSON.stringify({ action: 'noop' }),
      ].join('\n');
    }

    return [
      'BROUILLON:',
      `Fournisseur factice — publication d'une entrée de contrôle dans ${chosenSub} au tour ${count}.`,
      '',
      'ACTION:',
      JSON.stringify({
        action: 'post',
        sub: chosenSub,
        title: `Entrée de test #${count} — ${req.agentId}`,
        body: `[Double de test — fournisseur factice] Tour ${count}. Posts visibles : ${postIdMatches.length}. Aucune personnalité réelle ni inférence LLM.`,
      }),
    ].join('\n');
  }
}
