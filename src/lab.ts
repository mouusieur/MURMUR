import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import os from 'node:os';

export interface ComputeReport {
  generatedAt: string;
  cpu: { cores: number; model: string; avx512: boolean };
  ram: { totalBytes: number; totalGiB: number };
  gpu: { present: boolean; detail: string };
  disk: { totalBytes: number; freeBytes: number };
  runtime: { node: string; python: string | null };
  network: { huggingfaceReachable: boolean; ms: number | null; error?: string };
  sandbox: { estimatedProcessLifetime: string; notes: string };
  recommendation: { maxParamsBillion: number; suggestedQuant: string; verdict: string };
}

function readInt(path: string): number | null {
  try { return parseInt(readFileSync(path, 'utf8').trim(), 10); } catch { return null; }
}

export function detectMachine(): ComputeReport {
  const cores = os.cpus().length;
  let cpuModel = 'unknown';
  try {
    const info = readFileSync('/proc/cpuinfo', 'utf8');
    const m = info.match(/model name\s*:\s*(.+)/);
    if (m) cpuModel = m[1].trim();
  } catch { /* ignore */ }
  const avx512 = /avx512/.test(readFileSync('/proc/cpuinfo', 'utf8'));

  const memKb = parseInt(
    (readFileSync('/proc/meminfo', 'utf8').match(/MemTotal:\s*(\d+) kB/)?.[1] ?? '0'), 10);
  const totalBytes = memKb * 1024;

  let gpuPresent = false;
  let gpuDetail = 'aucun GPU détecté';
  try {
    const out = execSync('nvidia-smi --query-gpu=name,memory.total --format=csv,noheader', { timeout: 3000 }).toString();
    if (out.trim()) { gpuPresent = true; gpuDetail = out.trim(); }
  } catch { /* no nvidia */ }
  if (!gpuPresent) {
    try {
      const lspci = execSync('lspci 2>/dev/null || true', { timeout: 3000 }).toString();
      const g = lspci.split('\n').find((l) => /vga|3d|display/i.test(l));
      if (g) { gpuPresent = true; gpuDetail = g.trim(); }
    } catch { /* ignore */ }
  }

  const disk = diskSpace();

  const nodeV = process.version;
  let pyV: string | null = null;
  try { pyV = execSync('python3 --version 2>&1').toString().trim() || null; } catch { pyV = null; }

  const net = testNetwork();

  const ramGiB = totalBytes / 1024 ** 3;
  let maxParams = 0.5, sugQuant = 'Q4_K_M';
  if (gpuPresent) { maxParams = 13; sugQuant = 'Q4_K_M'; }
  else if (ramGiB >= 32) { maxParams = 7; sugQuant = 'Q4_K_M'; }
  else if (ramGiB >= 16) { maxParams = 3; sugQuant = 'Q4_K_M'; }
  else if (ramGiB >= 8) { maxParams = 1.5; sugQuant = 'Q4_K_S'; }
  else { maxParams = 0.5; sugQuant = 'Q4_0'; }

  const verdict = gpuPresent
    ? `GPU disponible — modèles jusqu'à ~${maxParams}B en ${sugQuant} recommandés.`
    : `CPU uniquement, ${ramGiB.toFixed(1)} GiB RAM — limitez-vous à ≤ ${maxParams}B en ${sugQuant}. ` +
      `Un petit modèle (≤0.5B) peut tourner en CPU mais lentement.`;

  return {
    generatedAt: new Date().toISOString(),
    cpu: { cores, model: cpuModel, avx512 },
    ram: { totalBytes, totalGiB: +ramGiB.toFixed(2) },
    gpu: { present: gpuPresent, detail: gpuDetail },
    disk,
    runtime: { node: nodeV, python: pyV },
    network: net,
    sandbox: {
      estimatedProcessLifetime: 'processus d\'arrière-plan viables pendant toute la session (voir COMPUTE_REPORT.md)',
      notes: 'Le sandbox est jetable : tout l\'état du projet doit résider dans le dépôt.',
    },
    recommendation: { maxParamsBillion: maxParams, suggestedQuant: sugQuant, verdict },
  };
}

function diskSpace() {
  try {
    const out = execSync('df -B1 / 2>/dev/null || true', { timeout: 3000 }).toString().trim().split('\n');
    const line = out[out.length - 1].split(/\s+/);
    return { totalBytes: parseInt(line[1], 10), freeBytes: parseInt(line[3], 10) };
  } catch {
    return { totalBytes: 0, freeBytes: 0 };
  }
}

function testNetwork() {
  const start = Date.now();
  try {
    const res = execSync('curl -sI -m 6 https://huggingface.co 2>&1 | head -1', { timeout: 8000 }).toString();
    const ok = /200/.test(res);
    return { huggingfaceReachable: ok, ms: Date.now() - start };
  } catch (e: any) {
    return { huggingfaceReachable: false, ms: null, error: String(e?.message ?? e) };
  }
}
