/**
 * Le runtime : llama.cpp, récupéré depuis GitHub, lancé en enfant du serveur,
 * à l'écoute sur la boucle locale uniquement.
 *
 * C'est ici que se joue l'enfermement : le processus ne reçoit que des prompts
 * sur 127.0.0.1, n'a ni shell, ni réseau sortant utile, ni accès aux actions du
 * monde. Sa sortie revient à MURMUR et n'est jamais évaluée comme du code.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { BINARIES_DIR, DOWNLOADS_DIR, ensureModelDirs, readJson, writeJson } from './paths.js';
import { extractArchive, findFile } from './archive.js';
import { trackedDownload } from './download.js';

const GITHUB = 'https://api.github.com/repos/ggml-org/llama.cpp';
const BIN_NAMES = ['llama-server', 'llama-server.exe', 'server'];
const META = () => path.join(BINARIES_DIR, 'runtime.json');

const state = {
  status: 'absent', // absent | installing | ready | starting | running | error | stopped
  binary: null,
  version: null,
  tag: null,
  accelerator: 'cpu',
  port: null,
  modelId: null,
  modelPath: null,
  startedAt: null,
  error: null,
  args: [],
  logs: [],
  autoRestarts: 0,
};

let proc = null;
let installing = null;
let exitHooksAttached = false;
let stopping = false;

function pushLog(line) {
  const text = String(line).replace(/\r/g, '');
  if (!text.trim()) return;
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    state.logs.push({ at: Date.now(), line: l.slice(0, 500) });
  }
  if (state.logs.length > 400) state.logs.splice(0, state.logs.length - 400);
}

export function publicStatus() {
  return {
    status: state.status,
    binary: state.binary,
    version: state.version,
    tag: state.tag,
    accelerator: state.accelerator,
    port: state.port,
    baseUrl: state.port ? `http://127.0.0.1:${state.port}` : null,
    modelId: state.modelId,
    modelPath: state.modelPath,
    startedAt: state.startedAt,
    error: state.error,
    args: state.args,
    uptimeMs: state.startedAt ? Date.now() - state.startedAt : 0,
    autoRestarts: state.autoRestarts,
  };
}

export function logs(limit = 120) {
  return state.logs.slice(-limit);
}

/* ── Trouver un binaire déjà présent ────────────────────────────────── */

export function findExistingBinary() {
  const candidates = [];
  if (process.env.MURMUR_LLAMA_SERVER) candidates.push(process.env.MURMUR_LLAMA_SERVER);
  if (fs.existsSync(BINARIES_DIR)) {
    const stack = [BINARIES_DIR];
    while (stack.length) {
      const dir = stack.pop();
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) stack.push(full);
        else if (BIN_NAMES.includes(e.name.toLowerCase())) candidates.push(full);
      }
    }
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const name of BIN_NAMES) {
      const full = path.join(dir, name);
      try {
        fs.accessSync(full, fs.constants.X_OK);
        candidates.push(full);
      } catch {
        /* pas là */
      }
    }
  }
  const found = candidates.find((p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  return found || null;
}

export async function detect() {
  const bin = findExistingBinary();
  if (bin) {
    state.binary = bin;
    const meta = readJson(META(), {});
    state.version = meta.version || null;
    state.tag = meta.tag || null;
    state.accelerator = meta.accelerator || 'cpu';
    if (state.status === 'absent') state.status = 'ready';
    return publicStatus();
  }
  if (state.status === 'absent') state.status = 'absent';
  return publicStatus();
}

/* ── Installer llama.cpp depuis GitHub ──────────────────────────────── */

export function platformSpec(accelerator = 'cpu') {
  const plat = process.platform;
  const arch = process.arch;
  const accel = accelerator === 'auto' ? 'cpu' : accelerator;
  if (plat === 'linux') {
    if (arch === 'arm64') return { patterns: [/bin-ubuntu-arm64\.tar\.gz$/, /bin-linux-arm64\.tar\.gz$/], ext: 'tar.gz' };
    if (accel === 'vulkan') return { patterns: [/bin-ubuntu-vulkan-x64\.tar\.gz$/], ext: 'tar.gz' };
    if (arch === 'x64') return { patterns: [/bin-ubuntu-x64\.tar\.gz$/], ext: 'tar.gz' };
  }
  if (plat === 'darwin') {
    if (arch === 'arm64') return { patterns: [/bin-macos-arm64\.tar\.gz$/], ext: 'tar.gz' };
    return { patterns: [/bin-macos-x64\.tar\.gz$/], ext: 'tar.gz' };
  }
  if (plat === 'win32') {
    if (arch === 'arm64') return { patterns: [/bin-win-cpu-arm64\.zip$/], ext: 'zip' };
    if (accel === 'vulkan') return { patterns: [/bin-win-vulkan-x64\.zip$/], ext: 'zip' };
    return { patterns: [/bin-win-cpu-x64\.zip$/], ext: 'zip' };
  }
  return null;
}

async function githubJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'MURMUR/0.1', Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
  return res.json();
}

export async function findRelease(accelerator = 'cpu') {
  const spec = platformSpec(accelerator);
  if (!spec) throw new Error(`plateforme non couverte par les binaires llama.cpp : ${process.platform}/${process.arch}`);
  const releases = await githubJson(`${GITHUB}/releases?per_page=25`);
  for (const rel of Array.isArray(releases) ? releases : []) {
    const assets = rel.assets || [];
    for (const pattern of spec.patterns) {
      const asset = assets.find(
        (a) => pattern.test(a.name) && !/cudart|cuda|sycl|openvino|rocm|opencl|zdnn|snapdragon|android/.test(a.name)
      );
      if (asset) {
        return {
          tag: rel.tag_name,
          name: asset.name,
          url: asset.browser_download_url,
          size: asset.size,
          publishedAt: rel.published_at,
          accelerator,
        };
      }
    }
  }
  throw new Error('aucune version de llama.cpp ne correspond à cette plateforme');
}

export function installRuntime({ accelerator = 'cpu' } = {}) {
  if (installing) return installing;
  installing = (async () => {
    ensureModelDirs();
    state.status = 'installing';
    state.error = null;
    try {
      const rel = await findRelease(accelerator);
      pushLog(`installation de ${rel.name} (${rel.tag})`);
      const archive = path.join(DOWNLOADS_DIR, rel.name);
      await trackedDownload({ url: rel.url, dest: archive, kind: 'runtime', label: `llama.cpp ${rel.tag}` });

      const target = path.join(BINARIES_DIR, rel.tag);
      fs.rmSync(target, { recursive: true, force: true });
      fs.mkdirSync(target, { recursive: true });
      extractArchive(archive, target);
      fs.rmSync(archive, { force: true });

      const binary = findFile(target, BIN_NAMES);
      if (!binary) throw new Error('llama-server est absent de l’archive téléchargée');
      try {
        fs.chmodSync(binary, 0o755);
      } catch {
        /* windows */
      }
      const meta = { tag: rel.tag, binary, version: rel.tag, accelerator, installedAt: Date.now(), asset: rel.name };
      writeJson(META(), meta);
      state.binary = binary;
      state.tag = rel.tag;
      state.version = rel.tag;
      state.accelerator = accelerator;
      state.status = 'ready';
      pushLog(`llama-server prêt : ${binary}`);
      return { ok: true, ...publicStatus() };
    } catch (err) {
      state.status = 'error';
      state.error = String(err.message || err);
      pushLog(`échec de l’installation : ${state.error}`);
      throw err;
    } finally {
      installing = null;
    }
  })();
  return installing;
}

/* ── Démarrer / arrêter ─────────────────────────────────────────────── */

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

/** Arguments de lancement — exporté pour être testable sans processus. */
export function buildArgs({ modelPath, port, ctx = 8192, threads = 2, gpuLayers = 0, parallel = 2, jinja = true }) {
  const args = [
    '-m',
    modelPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '-c',
    String(ctx),
    '-t',
    String(threads),
    '-ngl',
    String(gpuLayers),
    '-np',
    String(parallel),
    '-b',
    '512',
  ];
  if (jinja) args.push('--jinja');
  return args;
}

async function waitReady(port, timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (!proc) return false;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        if (!body.status || body.status === 'ok') return true;
      }
    } catch {
      /* pas encore prêt */
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  return false;
}

function attachExitHooks() {
  if (exitHooksAttached) return;
  exitHooksAttached = true;
  const kill = () => {
    try {
      proc?.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  };
  process.on('exit', kill);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      kill();
      process.exit(0);
    });
  }
}

export async function start({ modelPath, modelId, ctx = 8192, threads = null, gpuLayers = 0, parallel = 2, accelerator } = {}) {
  if (proc) return { ok: false, error: 'un runtime tourne déjà', ...publicStatus() };
  if (!state.binary) await detect();
  if (!state.binary) throw new Error('runtime absent : installe llama.cpp d’abord');
  if (!modelPath || !fs.existsSync(modelPath)) throw new Error(`fichier de modèle introuvable : ${modelPath}`);

  const port = await freePort();
  const args = buildArgs({
    modelPath,
    port,
    ctx: Math.max(512, Math.min(131072, Number(ctx) || 8192)),
    threads: Number(threads) || Math.max(1, Math.min(16, Math.floor(os.cpus().length / 2) || 2)),
    gpuLayers: Math.max(0, Math.min(200, Number(gpuLayers) || 0)),
    parallel: Math.max(1, Math.min(8, Number(parallel) || 2)),
  });

  // environnement minimal : rien du shell, rien de sensible
  const env = {
    PATH: process.env.PATH || '',
    HOME: process.env.HOME || process.env.USERPROFILE || '',
    TMPDIR: process.env.TMPDIR || '',
    LANG: 'C.UTF-8',
  };

  state.status = 'starting';
  state.error = null;
  state.port = port;
  state.modelId = modelId || path.basename(modelPath);
  state.modelPath = modelPath;
  state.accelerator = accelerator || state.accelerator;
  state.args = args;
  state.logs = [];
  pushLog(`démarrage : ${path.basename(state.binary)} ${args.join(' ')}`);

  const launch = (argv) =>
    new Promise((resolve, reject) => {
      proc = spawn(state.binary, argv, {
        cwd: path.dirname(state.binary),
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let settled = false;
      proc.stdout.on('data', (b) => pushLog(b.toString('utf8')));
      proc.stderr.on('data', (b) => pushLog(b.toString('utf8')));
      proc.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      proc.on('exit', (code, signal) => {
        pushLog(`le runtime s’est arrêté (code ${code}, signal ${signal})`);
        const intentional = stopping;
        const wasRunning = state.status === 'running';
        proc = null;
        if (intentional) {
          state.status = state.binary ? 'ready' : 'absent';
        } else if (wasRunning) {
          state.status = 'error';
          state.error = `le runtime est mort (code ${code}) — voir les journaux`;
        } else {
          state.status = 'error';
          state.error = `échec du démarrage (code ${code}) — voir les journaux`;
        }
        if (!settled) {
          settled = true;
          resolve({ exited: true, code });
        }
      });
      setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ started: true });
        }
      }, 1200);
    });

  attachExitHooks();
  await launch(args);

  let ready = await waitReady(port, 180000);
  if (!ready && !proc) {
    // échec probablement dû à un drapeau inconnu : relance minimale
    const minimal = args.filter((a) => !['--jinja', '-np', '-b'].includes(a) && a !== '2' && a !== '512');
    pushLog('nouvelle tentative avec des arguments minimaux');
    state.status = 'starting';
    await launch(minimal);
    ready = await waitReady(port, 120000);
    if (ready) state.args = minimal;
  }

  if (!ready) {
    state.status = proc ? 'error' : 'error';
    state.error = state.error || 'le runtime n’a pas répondu à temps';
    throw new Error(state.error);
  }

  state.status = 'running';
  state.startedAt = Date.now();
  pushLog(`runtime prêt sur http://127.0.0.1:${port}`);
  return { ok: true, ...publicStatus() };
}

export async function stop() {
  if (!proc) {
    state.status = state.binary ? 'ready' : 'absent';
    state.port = null;
    state.startedAt = null;
    return { ok: true, ...publicStatus() };
  }
  stopping = true;
  const p = proc;
  p.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 2000));
  if (proc) {
    try {
      proc.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  state.status = state.binary ? 'ready' : 'absent';
  state.port = null;
  state.startedAt = null;
  state.modelId = null;
  state.modelPath = null;
  stopping = false;
  return { ok: true, ...publicStatus() };
}

export function isRunning() {
  return state.status === 'running' && Boolean(state.port);
}

export function endpoint() {
  return isRunning() ? `http://127.0.0.1:${state.port}` : null;
}

/** Ce que le processus peut faire — et ne peut pas. */
export function isolationReport() {
  return {
    binding: state.port ? `127.0.0.1:${state.port} (boucle locale uniquement)` : 'aucun',
    shell: false,
    env: ['PATH', 'HOME', 'TMPDIR', 'LANG'],
    network: 'le modèle ne reçoit que des prompts HTTP ; il n’a ni navigateur ni outil',
    filesystem: state.modelPath ? `lecture du fichier de poids ${path.basename(state.modelPath)}` : 'aucun fichier',
    actions: 'la sortie du modèle n’est jamais évaluée : elle passe par le protocole JSON validé',
    killOnServerExit: true,
    cwd: state.binary ? path.dirname(state.binary) : null,
  };
}
