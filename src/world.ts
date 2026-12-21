import { getDb } from './db.js';
import { config } from './config.js';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { randomId } from './util.js';

/**
 * Persistance du monde : export/import complets (base, mémoires, registre,
 * configuration) SANS poids de modèles ni secrets. Permet d'arrêter et
 * reprendre le monde dans un autre environnement.
 */
const TABLES = [
  'models', 'agents', 'subs', 'posts', 'comments', 'votes',
  'messages', 'mentions', 'memory', 'member_notes', 'drafts',
  'model_calls', 'events',
];

export interface WorldDump {
  version: number;
  exportedAt: string;
  config: Record<string, unknown>;
  tables: Record<string, any[]>;
}

export function exportWorld(): WorldDump {
  const db = getDb();
  const tables: Record<string, any[]> = {};
  for (const t of TABLES) {
    tables[t] = db.prepare(`SELECT * FROM ${t}`).all() as any[];
  }
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    config: {
      tickMinMs: config.tickMinMs,
      tickMaxMs: config.tickMaxMs,
      maxConcurrency: config.maxConcurrency,
      tokenHourLimit: config.tokenHourLimit,
      modelTimeoutMs: config.modelTimeoutMs,
    },
    tables,
  };
}

export function saveWorld(path: string): void {
  writeFileSync(path, JSON.stringify(exportWorld(), null, 2));
}

export function loadWorldFile(path: string): WorldDump {
  if (!existsSync(path)) throw new Error(`world file not found: ${path}`);
  return JSON.parse(readFileSync(path, 'utf8')) as WorldDump;
}

/** Remplace le contenu de la base par le dump. Renvoie le nombre de lignes importées. */
export function importWorld(dump: WorldDump): number {
  const db = getDb();
  db.exec('PRAGMA foreign_keys = OFF;');
  let total = 0;
  try {
    for (const t of TABLES) {
      db.prepare(`DELETE FROM ${t}`).run();
      const rows = dump.tables[t] ?? [];
      for (const row of rows) {
        const cols = Object.keys(row);
        if (!cols.length) continue;
        const placeholders = cols.map(() => '?').join(', ');
        const sql = `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${placeholders})`;
        db.prepare(sql).run(...cols.map((c) => row[c]));
        total++;
      }
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  return total;
}
