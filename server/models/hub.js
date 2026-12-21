/**
 * Hugging Face : résolution d'un dépôt en fichiers GGUF, choix du quant,
 * construction des URLs. Aucun poids n'est téléchargé ici — seulement le
 * manifeste. Miroirs possibles pour les réseaux où HF est lent ou bloqué.
 */

export const MIRRORS = {
  huggingface: { label: 'Hugging Face', base: 'https://huggingface.co', api: 'https://huggingface.co' },
  mirror: { label: 'hf-mirror.com (miroir)', base: 'https://hf-mirror.com', api: 'https://hf-mirror.com' },
};

export function mirrorConfig(name = 'huggingface') {
  return MIRRORS[name] || MIRRORS.huggingface;
}

function headers(token) {
  const h = { 'User-Agent': 'MURMUR/0.1 (+local)' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

/** Liste les fichiers d'un dépôt (nom, taille, sha256 pour les fichiers LFS). */
export async function listRepo(repo, { mirror = 'huggingface', token, timeoutMs = 20000 } = {}) {
  const api = mirrorConfig(mirror).api;
  const url = `${api}/api/models/${repo}?blobs=true`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: headers(token), signal: ctrl.signal });
    if (res.status === 401 || res.status === 404) {
      const hint =
        res.status === 401
          ? 'dépôt privé ou sous licence : un jeton Hugging Face est nécessaire'
          : 'dépôt introuvable (nom exact ? ex. bartowski/Qwen2.5-7B-Instruct-GGUF)';
      throw new Error(`${hint} (${repo})`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
    const data = await res.json();
    const siblings = data.siblings || [];
    const files = siblings
      .filter((s) => /\.gguf$/i.test(s.rfilename || ''))
      .map((s) => ({
        name: s.rfilename,
        size: s.size ?? s.lfs?.size ?? null,
        sha256: s.lfs?.sha256 || s.lfs?.oid || null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      repo,
      id: data.id || repo,
      gated: Boolean(data.gated),
      downloads: data.downloads || 0,
      likes: data.likes || 0,
      files,
      quants: groupQuants(files),
      mirror,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** « …-Q4_K_M.gguf » → Q4_K_M ; fichiers multipart regroupés. */
export function quantOf(name) {
  const m = /(IQ\d+_[A-Z0-9_]+|Q\d+_K_[MSL]|Q\d+_K|Q\d+_\d+|Q\d+|F16|BF16|F32)/i.exec(name);
  return m ? m[1].toUpperCase() : 'autre';
}

export function partInfo(name) {
  const m = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(name);
  return m ? { index: Number(m[1]), total: Number(m[2]) } : null;
}

export function groupQuants(files) {
  const groups = new Map();
  for (const f of files) {
    const quant = quantOf(f.name);
    const part = partInfo(f.name);
    // un dépôt peut fournir le même quant en fichier unique ET en plusieurs
    // parties : ce sont deux options de téléchargement distinctes.
    const key = part ? `${quant}:multipart` : `${quant}:single`;
    if (!groups.has(key)) groups.set(key, { quant, parts: [], size: 0 });
    const g = groups.get(key);
    g.parts.push({ ...f, part });
    if (f.size) g.size += f.size;
  }
  for (const g of groups.values()) {
    g.parts.sort((a, b) => (a.part?.index ?? 0) - (b.part?.index ?? 0));
    g.multipart = (g.parts[0]?.part?.total ?? 1) > 1;
    if (g.parts[0]?.part) g.files = g.parts[0].part.total;
  }
  return [...groups.values()].sort((a, b) => a.size - b.size);
}

// échelle de qualité, du plus agressif au plus fidèle
const QUANT_LADDER = ['Q2_K', 'Q3_K_M', 'Q3_K_S', 'IQ3_XS', 'IQ4_XS', 'Q4_K_S', 'Q4_K_M', 'Q5_K_M', 'Q6_K', 'Q8_0', 'F16', 'BF16'];

/** Choisit le meilleur quant disponible selon la préférence et la place disque. */
export function chooseQuant(quants, { prefer = 'Q4_K_M', maxBytes = null } = {}) {
  const usable = quants.filter((q) => q.parts.length && (!maxBytes || !q.size || q.size <= maxBytes));
  if (!usable.length) return null;
  const exact = usable.filter((q) => q.quant === prefer);
  if (exact.length) return exact.sort((a, b) => a.parts.length - b.parts.length)[0];
  // sinon : le quant le plus proche sur l'échelle de qualité, à taille égale le
  // fichier unique (plus simple à reprendre s'il est interrompu)
  const target = QUANT_LADDER.indexOf(prefer);
  const rank = (q) => {
    const i = QUANT_LADDER.indexOf(q.quant);
    if (i === -1) return 999;
    return target === -1 ? i : Math.abs(i - target);
  };
  return [...usable].sort(
    (a, b) => rank(a) - rank(b) || a.parts.length - b.parts.length || (a.size || 0) - (b.size || 0)
  )[0];
}

export function fileUrl(repo, fileName, { mirror = 'huggingface' } = {}) {
  const base = mirrorConfig(mirror).base;
  const clean = fileName.replace(/^\/+/, '');
  return `${base}/${repo}/resolve/main/${clean}?download=true`;
}

/** Recherche de dépôts GGUF (utile quand on ne connaît pas le nom exact). */
export async function searchRepos(query, { mirror = 'huggingface', token, limit = 20, timeoutMs = 20000 } = {}) {
  const api = mirrorConfig(mirror).api;
  const url = `${api}/api/models?search=${encodeURIComponent(query)}&filter=gguf&sort=downloads&direction=-1&limit=${limit}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: headers(token), signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return (Array.isArray(data) ? data : []).map((m) => ({
      id: m.id,
      downloads: m.downloads || 0,
      likes: m.likes || 0,
      tags: (m.tags || []).filter((t) => /gguf|license/i.test(t)).slice(0, 4),
    }));
  } finally {
    clearTimeout(timer);
  }
}

/** Vérifie que le hub est joignable (et rapide à répondre). */
export async function pingHub({ mirror = 'huggingface', token, timeoutMs = 6000 } = {}) {
  const api = mirrorConfig(mirror).api;
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${api}/api/models?limit=1`, { headers: headers(token), signal: ctrl.signal });
    return { ok: res.ok, status: res.status, ms: Date.now() - t0, mirror };
  } catch (err) {
    return { ok: false, error: String(err.message || err), mirror };
  } finally {
    clearTimeout(timer);
  }
}

export function humanBytes(n) {
  if (!n && n !== 0) return '—';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let v = Number(n);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}
