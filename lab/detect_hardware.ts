import os from 'node:os';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { HardwareReport, InferenceStrategy } from '../src/shared/types.js';

function tryExec(cmd: string, args: string[], timeout = 3000): string | null {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function whichTool(name: string): string | null {
  const res = tryExec('which', [name], 1500);
  return res ? res.split('\n')[0] : null;
}

function readMemInfo(): { totalBytes: number; availableBytes: number; swapTotalBytes: number } {
  const totalBytes = os.totalmem();
  let availableBytes = os.freemem();
  let swapTotalBytes = 0;

  if (process.platform === 'linux' && fs.existsSync('/proc/meminfo')) {
    const raw = fs.readFileSync('/proc/meminfo', 'utf8');
    const availMatch = raw.match(/^MemAvailable:\s+(\d+)\s+kB/m);
    if (availMatch) availableBytes = Number(availMatch[1]) * 1024;
    const swapMatch = raw.match(/^SwapTotal:\s+(\d+)\s+kB/m);
    if (swapMatch) swapTotalBytes = Number(swapMatch[1]) * 1024;
  }
  return { totalBytes, availableBytes, swapTotalBytes };
}

function readDiskInfo(mount = process.cwd()): { mount: string; totalBytes: number; freeBytes: number } {
  try {
    const stat = fs.statfsSync(mount);
    return {
      mount,
      totalBytes: Number(stat.blocks) * Number(stat.bsize),
      freeBytes: Number(stat.bavail) * Number(stat.bsize),
    };
  } catch {
    return { mount, totalBytes: 0, freeBytes: 0 };
  }
}

function readPhysicalCores(): number | null {
  if (process.platform === 'linux') {
    const out = tryExec('lscpu', []);
    if (out) {
      const coresPerSocket = out.match(/^Core\(s\) per socket:\s*(\d+)/m);
      const sockets = out.match(/^Socket\(s\):\s*(\d+)/m);
      if (coresPerSocket && sockets) {
        return Number(coresPerSocket[1]) * Number(sockets[1]);
      }
    }
  }
  return null;
}

function detectGpu(): HardwareReport['gpu'] {
  const devices: HardwareReport['gpu']['devices'] = [];

  const nvidiaOut = tryExec('nvidia-smi', [
    '--query-gpu=name,memory.total',
    '--format=csv,noheader,nounits',
  ]);
  if (nvidiaOut) {
    for (const line of nvidiaOut.split('\n').filter(Boolean)) {
      const [name, mem] = line.split(',').map((s) => s.trim());
      devices.push({
        name: name || 'NVIDIA GPU',
        vram_mb: mem && !Number.isNaN(Number(mem)) ? Number(mem) : null,
        vendor: 'NVIDIA',
      });
    }
    return {
      detected: devices.length > 0,
      summary: devices.map((d) => `${d.name}${d.vram_mb ? ` (${d.vram_mb} MiB)` : ''}`).join(', '),
      devices,
    };
  }

  const rocmOut = tryExec('rocm-smi', ['--showproductname', '--csv']);
  if (rocmOut && rocmOut.includes(',')) {
    return {
      detected: true,
      summary: 'GPU AMD ROCm détecté (exécutez rocm-smi pour le détail VRAM)',
      devices: [{ name: 'AMD ROCm GPU', vram_mb: null, vendor: 'AMD' }],
    };
  }

  if (process.platform === 'darwin' && os.arch() === 'arm64') {
    const chip = tryExec('sysctl', ['-n', 'machdep.cpu.brand_string']) ?? 'Apple Silicon';
    return {
      detected: true,
      summary: `${chip} (mémoire unifiée Metal)`,
      devices: [{ name: chip, vram_mb: Math.round(os.totalmem() / (1024 * 1024)), vendor: 'Apple' }],
    };
  }

  return {
    detected: false,
    summary: 'Aucun GPU détecté (inférence CPU uniquement)',
    devices: [],
  };
}

function buildRecommendation(
  ramGb: number,
  diskFreeGb: number,
  gpu: HardwareReport['gpu'],
): HardwareReport['recommendation'] {
  const maxVramGb = gpu.devices.reduce((acc, d) => Math.max(acc, (d.vram_mb ?? 0) / 1024), 0);
  const notes: string[] = [];
  let tier: HardwareReport['recommendation']['tier'] = 'minimal-cpu';
  let maxSingle = '0.5B–1.5B (Q4_K_M)';
  let twoParallel = false;
  let strategy: InferenceStrategy = 'sequential';

  if (maxVramGb >= 20) {
    tier = 'high-gpu';
    maxSingle = '14B–32B (Q4_K_M) ou 7B–8B (FP16/Q8)';
    twoParallel = true;
    strategy = 'per-model';
    notes.push('VRAM suffisante pour servir deux modèles 3B–8B quantifiés simultanément.');
  } else if (maxVramGb >= 10) {
    tier = 'mid-gpu';
    maxSingle = '7B–14B (Q4_K_M)';
    twoParallel = maxVramGb >= 12;
    strategy = twoParallel ? 'per-model' : 'sequential';
    notes.push('Deux modèles 3B–4B Q4_K_M peuvent cohabiter ; au-delà, privilégier la file séquentielle.');
  } else if (maxVramGb >= 4) {
    tier = 'entry-gpu';
    maxSingle = '3B–7B (Q4_K_M)';
    twoParallel = false;
    strategy = 'sequential';
    notes.push('Un modèle à la fois sur GPU avec file séquentielle équitable.');
  } else if (ramGb >= 12) {
    tier = 'small-cpu';
    maxSingle = '1.5B–3B (Q4_K_M) sur CPU';
    twoParallel = false;
    strategy = 'sequential';
    notes.push('Sans GPU, un seul serveur local en file séquentielle est recommandé pour éviter la saturation CPU/RAM.');
  } else {
    tier = 'minimal-cpu';
    maxSingle = '0.5B–1.5B (Q4_K_M) sur CPU uniquement (très lent : ~2–8 tok/s)';
    twoParallel = false;
    strategy = 'sequential';
    notes.push(
      `RAM totale limitée (${ramGb.toFixed(1)} Go), pas de GPU : ne pas charger deux modèles simultanément.`,
    );
    notes.push(
      'Un seul serveur llama-server avec un modèle ultra-compact (0.5B–1.5B Q4_K_M) et une file séquentielle équitable est réaliste — sinon le fournisseur factice déterministe pour développer et tester.',
    );
  }

  if (diskFreeGb < 10) {
    notes.push(`Disque libre faible (${diskFreeGb.toFixed(1)} Go) : prévoir de la place avant tout téléchargement de poids.`);
  }

  return {
    tier,
    max_single_model_params: maxSingle,
    two_distinct_models_parallel: twoParallel,
    recommended_strategy: strategy,
    notes,
    hardware_for_two_3b_to_8b:
      'Recommandé : GPU NVIDIA 16–24 Go VRAM (ou Apple Silicon 24–32 Go mémoire unifiée), 32 Go RAM, 50 Go SSD libre.',
    hardware_for_mergekit_fusion:
      'Recommandé pour fusionner deux modèles 3B–8B (FP16/BF16 avec mergekit SLERP/TIES) : 32–64 Go RAM, GPU 16–24 Go VRAM conseillé pour l’inférence/conversion, 40–80 Go SSD libre.',
  };
}

export function detectHardware(): HardwareReport {
  const cpus = os.cpus();
  const mem = readMemInfo();
  const disk = readDiskInfo();
  const gpu = detectGpu();

  const ramGb = mem.totalBytes / 1024 ** 3;
  const diskFreeGb = disk.freeBytes / 1024 ** 3;

  const tools: Record<string, string | null> = {
    node: whichTool('node'),
    python3: whichTool('python3'),
    'llama-server': whichTool('llama-server'),
    ollama: whichTool('ollama'),
    vllm: whichTool('vllm'),
    'mergekit-yaml': whichTool('mergekit-yaml'),
    'huggingface-cli': whichTool('huggingface-cli'),
    cmake: whichTool('cmake'),
    gcc: whichTool('gcc'),
    curl: whichTool('curl'),
  };

  return {
    detected_at: new Date().toISOString(),
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    cpu: {
      model: cpus[0]?.model ?? 'Inconnu',
      logical_cores: cpus.length,
      physical_cores: readPhysicalCores(),
    },
    memory: {
      total_bytes: mem.totalBytes,
      available_bytes: mem.availableBytes,
      swap_total_bytes: mem.swapTotalBytes,
    },
    disk: {
      mount: disk.mount,
      total_bytes: disk.totalBytes,
      free_bytes: disk.freeBytes,
    },
    gpu,
    tools,
    recommendation: buildRecommendation(ramGb, diskFreeGb, gpu),
    sandbox_network_note:
      "Aucun téléchargement de poids n'est déclenché automatiquement par detect_hardware. Dans un sandbox restreint (accès sortant limité à GitHub/npm/PyPI), les dépôts Hugging Face et Ollama ne sont pas joignables.",
  };
}

function fmtGb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(2)} Go`;
}

export function formatHardwareReportText(r: HardwareReport): string {
  const lines = [
    '=== RAPPORT MATÉRIEL MURMUR ===',
    `Date : ${r.detected_at}`,
    `Plateforme : ${r.platform} (${r.arch})`,
    `CPU : ${r.cpu.model} — ${r.cpu.logical_cores} threads logiques${r.cpu.physical_cores ? ` (${r.cpu.physical_cores} cœur(s) physique(s))` : ''}`,
    `RAM : ${fmtGb(r.memory.total_bytes)} total / ${fmtGb(r.memory.available_bytes)} disponible (swap : ${fmtGb(r.memory.swap_total_bytes)})`,
    `Disque (${r.disk.mount}) : ${fmtGb(r.disk.free_bytes)} libre / ${fmtGb(r.disk.total_bytes)} total`,
    `GPU : ${r.gpu.summary}`,
    '',
    'Outils détectés :',
    ...Object.entries(r.tools).map(([k, v]) => `  - ${k}: ${v ?? 'absent'}`),
    '',
    'Recommandations réalistes :',
    `  - Palier : ${r.recommendation.tier}`,
    `  - Modèle unique réaliste : ${r.recommendation.max_single_model_params}`,
    `  - Deux modèles distincts en parallèle : ${r.recommendation.two_distinct_models_parallel ? 'oui' : 'non'}`,
    `  - Stratégie de file recommandée : ${r.recommendation.recommended_strategy}`,
    ...r.recommendation.notes.map((n) => `  * ${n}`),
    `  - Pour 2 modèles 3B–8B : ${r.recommendation.hardware_for_two_3b_to_8b}`,
    `  - Pour fusion mergekit : ${r.recommendation.hardware_for_mergekit_fusion}`,
    '',
    `Note réseau : ${r.sandbox_network_note}`,
  ];
  return lines.join('\n');
}

const isCli = import.meta.url === `file://${process.argv[1]}`;
if (isCli) {
  const report = detectHardware();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatHardwareReportText(report));
  }
}
