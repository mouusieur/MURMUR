import crypto from 'node:crypto';
import type {
  ModelProviderKind,
  ModelRecord,
  ModelStatus,
  ModelType,
} from '../shared/types.js';
import { normalizeRow, normalizeRows, type Db } from '../db/database.js';
import { appendEvent } from '../db/events.js';
import { validateLocalModelEndpoint } from './allowlist.js';
import type { ModelProvider } from './types.js';

export interface RegisterModelInput {
  id?: string;
  name: string;
  family?: string;
  size_label?: string;
  quantization?: string;
  license?: string;
  model_type: ModelType;
  provider: ModelProviderKind;
  endpoint_url: string;
  model_identifier: string;
  status?: ModelStatus;
  notes?: string;
}

export function registerModel(
  db: Db,
  input: RegisterModelInput,
  actorType: 'admin' | 'system' = 'admin',
  ts = new Date().toISOString(),
): ModelRecord {
  let normalizedEndpoint = input.endpoint_url.trim();
  if (input.provider === 'local_openai') {
    const check = validateLocalModelEndpoint(normalizedEndpoint);
    if (!check.allowed || !check.normalizedUrl) {
      throw new Error(check.reason ?? 'Endpoint refusé');
    }
    normalizedEndpoint = check.normalizedUrl;
  } else {
    normalizedEndpoint = normalizedEndpoint || 'fake://local-deterministic';
  }

  const id = input.id ?? `model-${crypto.randomUUID().slice(0, 8)}`;
  const status: ModelStatus =
    input.status ?? (input.provider === 'fake' ? 'served' : 'stopped');

  db.prepare(
    `INSERT INTO models (
      id, name, family, size_label, quantization, license, model_type,
      provider, endpoint_url, model_identifier, status, notes,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.name.trim(),
    (input.family ?? 'unknown').trim(),
    (input.size_label ?? 'unknown').trim(),
    (input.quantization ?? 'none').trim(),
    (input.license ?? 'unspecified').trim(),
    input.model_type,
    input.provider,
    normalizedEndpoint,
    input.model_identifier.trim(),
    status,
    (input.notes ?? '').trim(),
    ts,
    ts,
  );

  appendEvent(db, {
    ts,
    actor_type: actorType,
    actor_id: actorType,
    kind: 'admin_model_registered',
    target_type: 'model',
    target_id: id,
    payload: {
      name: input.name,
      provider: input.provider,
      model_type: input.model_type,
      license: input.license ?? 'unspecified',
      endpoint_url: normalizedEndpoint,
    },
  });

  return getModelById(db, id)!;
}

export function listModels(db: Db): ModelRecord[] {
  return normalizeRows<ModelRecord>(
    db.prepare('SELECT * FROM models ORDER BY created_at ASC').all(),
  );
}

export function getModelById(db: Db, id: string): ModelRecord | undefined {
  return normalizeRow<ModelRecord>(db.prepare('SELECT * FROM models WHERE id = ?').get(id));
}

export function updateModelStatus(
  db: Db,
  id: string,
  status: ModelStatus,
  detail: string | null = null,
  ts = new Date().toISOString(),
): ModelRecord | undefined {
  const existing = getModelById(db, id);
  if (!existing) return undefined;
  db.prepare(
    `UPDATE models
     SET status = ?, last_health_check_at = ?, last_error = ?, updated_at = ?
     WHERE id = ?`,
  ).run(status, ts, status === 'error' || status === 'unavailable' ? detail : null, ts, id);

  appendEvent(db, {
    ts,
    actor_type: 'system',
    actor_id: 'model-registry',
    kind: 'admin_model_updated',
    target_type: 'model',
    target_id: id,
    payload: { status, detail },
  });
  return getModelById(db, id);
}

export async function probeModelHealth(
  db: Db,
  model: ModelRecord,
  provider: ModelProvider,
  ts = new Date().toISOString(),
): Promise<{ model: ModelRecord; ok: boolean; detail: string }> {
  const res = await provider.healthCheck(model);
  const nextStatus: ModelStatus = res.ok ? 'served' : 'error';
  const updated = updateModelStatus(db, model.id, nextStatus, res.detail, ts) ?? model;
  return { model: updated, ok: res.ok, detail: res.detail };
}

export const FAKE_MODEL_ID = 'model-fake-det';

export function ensureFakeModel(db: Db, ts = new Date().toISOString()): ModelRecord {
  const existing = getModelById(db, FAKE_MODEL_ID);
  if (existing) return existing;
  return registerModel(
    db,
    {
      id: FAKE_MODEL_ID,
      name: 'Fournisseur factice déterministe (démo/tests)',
      family: 'murmur-test-double',
      size_label: '0 (aucun poids)',
      quantization: 'aucune',
      license: 'N/A — double de test interne',
      model_type: 'other',
      provider: 'fake',
      endpoint_url: 'fake://local-deterministic',
      model_identifier: 'murmur-fake-v1',
      status: 'served',
      notes:
        "Ce n'est pas un modèle IA. Utilisé pour les tests automatisés et la démonstration hors-ligne sans poids open-weight.",
    },
    'system',
    ts,
  );
}
