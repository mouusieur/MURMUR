/* Petites briques utilitaires partagées. */

let SEQ = 0;

export function makeId(prefix) {
  SEQ = (SEQ + 1) % 1e9;
  return `${prefix}_${Date.now().toString(36).slice(-5)}${SEQ.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export const now = () => Date.now();

export function clamp(n, min = 0, max = 1) {
  const x = Number(n);
  if (!Number.isFinite(x)) return min;
  return Math.min(max, Math.max(min, x));
}

export function rand(min, max) {
  return Math.random() * (max - min) + min;
}

export function randInt(min, max) {
  return Math.floor(rand(min, max + 1));
}

export function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function truncate(str, n = 240) {
  const s = String(str ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function slugify(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
}

/** Extrait le premier objet JSON équilibré d'un texte de modèle (tolérant). */
export function parseJsonLoose(text) {
  if (!text) return null;
  if (typeof text === 'object') return text;
  let s = String(text).trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const start = s.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        const raw = s.slice(start, i + 1);
        try {
          return JSON.parse(raw);
        } catch {
          try {
            return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1').replace(/'/g, '"'));
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

/** Distance de Levenshtein minimale, pour rapprocher un id/handle mal recopié. */
export function similar(a, b) {
  a = String(a || '').toLowerCase();
  b = String(b || '').toLowerCase();
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return 1 - dp[m][n] / Math.max(m, n);
}

/** Résout une référence floue (id court, handle, nom de sub) vers une entité. */
export function resolveRef(ref, items, keyFns) {
  if (!ref) return null;
  const r = String(ref).trim();
  for (const keyFn of keyFns) {
    const found = items.find((it) => keyFn(it) === r);
    if (found) return found;
  }
  let best = null;
  let bestScore = 0;
  for (const it of items) {
    for (const keyFn of keyFns) {
      const score = similar(r.replace(/^[rs]_/, ''), String(keyFn(it) || '').replace(/^[rs]_/, ''));
      if (score > bestScore) {
        bestScore = score;
        best = it;
      }
    }
  }
  return bestScore >= 0.82 ? best : null;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function hoursAgo(ts) {
  return Math.round((Date.now() - ts) / 3600000);
}

export function dayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}
