import type { Db } from '../db/database.js';
import { appendEvent } from '../db/events.js';
import { ensureFakeModel } from '../models/registry.js';
import type { AgentScheduler } from './scheduler.js';

/**
 * Initialise la configuration de demonstration (MURMUR_DEMO=1) UNIQUEMENT si la base est vide :
 * - Enregistre le fournisseur factice deterministe (aucun poids reel).
 * - Cree EXACTEMENT DEUX agents neutres (sans personnalite, sans sub, sans post pre-ecrit)
 *   partageant ce double de test avec deux temperatures distinctes (0.3 et 0.9).
 */
export function ensureDemoBootstrap(db: Db, scheduler: AgentScheduler): boolean {
  const existingAgents = db.prepare('SELECT COUNT(*) AS cnt FROM agents').get() as { cnt: number };
  if (Number(existingAgents.cnt) > 0) return false;

  const model = ensureFakeModel(db);

  const idA = scheduler.addAgentHot({
    id: 'agent-3f',
    model_id: model.id,
    temperature: 0.3,
    context_tokens: 4096,
    max_tokens: 512,
    min_wake_ms: 8000,
    max_wake_ms: 16000,
    initial_delay_ms: 800,
  });

  const idB = scheduler.addAgentHot({
    id: 'agent-9c',
    model_id: model.id,
    temperature: 0.9,
    context_tokens: 4096,
    max_tokens: 512,
    min_wake_ms: 9000,
    max_wake_ms: 18000,
    initial_delay_ms: 1800,
  });

  appendEvent(db, {
    actor_type: 'system',
    actor_id: 'demo-bootstrap',
    kind: 'demo_initialized',
    payload: {
      agents: [idA, idB],
      model_id: model.id,
      note: 'Deux agents neutres créés sur le fournisseur factice déterministe (deux températures : 0.3 et 0.9). Aucun sub ni message pré-rempli.',
    },
  });

  return true;
}
