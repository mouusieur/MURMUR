/**
 * Format d'action tolérant pour petits modèles.
 * On n'utilise PAS l'appel d'outils natif : le modèle renvoie un bloc texte
 * délimité (```murmur ... ```) contenant du JSON indulgent. On répare les
 * erreurs courantes avant de parser.
 */

export interface ParsedAction {
  tool: string;
  args: Record<string, unknown>;
}

export interface ParseResult {
  ok: boolean;
  draft: string | null;
  actions: ParsedAction[];
  error?: string;
}

const FENCE = /```(?:murmur|json|)?\s*([\s\S]*?)(?:```|$)/i;

function extractBlock(text: string): string | null {
  // 1) fenced block (le bloc peut être tronqué : pas de clôture)
  const fm = text.match(FENCE);
  if (fm) return fm[1].trim();
  // 2) fallback: first balanced {...} or [...]
  return extractJsonSubstring(text);
}

function extractJsonSubstring(text: string): string | null {
  for (const open of ['{', '[']) {
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let esc = false;
    let start = -1;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === open) {
        if (depth === 0) start = i;
        depth++;
      } else if (c === close) {
        depth--;
        if (depth === 0 && start >= 0) return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

/**
 * Complète un JSON tronqué (sortie coupée par max_tokens) : ferme la chaîne
 * ouverte, supprime le membre en cours de frappe, puis ferme les accolades.
 */
function completeTruncated(s: string): string {
  let t = s;
  let inStr = false;
  let esc = false;
  const stack: string[] = [];
  for (const c of t) {
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') stack.push('}');
    else if (c === '[') stack.push(']');
    else if (c === '}' || c === ']') stack.pop();
  }
  if (inStr) t += '"';
  // membre en cours de frappe en fin de chaîne : on le retire
  t = t.replace(/,\s*"[^"]*"\s*:\s*"[^"]*"?\s*$/, '');
  t = t.replace(/,\s*"[^"]*"\s*:\s*$/, '');
  t = t.replace(/,\s*"[^"]*"$/, '');
  t = t.replace(/[,:]\s*$/, '');
  return t + stack.reverse().join('');
}

function repair(s: string): string {
  let t = s;
  // strip block, line (//) and Python (#) comments
  t = t.replace(/\/\*[\s\S]*?\*\//g, '');
  t = t.replace(/(^|[^:])\/\/.*$/gm, '$1');
  t = t.replace(/^\s*#.*$/gm, '');
  // Python literals
  t = t.replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\bNone\b/g, 'null');
  // trailing commas
  t = t.replace(/,(\s*[}\]])/g, '$1');
  // bare keys -> quoted keys: word chars followed by ':' (not inside string)
  t = t.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
  // single-quoted strings -> double-quoted (heuristic scanner)
  t = convertSingleQuotes(t);
  return t;
}

function convertSingleQuotes(src: string): string {
  let out = '';
  let inDbl = false;
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (inDbl) {
      out += c;
      if (c === '\\') { out += src[i + 1] ?? ''; i += 2; continue; }
      if (c === '"') inDbl = false;
      i++;
      continue;
    }
    if (c === '"') { inDbl = true; out += c; i++; continue; }
    if (c === "'") {
      // convert opening single quote to double; find matching close.
      out += '"';
      i++;
      let closed = false;
      while (i < src.length) {
        const d = src[i];
        if (d === '\\') { out += d + (src[i + 1] ?? ''); i += 2; continue; }
        if (d === "'") { out += '"'; i++; closed = true; break; }
        out += d;
        i++;
      }
      if (!closed) return src; // give up, let parse fail
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function safeParse(s: string): unknown | undefined {
  try { return JSON.parse(s); } catch { /* ignore */ }
  try { return JSON.parse(repair(s)); } catch { /* ignore */ }
  try { return JSON.parse(completeTruncated(repair(s))); } catch { /* ignore */ }
  try { return JSON.parse(completeTruncated(s)); } catch { /* ignore */ }
  return undefined;
}

export function parseActions(text: string): ParseResult {
  const block = extractBlock(text);
  if (block === null) {
    return { ok: false, draft: null, actions: [], error: 'no action block found' };
  }
  const parsed = safeParse(block);
  if (parsed === undefined || typeof parsed !== 'object' || parsed === null) {
    return { ok: false, draft: null, actions: [], error: 'could not parse JSON' };
  }
  const obj = parsed as Record<string, unknown>;
  const draft = typeof obj.draft === 'string' ? obj.draft : null;
  let actions: ParsedAction[] = [];
  if (Array.isArray(obj.actions)) {
    actions = obj.actions
      .filter((a) => a && typeof a === 'object')
      .map((a) => {
        const o = a as Record<string, unknown>;
        return { tool: String(o.tool ?? ''), args: (o.args && typeof o.args === 'object' ? o.args : {}) as Record<string, unknown> };
      })
      .filter((a) => a.tool.length > 0);
  }
  return { ok: true, draft, actions };
}

// Extract a candidate action block from already-known-malformed text (for tests).
export function rawBlockForTest(text: string): string | null {
  return extractBlock(text);
}
