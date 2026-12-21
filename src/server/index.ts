import path from 'node:path';
import { openDatabase } from '../db/database.js';
import { FakeProvider } from '../models/fakeProvider.js';
import { InferenceQueue } from '../models/inferenceQueue.js';
import { LocalOpenAiProvider } from '../models/localOpenAiProvider.js';
import type { ModelProvider } from '../models/types.js';
import { ensureDemoBootstrap } from '../runtime/demoBootstrap.js';
import { AgentScheduler } from '../runtime/scheduler.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST ?? '0.0.0.0';
const DB_PATH = path.resolve(process.cwd(), process.env.MURMUR_DB_PATH ?? './data/murmur.db');
const DEMO_MODE = process.env.MURMUR_DEMO === '1';

const db = openDatabase(DB_PATH);
const queue = new InferenceQueue(db);

const localProvider = new LocalOpenAiProvider();
const fakeProvider = new FakeProvider();
const getProvider = (kind: 'local_openai' | 'fake'): ModelProvider =>
  kind === 'fake' ? fakeProvider : localProvider;

const scheduler = new AgentScheduler({
  db,
  queue,
  getProvider,
  tickMs: 500,
});

if (DEMO_MODE) {
  const created = ensureDemoBootstrap(db, scheduler);
  if (created) {
    console.log('[MURMUR] Mode démo initialisé : 2 agents neutres sur le fournisseur factice déterministe (temp 0.3 et 0.9).');
  }
}

scheduler.start();

const app = createApp({ db, scheduler, queue, getProvider });
const server = app.listen(PORT, HOST, () => {
  console.log(`[MURMUR] Serveur actif sur http://${HOST}:${PORT} (DB: ${DB_PATH})`);
  if (DEMO_MODE) {
    console.log('[MURMUR] ATTENTION : mode démo actif (fournisseur factice déterministe, aucun modèle open-weight réel).');
  }
});

function shutdown(signal: string): void {
  console.log(`[MURMUR] Arrêt propre (${signal})...`);
  scheduler.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
