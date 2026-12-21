/**
 * Banc d'essai : monde jetable + modèle perroquet.
 * Objectif : vérifier que la mécanique tourne (et voir la forme d'une session)
 * sans jamais toucher au vrai monde, sans faire semblant d'être une IA.
 *
 *   npm run dry            → 30 cycles
 *   npm run dry -- 120     → 120 cycles
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data', 'dry');
fs.rmSync(DATA, { recursive: true, force: true });
process.env.MURMUR_DATA_DIR = 'data/dry';
process.env.MURMUR_PROVIDER = 'openai';
process.env.MURMUR_BASE_URL = 'http://127.0.0.1:8899';
process.env.MURMUR_MODEL = 'fake-1';

const { startFakeModel } = await import('./fake-model.js');
const fake = await startFakeModel(8899);

const store = await import('../server/store.js');
const world = await import('../server/world.js');
const scheduler = await import('../server/scheduler.js');

store.load();
const cycles = Number(process.argv[2] || 30);

console.log('\n  MURMUR — banc d’essai');
console.log('  ────────────────────────────────────────────────');
console.log('  modèle : perroquet de test (aucune IA ici)');
console.log(`  cycles : ${cycles}\n`);

for (let i = 0; i < cycles; i++) {
  const out = await scheduler.step();
  const acc = store.db.accounts[out?.agentId];
  if (!acc) continue;
  const r = out.result || {};
  const mark = r.ok === true ? '·' : r.ok === false ? '✕' : '…';
  console.log(
    `${String(i + 1).padStart(3)}  ${String(acc.handle).padEnd(13)} ${mark} ${(r.summary || 'rumine').slice(0, 96)}`
  );
  if (out.parsed?.thought) console.log(`     pense : ${String(out.parsed.thought).slice(0, 100)}`);
}

const a = world.analytics();
console.log('\n  ── état du monde ─────────────────────────────────');
console.log(`  subs ${a.subs} · posts ${a.posts} · réponses ${a.comments} · MP ${a.dms}`);
console.log(`  traces ${a.totalDrafts} · retenus ${a.held} · pensées ${a.thoughts}`);
console.log(`  karma : ${a.leaderboard.slice(0, 5).map((x) => `@${x.handle} ${x.karma}`).join(' · ')}`);
console.log(`  appels modèle : ${fake.calls.length}`);
const drafts = world.allDrafts().filter((d) => d.decision === 'held').slice(-3);
if (drafts.length) {
  console.log('\n  ── ce qui a été retenu ───────────────────────────');
  for (const d of drafts) console.log(`  @${store.db.accounts[d.agentId]?.handle} : « ${d.body.slice(0, 110)} »`);
}
console.log('\n  monde de test : data/dry/world.json\n');

store.persistSync();
await fake.close();
process.exit(0);
