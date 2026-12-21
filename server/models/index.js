/**
 * Le garde-manger : modèles installés sur le disque, catalogue conseillé,
 * installation depuis le hub, import d'un fichier ou d'une URL.
 */
import fs from 'node:fs';
import path from 'node:path';
import { INDEX_FILE, MODELS_DIR, ensureModelDirs, readJson, writeJson } from './paths.js';
import { chooseQuant, fileUrl, humanBytes, listRepo, mirrorConfig, pingHub, searchRepos } from './hub.js';
import { cancelJob as cancelDownload, getJob, listJobs, startModelDownload } from './download.js';
import { slugify } from '../util.js';

const CATALOG_FILE = new URL('../../config/models-catalog.json', import.meta.url);

export function catalog() {
  return readJson(CATALOG_FILE, { models: [], advice: [] });
}

export function index() {
  return readJson(INDEX_FILE, { version: 1, models: {} });
}

function saveIndex(idx) {
  writeJson(INDEX_FILE, idx);
}

export function listInstalled() {
  ensureModelDirs();
  const idx = index();
  const installed = Object.values(idx.models || {});
  // fichiers .gguf posés à la main dans un sous-dossier, hors modèles connus
  const known = new Set(
    installed.flatMap((m) => (m.files || []).map((f) => path.resolve(MODELS_DIR, m.id, f.name)))
  );
  const registeredDirs = new Set(installed.map((m) => path.resolve(MODELS_DIR, m.id)));
  const manual = [];
  const stack = [MODELS_DIR];
  while (stack.length) {
    const dir = stack.pop();
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'runtime' && e.name !== 'downloads') stack.push(full);
      } else if (/^\.gguf$/i.test(path.extname(e.name))) {
        const abs = path.resolve(full);
        const parent = path.dirname(abs);
        if (known.has(abs) || registeredDirs.has(parent) || parent === path.resolve(MODELS_DIR)) continue;
        manual.push({ name: e.name, path: abs, size: fs.statSync(abs).size, dir: parent });
      }
    }
  }
  const orphans = manual.map((m) => ({
    id: `local-${slugify(path.basename(m.path, '.gguf'))}`,
    label: path.basename(m.path, '.gguf'),
    repo: null,
    quant: 'local',
    size: m.size,
    path: m.path,
    files: [{ name: path.basename(m.path), size: m.size }],
    installedAt: fs.statSync(m.path).mtimeMs,
    manual: true,
  }));
  return [...installed, ...orphans].sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0));
}

export function findInstalled(id) {
  return listInstalled().find((m) => m.id === id) || null;
}

export function mainFile(model) {
  if (!model) return null;
  if (model.path && fs.existsSync(model.path)) return model.path;
  const dir = path.join(MODELS_DIR, model.id);
  const files = (model.files || []).map((f) => path.join(dir, f.name)).filter((f) => fs.existsSync(f));
  return files[0] || null;
}

export function disk() {
  try {
    const st = fs.statfsSync(MODELS_DIR);
    const free = Number(st.bavail) * Number(st.bsize);
    const total = Number(st.blocks) * Number(st.bsize);
    return { free, total, freeLabel: humanBytes(free), totalLabel: humanBytes(total) };
  } catch {
    return { free: null, total: null, freeLabel: '—', totalLabel: '—' };
  }
}

export function usage() {
  let bytes = 0;
  const stack = [MODELS_DIR];
  if (!fs.existsSync(MODELS_DIR)) return { bytes: 0, label: '0 o' };
  while (stack.length) {
    const dir = stack.pop();
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (!/\.part$/.test(e.name)) {
        try {
          bytes += fs.statSync(full).size;
        } catch {
          /* ignore */
        }
      }
    }
  }
  return { bytes, label: humanBytes(bytes) };
}

/* ── Installer un modèle ────────────────────────────────────────────── */

export async function install({ repo, quant = 'Q4_K_M', mirror = 'huggingface', token = null, label = null }) {
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new Error('dépôt invalide (attendu : propriétaire/nom, ex. bartowski/Qwen2.5-7B-Instruct-GGUF)');
  }
  const remote = await listRepo(repo, { mirror, token });
  if (!remote.files.length) throw new Error(`aucun fichier GGUF dans ${repo}`);
  const group = chooseQuant(remote.quants, { prefer: quant, maxBytes: disk().free ? disk().free * 0.95 : null });
  if (!group) throw new Error(`pas de quant ${quant} disponible et assez de place (dispo : ${remote.quants.map((q) => q.quant).join(', ')})`);

  const id = `${slugify(repo.split('/').pop())}-${slugify(group.quant)}`;
  const destDir = path.join(MODELS_DIR, id);
  fs.mkdirSync(destDir, { recursive: true });
  const files = group.parts.map((p) => ({ name: p.name, size: p.size, sha256: p.sha256 }));
  const urls = files.map((f) => fileUrl(repo, f.name, { mirror }));

  const job = startModelDownload({
    modelId: id,
    repo,
    files,
    urls,
    destDir,
    token,
    label: label || `${repo.split('/').pop()} · ${group.quant}`,
    onDone: (saved) => {
      const idx = index();
      idx.models[id] = {
        id,
        label: label || `${repo.split('/').pop()} ${group.quant}`,
        repo,
        quant: group.quant,
        mirror,
        files: saved,
        size: saved.reduce((s, f) => s + (f.size || 0), 0),
        installedAt: Date.now(),
        license: remote.license || null,
        gated: remote.gated || false,
      };
      saveIndex(idx);
    },
  });

  return { job, id, quant: group.quant, size: group.size, files: files.map((f) => f.name), mirror: mirrorConfig(mirror).label };
}

/** Importe un fichier déjà présent sur le disque (chemin absolu). */
export function importLocalFile(filePath, label = null) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('fichier introuvable');
  if (!/\.gguf$/i.test(filePath)) throw new Error('seuls les fichiers .gguf sont acceptés');
  const base = path.basename(filePath, '.gguf');
  const id = `local-${slugify(base)}`;
  const destDir = path.join(MODELS_DIR, id);
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, path.basename(filePath));
  if (path.resolve(dest) !== path.resolve(filePath)) fs.copyFileSync(filePath, dest);
  const idx = index();
  idx.models[id] = {
    id,
    label: label || base,
    repo: null,
    quant: 'local',
    files: [{ name: path.basename(dest), size: fs.statSync(dest).size }],
    size: fs.statSync(dest).size,
    installedAt: Date.now(),
  };
  saveIndex(idx);
  return idx.models[id];
}

/** Importe depuis une URL directe (miroir, CDN, serveur perso). */
export async function importUrl({ url, label = null }) {
  if (!/^https?:\/\//i.test(url || '')) throw new Error('URL invalide');
  const name = decodeURIComponent(url.split('?')[0].split('/').pop() || 'modele.gguf');
  if (!/\.gguf$/i.test(name)) throw new Error('l’URL doit pointer vers un fichier .gguf');
  const id = `url-${slugify(path.basename(name, '.gguf'))}`;
  const destDir = path.join(MODELS_DIR, id);
  fs.mkdirSync(destDir, { recursive: true });
  const { startModelDownload: start } = await import('./download.js');
  const job = start({
    modelId: id,
    repo: url,
    files: [{ name, size: null, sha256: null }],
    urls: [url],
    destDir,
    label: label || name,
    onDone: (saved) => {
      const idx = index();
      idx.models[id] = {
        id,
        label: label || path.basename(name, '.gguf'),
        repo: null,
        quant: 'import',
        url,
        files: saved,
        size: saved.reduce((s, f) => s + (f.size || 0), 0),
        installedAt: Date.now(),
      };
      saveIndex(idx);
    },
  });
  return { job, id };
}

export function remove(id) {
  const idx = index();
  const model = idx.models[id];
  const dir = path.join(MODELS_DIR, id);
  if (dir.startsWith(MODELS_DIR) && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  if (model) {
    delete idx.models[id];
    saveIndex(idx);
    return true;
  }
  return fs.existsSync(dir);
}

export function cancelJob(id) {
  return cancelDownload(id);
}

export function jobs() {
  return listJobs();
}

export function job(id) {
  return getJob(id);
}

export const hub = { ping: pingHub, search: searchRepos, listRepo, mirrors: { huggingface: mirrorConfig('huggingface'), mirror: mirrorConfig('mirror') } };

export function summary() {
  const installed = listInstalled();
  return {
    dir: MODELS_DIR,
    installed,
    installedBytes: installed.reduce((s, m) => s + (m.size || 0), 0),
    usage: usage(),
    disk: disk(),
    jobs: jobs(),
    catalog: catalog(),
  };
}
