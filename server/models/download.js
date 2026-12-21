/**
 * Téléchargement des poids : reprise, vérification d'empreinte, multipart,
 * progression temps réel. Écrit dans models/ avec des fichiers .part tant que
 * ce n'est pas fini — un fichier installé est un fichier complet et vérifié.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeId } from '../util.js';

const jobs = new Map();
let notify = () => {};
let lastEmit = 0;

export function setNotifier(fn) {
  notify = fn;
}

function publicJob(job) {
  const { controller, ...rest } = job;
  return { ...rest, eta: estimate(job), speed: Math.round(job.speed || 0) };
}

function estimate(job) {
  if (!job.size || !job.speed) return null;
  const remaining = Math.max(0, job.size - job.received);
  return Math.round(remaining / Math.max(1, job.speed));
}

function emit(job, force = false) {
  const now = Date.now();
  if (!force && now - lastEmit < 300) return;
  lastEmit = now;
  try {
    notify(publicJob(job));
  } catch {
    /* ignore */
  }
}

export function listJobs() {
  return [...jobs.values()].map(publicJob).sort((a, b) => b.startedAt - a.startedAt);
}

export function getJob(id) {
  return jobs.get(id) ? publicJob(jobs.get(id)) : null;
}

export function cancelJob(id) {
  const job = jobs.get(id);
  if (!job || job.status === 'done') return false;
  job.cancelled = true;
  try {
    job.controller?.abort();
  } catch {
    /* ignore */
  }
  job.status = 'cancelled';
  emit(job, true);
  return true;
}

export function pruneJobs(keep = 40) {
  const done = [...jobs.values()]
    .filter((j) => ['done', 'error', 'cancelled'].includes(j.status))
    .sort((a, b) => b.finishedAt - a.finishedAt);
  for (const j of done.slice(keep)) jobs.delete(j.id);
}

/** Télécharge un fichier avec reprise et vérification. */
export async function downloadFile(url, dest, { size = null, sha256 = null, token = null, job = null, signal = null, timeoutMs = 120000 } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let existing = 0;
  try {
    existing = fs.statSync(part).size;
  } catch {
    existing = 0;
  }
  if (size && existing === size) {
    if (job) {
      job.received = size;
      job.size = size;
    }
    return { resumed: true, bytes: size, verified: await verifyFile(part, sha256).catch(() => false) };
  }

  const headers = { 'User-Agent': 'MURMUR/0.1' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (existing > 0) headers.Range = `bytes=${existing}-`;

  const ctrl = new AbortController();
  let idle = null;
  const resetIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => ctrl.abort(new Error('délai dépassé : plus rien ne télécharge')), timeoutMs);
  };
  resetIdle();
  const onAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });

  let res;
  try {
    res = await fetch(url, { headers, signal: ctrl.signal, redirect: 'follow' });
  } catch (err) {
    clearTimeout(idle);
    throw new Error(`connexion impossible à ${url} — ${err.message}`);
  }

  if (res.status === 416) {
    // le serveur estime que le .part est déjà complet
    clearTimeout(idle);
    return { resumed: true, bytes: existing, verified: await verifyFile(part, sha256).catch(() => false) };
  }
  if (!res.ok) {
    clearTimeout(idle);
    throw new Error(`HTTP ${res.status} ${res.statusText} sur ${url}`);
  }
  const resuming = res.status === 206;
  if (!resuming && existing > 0) existing = 0;

  const total = size || (res.headers.get('content-length') ? Number(res.headers.get('content-length')) + existing : null);
  if (job) {
    job.received = existing;
    job.size = total;
    job.status = 'downloading';
    job.resumed = resuming;
    emit(job, true);
  }

  const out = fs.createWriteStream(part, { flags: resuming ? 'a' : 'w' });
  let received = existing;
  let windowStart = Date.now();
  let windowBytes = received;
  const reader = res.body?.getReader();

  try {
    if (!reader) throw new Error('réponse sans corps');
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resetIdle();
      await new Promise((resolve, reject) => {
        out.write(Buffer.from(value), (err) => (err ? reject(err) : resolve()));
      });
      received += value.byteLength;
      const elapsed = Date.now() - windowStart;
      if (elapsed > 900) {
        const speed = ((received - windowBytes) * 1000) / elapsed;
        windowStart = Date.now();
        windowBytes = received;
        if (job) {
          job.received = received;
          job.speed = speed;
          emit(job);
        }
      }
    }
  } catch (err) {
    clearTimeout(idle);
    if (job) {
      job.status = 'error';
      job.error = job.cancelled ? 'annulé' : String(err.message || err);
      job.finishedAt = Date.now();
      emit(job, true);
    }
    throw err;
  } finally {
    clearTimeout(idle);
    if (signal) signal.removeEventListener('abort', onAbort);
    await new Promise((r) => out.end(r));
  }

  if (job) {
    job.received = received;
    job.speed = 0;
    job.status = 'verifying';
    emit(job, true);
  }
  const verified = await verifyFile(part, sha256);
  if (sha256 && !verified) {
    fs.rmSync(part, { force: true });
    throw new Error('empreinte sha256 invalide — fichier supprimé, retente le téléchargement');
  }
  fs.renameSync(part, dest);
  return { resumed: resuming, bytes: received, verified };
}

export function verifyFile(file, sha256) {
  return new Promise((resolve, reject) => {
    if (!sha256) return resolve(null);
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (c) => hash.update(c));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase() === String(sha256).toLowerCase()));
  });
}

/**
 * Lance un téléchargement de modèle (une ou plusieurs parties).
 * @param {{modelId:string, repo:string, files:Array<{name:string,size:number,sha256:string}>, urls:Array<string>, destDir:string, token?:string, label?:string}} spec
 */
export function startModelDownload(spec) {
  const job = {
    id: makeId('dl'),
    kind: 'model',
    modelId: spec.modelId,
    repo: spec.repo,
    label: spec.label || spec.repo,
    files: spec.files.map((f) => f.name),
    fileIndex: 0,
    received: 0,
    size: spec.files.reduce((s, f) => s + (f.size || 0), 0) || null,
    speed: 0,
    status: 'queued',
    startedAt: Date.now(),
    finishedAt: null,
    error: null,
    cancelled: false,
    controller: new AbortController(),
  };
  jobs.set(job.id, job);
  emit(job, true);

  (async () => {
    try {
      const saved = [];
      for (let i = 0; i < spec.files.length; i++) {
        if (job.cancelled) throw new Error('annulé');
        const f = spec.files[i];
        job.fileIndex = i;
        job.currentFile = f.name;
        emit(job, true);
        const dest = path.join(spec.destDir, path.basename(f.name));
        const out = await downloadFile(spec.urls[i], dest, {
          size: f.size,
          sha256: f.sha256,
          token: spec.token,
          job,
          signal: job.controller.signal,
        });
        saved.push({ name: path.basename(f.name), size: f.size || fs.statSync(dest).size, sha256: f.sha256 || null, verified: out.verified });
        await new Promise((r) => setTimeout(r, 0));
      }
      job.status = 'done';
      job.finishedAt = Date.now();
      job.saved = saved;
      emit(job, true);
      spec.onDone?.(saved);
    } catch (err) {
      job.status = job.cancelled ? 'cancelled' : 'error';
      job.error = String(err.message || err);
      job.finishedAt = Date.now();
      emit(job, true);
    } finally {
      pruneJobs();
    }
  })();

  return publicJob(job);
}

/** Téléchargement suivi (binaire de runtime, archive) : progression visible. */
export async function trackedDownload({ url, dest, kind = 'file', label = '', timeoutMs = 900000 }) {
  const job = {
    id: makeId('dl'),
    kind,
    label,
    modelId: null,
    received: 0,
    size: null,
    speed: 0,
    status: 'queued',
    startedAt: Date.now(),
    finishedAt: null,
    error: null,
    cancelled: false,
    controller: new AbortController(),
  };
  jobs.set(job.id, job);
  emit(job, true);
  try {
    const out = await downloadFile(url, dest, { job, signal: job.controller.signal, timeoutMs });
    job.status = 'done';
    job.finishedAt = Date.now();
    emit(job, true);
    return out;
  } catch (err) {
    job.status = job.cancelled ? 'cancelled' : 'error';
    job.error = String(err.message || err);
    job.finishedAt = Date.now();
    emit(job, true);
    throw err;
  } finally {
    pruneJobs();
  }
}

/** Téléchargement simple (binaires du runtime), sans registre de modèles. */
export async function downloadTo(url, dest, opts = {}) {
  return downloadFile(url, dest, { ...opts, job: null });
}
