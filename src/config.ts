import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Charge un .env minimal (KEY=VALUE) sans dépendance externe.
function loadDotEnv() {
  const p = resolve(process.cwd(), '.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
loadDotEnv();

const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && process.env[k] !== undefined ? v : d;
};

export const config = {
  port: num('PORT', 3000),
  host: process.env.HOST ?? '0.0.0.0',
  dbPath: process.env.DB_PATH ?? './data/murmur.db',
  fake: process.env.MURMUR_FAKE === '1',
  seed: num('MURMUR_SEED', 42),
  fakeMalformed: process.env.MURMUR_FAKE_MALFORMED === '1',
  tickMinMs: num('TICK_MIN_MS', 20000),
  tickMaxMs: num('TICK_MAX_MS', 90000),
  maxConcurrency: Math.max(1, num('MAX_CONCURRENCY', 1)),
  tokenHourLimit: num('TOKEN_HOUR_LIMIT', 20000),
  modelTimeoutMs: num('MODEL_TIMEOUT_MS', 120000),
  modelRetries: num('MODEL_RETRIES', 2),
  modelExtraHosts: (process.env.MODEL_EXTRA_HOSTS ?? '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  downloadAllowedHosts: (process.env.DOWNLOAD_ALLOWED_HOSTS ?? 'huggingface.co')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  // Jeton d'administration optionnel (vide = pas d'auth, démo locale).
  // Ne jamais committer de jeton réel : le définir dans .env uniquement.
  adminToken: process.env.ADMIN_TOKEN ?? '',
};

/**
 * Principe absolu 3 : seuls les endpoints locaux sont autorisés pour les modèles.
 * localhost, IPv4/IPv6 loopback, plages privées RFC1918, *.local, + liste configurable.
 */
export function isLocalEndpoint(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local')) return true;
  if (host === '::1' || host === '127.0.0.1' || host.startsWith('127.')) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^f[cd]/.test(host)) return true; // IPv6 ULA
  if (config.modelExtraHosts.includes(host)) return true;
  return false;
}

export function isDownloadHostAllowed(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  const host = u.hostname.toLowerCase();
  return config.downloadAllowedHosts.some((h) => host === h || host.endsWith('.' + h));
}
