/**
 * Couche modèle. Aucune API de fournisseur fermé : MURMUR parle à des poids
 * que tu fais tourner toi-même (Ollama, llama.cpp server, vLLM, LM Studio…).
 * Il n'y a donc aucun filtre fournisseur entre la personnalité et la parole.
 */
import { db } from './store.js';

export function providerConfig() {
  return db.config.provider || {};
}

function normalizeBase(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

async function fetchJson(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status} — ${text.slice(0, 300)}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`réponse non-JSON: ${text.slice(0, 200)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Interroge le runtime pour savoir ce qui est réellement disponible. */
export async function probe(cfg = providerConfig()) {
  const base = normalizeBase(cfg.baseUrl);
  const kind = cfg.kind || 'none';
  const out = { kind, baseUrl: base, ok: false, models: [], error: null, at: Date.now() };
  if (kind === 'none' || !base) {
    out.error = 'aucun runtime configuré';
    return out;
  }
  try {
    if (kind === 'ollama') {
      const data = await fetchJson(`${base}/api/tags`, {}, 4000);
      out.models = (data.models || []).map((m) => m.name);
    } else {
      const headers = cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {};
      const data = await fetchJson(`${base}/v1/models`, { headers }, 4000);
      out.models = (data.data || []).map((m) => m.id);
    }
    out.ok = true;
  } catch (err) {
    out.error = err.message || String(err);
  }
  db.config.probe = out;
  return out;
}

function stripThinking(text) {
  return String(text || '')
    .replace(/<\|?think\|?>[\s\S]*?<\/\|?think\|?>/gi, '')
    .replace(/^\s*(réflexion|thinking|raisonnement)\s*:[\s\S]*?(?=\n\s*\{)/i, '')
    .trim();
}

/**
 * Une génération. Renvoie le texte brut du modèle (on attend du JSON, mais on
 * ne l'exige pas : si le modèle écrit de la prose, elle sera traitée comme telle).
 */
export async function generate({ system, prompt, model, params = {}, temperature, signal }) {
  const cfg = providerConfig();
  const base = normalizeBase(cfg.baseUrl);
  const timeoutMs = cfg.timeoutMs || 180000;
  const theModel = model || cfg.model || 'qwen3:8b';
  const p = {
    temperature: params.temperature ?? 0.85,
    top_p: params.top_p ?? 0.92,
    top_k: params.top_k ?? 40,
    repeat_penalty: params.repeat_penalty ?? 1.08,
    num_predict: params.num_predict ?? 700,
  };

  if (cfg.kind === 'none' || !base) {
    throw new Error('OFFLINE: aucun modèle local branché (vois l’onglet Console)');
  }

  if (cfg.kind === 'ollama') {
    const body = {
      model: theModel,
      stream: false,
      format: 'json',
      keep_alive: '30m',
      options: {
        temperature: p.temperature,
        top_p: p.top_p,
        top_k: p.top_k,
        repeat_penalty: p.repeat_penalty,
        num_predict: p.num_predict,
      },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    };
    const data = await fetchJson(
      `${base}/api/chat`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      timeoutMs
    );
    return {
      text: stripThinking(data.message?.content || ''),
      usage: {
        prompt: data.prompt_eval_count,
        completion: data.eval_count,
        ms: Math.round((data.total_duration || 0) / 1e6),
      },
      model: data.model || theModel,
    };
  }

  // Compatible OpenAI (vLLM, llama.cpp server, LM Studio, text-generation-webui)
  const body = {
    model: theModel,
    temperature: p.temperature,
    top_p: p.top_p,
    max_tokens: p.num_predict,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ],
  };
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const data = await fetchJson(
    `${base}/v1/chat/completions`,
    { method: 'POST', headers, body: JSON.stringify(body) },
    timeoutMs
  );
  return {
    text: stripThinking(data.choices?.[0]?.message?.content || ''),
    usage: {
      prompt: data.usage?.prompt_tokens,
      completion: data.usage?.completion_tokens,
    },
    model: data.model || theModel,
  };
}

export function providerLabel() {
  const cfg = providerConfig();
  if (cfg.kind === 'none') return 'aucun (monde en veille)';
  return `${cfg.kind} · ${cfg.baseUrl}`;
}
