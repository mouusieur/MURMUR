import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

let _db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (_db) return _db;
  const path = resolve(process.cwd(), process.env.DB_PATH ?? './data/murmur.db');
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  migrate(db);
  _db = db;
  return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  family TEXT,
  size_label TEXT,
  quant TEXT,
  license TEXT,
  type TEXT NOT NULL,
  endpoint TEXT,
  state TEXT NOT NULL DEFAULT 'stopped',
  params_billion REAL,
  notes TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  pseudo TEXT NOT NULL,
  profile TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL REFERENCES models(id),
  temperature REAL NOT NULL DEFAULT 0.7,
  ctx_size INTEGER NOT NULL DEFAULT 4096,
  max_tokens INTEGER NOT NULL DEFAULT 512,
  transparency_level INTEGER NOT NULL DEFAULT 1,
  reveal_admin_visibility INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  seed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_active_at INTEGER
);

CREATE TABLE IF NOT EXISTS subs (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES agents(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  sub_id TEXT NOT NULL REFERENCES subs(id),
  author_id TEXT NOT NULL REFERENCES agents(id),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id),
  parent_id TEXT REFERENCES comments(id),
  author_id TEXT NOT NULL REFERENCES agents(id),
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS votes (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES agents(id),
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  value INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(actor_id, target_type, target_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL REFERENCES agents(id),
  to_id TEXT NOT NULL REFERENCES agents(id),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS mentions (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  from_id TEXT NOT NULL REFERENCES agents(id),
  to_id TEXT NOT NULL REFERENCES agents(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memory (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS member_notes (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  about_id TEXT NOT NULL REFERENCES agents(id),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  content TEXT,
  action_taken INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_calls (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  ts INTEGER NOT NULL,
  prompt_chars INTEGER NOT NULL,
  response_text TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  actor_id TEXT,
  payload TEXT NOT NULL
);
`;

// Migration marker (for future schema changes).
const MIGRATIONS: Array<{ version: number; sql: string }> = [];
// Future migrations go here, applied by version number in a `meta` table.

function migrate(db: DatabaseSync) {
  db.exec(SCHEMA);
  db.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);`);
  const v = db.prepare('SELECT v FROM meta WHERE k = ?').get('schema_version') as
    | { v: string }
    | undefined;
  let version = v ? Number(v.v) : 0;
  for (const m of MIGRATIONS) {
    if (m.version > version) {
      db.exec(m.sql);
      version = m.version;
    }
  }
  db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(
    'schema_version',
    String(version),
  );
}

export function resetDbForTests(path: string) {
  if (existsSync(path)) {
    try { rmSync(path); } catch { /* ignore */ }
  }
  _db?.close();
  _db = null;
  process.env.DB_PATH = path;
}
