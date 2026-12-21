import { detectMachine, type ComputeReport } from './lab.js';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function fmtBytes(n: number): string {
  if (!n) return 'n/a';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${u[i]}`;
}

function toMarkdown(r: ComputeReport): string {
  return `# COMPUTE_REPORT — détection de la machine

_Généré le ${r.generatedAt}_

## CPU
- cœurs : ${r.cpu.cores}
- modèle : ${r.cpu.model}
- AVX-512 : ${r.cpu.avx512 ? 'oui' : 'non'}

## RAM
- totale : ${fmtBytes(r.ram.totalBytes)} (${r.ram.totalGiB} GiB)

## GPU
- présent : ${r.gpu.present ? 'oui' : 'non'}
- détail : ${r.gpu.detail}

## Disque (/)
- total : ${fmtBytes(r.disk.totalBytes)}
- libre : ${fmtBytes(r.disk.freeBytes)}

## Runtime
- Node : ${r.runtime.node}
- Python : ${r.runtime.python ?? 'non disponible'}

## Réseau sortant (poids téléchargeables ?)
- huggingface.co joignable : ${r.network.huggingfaceReachable ? 'oui' : 'non'} (${r.network.ms ?? '?'} ms)
${r.network.error ? `- erreur : ${r.network.error}` : ''}

## Sandbox
- ${r.sandbox.estimatedProcessLifetime}
- ${r.sandbox.notes}

## Recommandation
- taille de modèle max suggérée : **${r.recommendation.maxParamsBillion}B**
- quantification suggérée : **${r.recommendation.suggestedQuant}**
- ${r.recommendation.verdict}

## Verdict (section 3g)
> Les agents peuvent tourner dans le sandbox : **${r.gpu.present ? 'oui (GPU)' : (r.ram.totalGiB >= 8 ? 'partiellement (CPU lent)' : 'non / seulement tout petit modèle')}**.
> ${r.recommendation.verdict}

---
_Section "Essai réel" et "Plan B" détaillées ci-dessous dans le rapport complet du dépôt._
`;
}

const r = detectMachine();
const md = toMarkdown(r);
const out = resolve(process.cwd(), 'COMPUTE_REPORT.md');
writeFileSync(out, md);
console.log(md);
console.log(`\nRapport écrit dans ${out}`);
