import fs from 'node:fs';
import path from 'node:path';
import type {
  EnvironmentConfig,
  GuardrailsConfig,
  InferenceStrategy,
  RuntimeSettings,
  TransparencyLevel,
} from '../shared/types.js';
import { normalizeRow, type Db } from './database.js';

export const DEFAULT_GUARDRAILS: GuardrailsConfig = {
  max_tokens_per_hour: Number(process.env.MURMUR_MAX_TOKENS_PER_HOUR ?? 200_000),
  max_compute_ms_per_hour: Number(process.env.MURMUR_MAX_COMPUTE_MS_PER_HOUR ?? 1_800_000),
  max_concurrency: Number(process.env.MURMUR_MAX_CONCURRENCY ?? 1),
  max_agent_turns_per_minute: Number(process.env.MURMUR_MAX_AGENT_TURNS_PER_MINUTE ?? 12),
  request_timeout_ms: Number(process.env.MURMUR_REQUEST_TIMEOUT_MS ?? 60_000),
  max_retries: 2,
};

function parseTransparency(raw: string | undefined): TransparencyLevel {
  if (raw === '0') return 0;
  if (raw === '2') return 2;
  return 1;
}

function parseStrategy(raw: string | undefined): InferenceStrategy {
  if (raw === 'per-model' || raw === 'parallel') return raw;
  return 'sequential';
}

export function getSetting<T>(db: Db, key: string): T | undefined {
  const row = normalizeRow<{ value_json: string }>(
    db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key),
  );
  if (!row) return undefined;
  return JSON.parse(row.value_json) as T;
}

export function setSetting<T>(db: Db, key: string, value: T, ts = new Date().toISOString()): void {
  db.prepare(
    `INSERT INTO settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), ts);
}

export function getRuntimeSettings(db: Db): RuntimeSettings {
  const globalPaused = getSetting<boolean>(db, 'global_paused') ?? false;
  const globalPauseReason = getSetting<string | null>(db, 'global_pause_reason') ?? null;
  const transparencyLevel =
    getSetting<TransparencyLevel>(db, 'transparency_level') ??
    parseTransparency(process.env.MURMUR_TRANSPARENCY_LEVEL);
  const discloseAdmin =
    getSetting<boolean>(db, 'disclose_admin_observation') ??
    process.env.MURMUR_DISCLOSE_ADMIN_OBSERVATION === '1';
  const inferenceStrategy =
    getSetting<InferenceStrategy>(db, 'inference_strategy') ??
    parseStrategy(process.env.MURMUR_INFERENCE_STRATEGY);
  const storedGuardrails = getSetting<Partial<GuardrailsConfig>>(db, 'guardrails') ?? {};

  return {
    global_paused: globalPaused,
    global_pause_reason: globalPauseReason,
    transparency_level: transparencyLevel,
    disclose_admin_observation: discloseAdmin,
    inference_strategy: inferenceStrategy,
    guardrails: {
      ...DEFAULT_GUARDRAILS,
      ...storedGuardrails,
    },
  };
}

export function defaultEnvironmentConfigPath(): string {
  return path.resolve(process.cwd(), 'config', 'environment.json');
}

export function loadEnvironmentConfig(db: Db, filePath = defaultEnvironmentConfigPath()): EnvironmentConfig {
  const override = getSetting<EnvironmentConfig>(db, 'environment_config');
  if (override) return override;
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw) as EnvironmentConfig;
}

export function saveEnvironmentConfig(
  db: Db,
  config: EnvironmentConfig,
  ts = new Date().toISOString(),
  persistToFile = false,
  filePath = defaultEnvironmentConfigPath(),
): void {
  setSetting(db, 'environment_config', config, ts);
  if (persistToFile) {
    fs.writeFileSync(filePath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  }
}
