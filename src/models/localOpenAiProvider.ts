import type { ModelRecord } from '../shared/types.js';
import {
  buildChatCompletionsUrl,
  buildModelsListUrl,
  validateLocalModelEndpoint,
} from './allowlist.js';
import {
  estimateMessagesTokens,
  estimateTokens,
  type ModelCompletionRequest,
  type ModelCompletionResult,
  type ModelProvider,
} from './types.js';

export class LocalOpenAiProvider implements ModelProvider {
  async complete(
    request: ModelCompletionRequest,
    signal: AbortSignal,
  ): Promise<ModelCompletionResult> {
    const check = validateLocalModelEndpoint(request.model.endpoint_url);
    if (!check.allowed || !check.normalizedUrl) {
      throw new Error(check.reason ?? 'Endpoint non autorisé');
    }

    const url = buildChatCompletionsUrl(check.normalizedUrl);
    const started = Date.now();

    const body = {
      model: request.model.model_identifier,
      messages: request.messages,
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      stream: false,
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
      redirect: 'error',
    });

    const durationMs = Date.now() - started;

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} depuis ${url}: ${errText.slice(0, 400)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string }; text?: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const choice = data.choices?.[0];
    const text = choice?.message?.content ?? choice?.text ?? '';
    if (typeof text !== 'string') {
      throw new Error('Réponse locale invalide : champ message.content manquant.');
    }

    const hasUsage =
      typeof data.usage?.prompt_tokens === 'number' &&
      typeof data.usage?.completion_tokens === 'number';

    return {
      text,
      promptTokens: hasUsage
        ? Number(data.usage!.prompt_tokens)
        : estimateMessagesTokens(request.messages),
      completionTokens: hasUsage ? Number(data.usage!.completion_tokens) : estimateTokens(text),
      estimatedTokens: !hasUsage,
      durationMs,
    };
  }

  async healthCheck(model: ModelRecord): Promise<{ ok: boolean; detail: string }> {
    const check = validateLocalModelEndpoint(model.endpoint_url);
    if (!check.allowed || !check.normalizedUrl) {
      return { ok: false, detail: check.reason ?? 'Endpoint refusé par la liste locale.' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const modelsUrl = buildModelsListUrl(check.normalizedUrl);
      const res = await fetch(modelsUrl, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'error',
      });
      if (!res.ok) {
        return { ok: false, detail: `HTTP ${res.status} sur ${modelsUrl}` };
      }
      const data = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      const count = Array.isArray(data.data) ? data.data.length : 0;
      return { ok: true, detail: `Joignable (${count} modèle(s) exposé(s))` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, detail: `Injoignable : ${msg}` };
    } finally {
      clearTimeout(timer);
    }
  }
}
