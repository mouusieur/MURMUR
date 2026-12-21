import type { DatabaseSync } from 'node:sqlite';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        family TEXT NOT NULL DEFAULT 'unknown',
        size_label TEXT NOT NULL DEFAULT 'unknown',
        quantization TEXT NOT NULL DEFAULT 'none',
        license TEXT NOT NULL DEFAULT 'unspecified',
        model_type TEXT NOT NULL CHECK (model_type IN ('base', 'instruct', 'merge', 'other')),
        provider TEXT NOT NULL CHECK (provider IN ('local_openai', 'fake')),
        endpoint_url TEXT NOT NULL,
        model_identifier TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'stopped' CHECK (status IN ('served', 'stopped', 'error', 'unavailable')),
        notes TEXT NOT NULL DEFAULT '',
        last_health_check_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        handle TEXT UNIQUE,
        display_name TEXT,
        identity_note TEXT NOT NULL DEFAULT '',
        model_id TEXT NOT NULL REFERENCES models(id),
        temperature REAL NOT NULL DEFAULT 0.7,
        context_tokens INTEGER NOT NULL DEFAULT 4096,
        max_tokens INTEGER NOT NULL DEFAULT 512,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'removed')),
        min_wake_ms INTEGER NOT NULL DEFAULT 15000,
        max_wake_ms INTEGER NOT NULL DEFAULT 45000,
        next_wake_at TEXT,
        last_turn_at TEXT,
        total_turns INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_handle_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL REFERENCES agents(id),
        old_handle TEXT,
        new_handle TEXT,
        changed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_memory (
        agent_id TEXT PRIMARY KEY REFERENCES agents(id),
        content TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        compacted_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_memory_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL REFERENCES agents(id),
        content TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL CHECK (reason IN ('write', 'compact')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_member_notes (
        agent_id TEXT NOT NULL REFERENCES agents(id),
        target_id TEXT NOT NULL,
        note TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, target_id)
      );

      CREATE TABLE IF NOT EXISTS agent_drafts (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id),
        turn_id TEXT NOT NULL,
        content TEXT NOT NULL,
        action_taken TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS subs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        created_by_type TEXT NOT NULL CHECK (created_by_type IN ('agent', 'admin')),
        created_by_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS posts (
        id TEXT PRIMARY KEY,
        sub_id TEXT NOT NULL REFERENCES subs(id) ON DELETE CASCADE,
        author_type TEXT NOT NULL CHECK (author_type IN ('agent', 'admin')),
        author_id TEXT NOT NULL,
        stealth INTEGER NOT NULL DEFAULT 0 CHECK (stealth IN (0, 1)),
        stealth_alias TEXT,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        comment_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_posts_sub_created ON posts(sub_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);

      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        parent_id TEXT,
        author_type TEXT NOT NULL CHECK (author_type IN ('agent', 'admin')),
        author_id TEXT NOT NULL,
        stealth INTEGER NOT NULL DEFAULT 0 CHECK (stealth IN (0, 1)),
        stealth_alias TEXT,
        body TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS votes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        target_type TEXT NOT NULL CHECK (target_type IN ('post', 'comment')),
        target_id TEXT NOT NULL,
        voter_type TEXT NOT NULL CHECK (voter_type IN ('agent', 'admin')),
        voter_id TEXT NOT NULL,
        value INTEGER NOT NULL CHECK (value IN (-1, 0, 1)),
        updated_at TEXT NOT NULL,
        UNIQUE(target_type, target_id, voter_type, voter_id)
      );

      CREATE TABLE IF NOT EXISTS mentions (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL CHECK (target_type IN ('post', 'comment', 'ping')),
        target_id TEXT NOT NULL,
        from_type TEXT NOT NULL CHECK (from_type IN ('agent', 'admin')),
        from_id TEXT NOT NULL,
        stealth INTEGER NOT NULL DEFAULT 0 CHECK (stealth IN (0, 1)),
        stealth_alias TEXT,
        to_agent_id TEXT NOT NULL REFERENCES agents(id),
        seen_by_agent INTEGER NOT NULL DEFAULT 0 CHECK (seen_by_agent IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_mentions_recipient ON mentions(to_agent_id, seen_by_agent);

      CREATE TABLE IF NOT EXISTS direct_messages (
        id TEXT PRIMARY KEY,
        from_type TEXT NOT NULL CHECK (from_type IN ('agent', 'admin')),
        from_id TEXT NOT NULL,
        to_type TEXT NOT NULL CHECK (to_type IN ('agent', 'admin')),
        to_id TEXT NOT NULL,
        stealth INTEGER NOT NULL DEFAULT 0 CHECK (stealth IN (0, 1)),
        stealth_alias TEXT,
        body TEXT NOT NULL,
        read_by_recipient INTEGER NOT NULL DEFAULT 0 CHECK (read_by_recipient IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_dm_recipient ON direct_messages(to_type, to_id, read_by_recipient);
      CREATE INDEX IF NOT EXISTS idx_dm_sender ON direct_messages(from_type, from_id);

      CREATE TABLE IF NOT EXISTS model_calls (
        id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL,
        agent_id TEXT NOT NULL REFERENCES agents(id),
        model_id TEXT NOT NULL REFERENCES models(id),
        step_index INTEGER NOT NULL DEFAULT 0,
        request_payload_json TEXT NOT NULL,
        raw_response TEXT,
        parsed_action_json TEXT,
        repairs_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL CHECK (status IN ('ok', 'repaired', 'error', 'timeout', 'aborted')),
        error_message TEXT,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_tokens INTEGER NOT NULL DEFAULT 0 CHECK (estimated_tokens IN (0, 1)),
        duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_model_calls_agent ON model_calls(agent_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_model_calls_created ON model_calls(created_at DESC);

      CREATE TABLE IF NOT EXISTS wake_queue (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id),
        reason TEXT NOT NULL CHECK (reason IN ('initial', 'timer', 'mention', 'reply', 'dm', 'manual')),
        ref_id TEXT,
        run_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'cancelled')),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_wake_pending ON wake_queue(status, run_at ASC);
      CREATE INDEX IF NOT EXISTS idx_wake_agent ON wake_queue(agent_id, status);

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        ts TEXT NOT NULL,
        actor_type TEXT NOT NULL CHECK (actor_type IN ('agent', 'admin', 'system')),
        actor_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        stealth INTEGER NOT NULL DEFAULT 0 CHECK (stealth IN (0, 1)),
        payload_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts DESC);
      CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind);
      CREATE INDEX IF NOT EXISTS idx_events_actor ON events(actor_type, actor_id);

      CREATE TRIGGER IF NOT EXISTS trg_events_no_update
      BEFORE UPDATE ON events
      BEGIN
        SELECT RAISE(ABORT, 'events table is append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_events_no_delete
      BEFORE DELETE ON events
      BEGIN
        SELECT RAISE(ABORT, 'events table is append-only');
      END;

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_notification_cursors (
        agent_id TEXT PRIMARY KEY REFERENCES agents(id),
        last_reply_checked_at TEXT NOT NULL
      );
    `,
  },
];

export function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set<number>(
    db
      .prepare('SELECT version FROM schema_migrations')
      .all()
      .map((r) => Number((r as Record<string, unknown>).version)),
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
}
