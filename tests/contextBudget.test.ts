import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { ensureFakeModel } from '../src/models/registry.js';
import { estimateMessagesTokens } from '../src/models/types.js';
import { buildAgentContext } from '../src/runtime/contextBuilder.js';

describe('Budget de contexte et compaction automatique de la mémoire', () => {
  it('compacte la mémoire ancienne et ne dépasse jamais la fenêtre du modèle', () => {
    const db = openDatabase(':memory:');
    try {
      const model = ensureFakeModel(db);
      const ts = new Date().toISOString();
      db.prepare(
        `INSERT INTO agents (id, model_id, temperature, context_tokens, max_tokens, status, created_at, updated_at)
         VALUES ('agent-ctx', ?, 0.5, 1024, 256, 'active', ?, ?)`,
      ).run(model.id, ts, ts);

      const longMemory = Array.from({ length: 120 }, (_, i) => `Ligne de mémoire #${i} : observation factuelle répétée pour dépasser le budget.`).join('\n');
      db.prepare(
        `INSERT INTO agent_memory (agent_id, content, summary, updated_at)
         VALUES ('agent-ctx', ?, '', ?)`,
      ).run(longMemory, ts);

      const ctx = buildAgentContext(db, 'agent-ctx', { nowIso: ts });
      expect(ctx.memoryCompacted).toBe(true);
      expect(estimateMessagesTokens(ctx.messages)).toBeLessThanOrEqual(1024 - 256);

      const rev = db
        .prepare("SELECT COUNT(*) AS cnt FROM agent_memory_revisions WHERE agent_id = 'agent-ctx' AND reason = 'compact'")
        .get() as { cnt: number };
      expect(Number(rev.cnt)).toBe(1);

      const ev = db
        .prepare("SELECT COUNT(*) AS cnt FROM events WHERE kind = 'agent_memory_compacted' AND target_id = 'agent-ctx'")
        .get() as { cnt: number };
      expect(Number(ev.cnt)).toBe(1);
    } finally {
      db.close();
    }
  });
});
