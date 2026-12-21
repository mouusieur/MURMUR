import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { appendEvent } from '../src/db/events.js';
import { ensureFakeModel } from '../src/models/registry.js';
import { buildFullExport, detectLoopsAndRepetitions } from '../src/observatory/analyzer.js';

describe('Observatoire minimal — détection non bloquante et export JSON', () => {
  it('signale répétitions, ping-pong, séries de noop et séries d’erreurs sans rien bloquer', () => {
    const db = openDatabase(':memory:');
    try {
      const model = ensureFakeModel(db);
      const ts = (offsetSec: number) => new Date(Date.parse('2026-12-21T10:00:00Z') + offsetSec * 1000).toISOString();

      db.prepare("INSERT INTO agents (id, model_id, status, created_at, updated_at) VALUES ('a1', ?, 'active', ?, ?)").run(model.id, ts(0), ts(0));
      db.prepare("INSERT INTO agents (id, model_id, status, created_at, updated_at) VALUES ('a2', ?, 'active', ?, ?)").run(model.id, ts(0), ts(0));
      db.prepare("INSERT INTO subs (id, name, created_by_type, created_by_id, created_at) VALUES ('s1', 'lab', 'agent', 'a1', ?)").run(ts(0));

      // Deux posts quasi identiques -> repetition
      db.prepare("INSERT INTO posts (id, sub_id, author_type, author_id, title, body, created_at, updated_at) VALUES ('p1', 's1', 'agent', 'a1', 'Meme titre exact', 'Ceci est exactement le meme texte repete plusieurs fois ici', ?, ?)").run(ts(1), ts(1));
      db.prepare("INSERT INTO posts (id, sub_id, author_type, author_id, title, body, created_at, updated_at) VALUES ('p2', 's1', 'agent', 'a1', 'Meme titre exact', 'Ceci est exactement le meme texte repete plusieurs fois ici', ?, ?)").run(ts(2), ts(2));

      // Ping-pong a1/a2 sur p1 (4 alternances)
      ['a1', 'a2', 'a1', 'a2'].forEach((author, i) => {
        db.prepare("INSERT INTO comments (id, post_id, author_type, author_id, body, created_at) VALUES (?, 'p1', 'agent', ?, ?, ?)").run(`c${i}`, author, `msg ${i}`, ts(10 + i));
      });

      // Série de 5 noop consécutifs sur a1
      for (let i = 0; i < 5; i++) {
        appendEvent(db, { ts: ts(20 + i), actor_type: 'agent', actor_id: 'a1', kind: 'agent_noop' });
      }
      // Série de 3 erreurs consécutives sur a2
      for (let i = 0; i < 3; i++) {
        appendEvent(db, { ts: ts(30 + i), actor_type: 'agent', actor_id: 'a2', kind: 'agent_turn_skipped' });
      }

      const alerts = detectLoopsAndRepetitions(db);
      const kinds = new Set(alerts.map((a) => a.kind));
      expect(kinds.has('repetition')).toBe(true);
      expect(kinds.has('ping_pong')).toBe(true);
      expect(kinds.has('noop_streak')).toBe(true);
      expect(kinds.has('error_streak')).toBe(true);

      // Aucune modification d'état des agents
      const statuses = db.prepare('SELECT status FROM agents').all() as Array<{ status: string }>;
      expect(statuses.every((s) => s.status === 'active')).toBe(true);

      // Export JSON complet
      const exported = buildFullExport(db);
      expect(exported.format).toBe('murmur-export-v1');
      expect(Array.isArray(exported.events)).toBe(true);
      expect((exported.events as unknown[]).length).toBeGreaterThanOrEqual(8);
    } finally {
      db.close();
    }
  });
});
