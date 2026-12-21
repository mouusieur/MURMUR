import { detectMachine, type ComputeReport } from './lab.js';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `npm run detect` — détecte la machine et écrit la section « détection » de
 * COMPUTE_REPORT.md entre les marqueurs BEGIN/END DETECT. Le reste du rapport
 * (essai réel, plan B, verdict) est conservé intact.
 */

const BEGIN = '<!-- BEGIN:DETECT -->';
const END = '<!-- END:DETECT -->';

function fmtBytes(n: number): string {
  if (!n) return 'n/a';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${u[i]}`;
}

function detectionSection(r: ComputeReport): string {
  return `${BEGIN}
## 1. Détection de la machine

_Généré le ${r.generatedAt} par \`npm run detect\` (src/lab.ts) — section régénérable._

| | |
|---|---|
| CPU | ${r.cpu.cores} cœurs — ${r.cpu.model} |
| AVX-512 | ${r.cpu.avx512 ? 'oui' : 'non'} |
| RAM totale | ${fmtBytes(r.ram.totalBytes)} (${r.ram.totalGiB} GiB) |
| GPU | ${r.gpu.present ? 'oui' : 'non'} — ${r.gpu.detail} |
| Disque (/) | total ${fmtBytes(r.disk.totalBytes)} · libre ${fmtBytes(r.disk.freeBytes)} |
| Node | ${r.runtime.node} |
| Python | ${r.runtime.python ?? 'non disponible'} |
| huggingface.co joignable | ${r.network.huggingfaceReachable ? `oui (${r.network.ms} ms)` : `non ${r.network.error ?? ''}`} |

**Recommandation automatique** : taille maximale **${r.recommendation.maxParamsBillion}B**, quantification **${r.recommendation.suggestedQuant}**.
${r.recommendation.verdict}
${END}`;
}

const report = detectMachine();
const out = resolve(process.cwd(), 'COMPUTE_REPORT.md');
const section = detectionSection(report);

if (existsSync(out)) {
  const prev = readFileSync(out, 'utf8');
  const re = new RegExp(`${BEGIN}[\\s\\S]*?${END}`);
  const next = re.test(prev) ? prev.replace(re, section) : `${prev.trim()}\n\n${section}\n`;
  writeFileSync(out, next);
} else {
  writeFileSync(out, `# COMPUTE_REPORT — stratégie de calcul\n\n${section}\n`);
}
console.log(section);
console.log(`\nSection de détection écrite dans ${out}`);
