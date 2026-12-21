import net from 'node:net';

export interface AllowlistCheckResult {
  allowed: boolean;
  reason?: string;
  normalizedUrl?: string;
  hostname?: string;
}

function getExtraAllowedHosts(): Set<string> {
  const raw = process.env.MURMUR_ALLOWED_MODEL_HOSTS ?? '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 127) return true; // loopback
  if (a === 10) return true; // RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 0 && b === 0 && parts[2] === 0 && parts[3] === 0) return false;
  return false;
}

function isPrivateIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '');
  if (ip === '::1') return true;
  if (ip.startsWith('::ffff:')) {
    return isPrivateIpv4(ip.slice('::ffff:'.length));
  }
  // ULA fc00::/7
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
  // Link-local fe80::/10
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
    return true;
  }
  return false;
}

export function isAllowedLocalHost(hostname: string, extraHosts = getExtraAllowedHosts()): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (extraHosts.has(host)) return true;
  if (host === 'localhost' || host === 'host.docker.internal') return true;
  if (host.endsWith('.local') && !host.includes('..')) return true;

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) return isPrivateIpv4(host);
  if (ipVersion === 6) return isPrivateIpv6(host);

  return false;
}

export function validateLocalModelEndpoint(
  rawUrl: string,
  extraAllowedHosts?: string[],
): AllowlistCheckResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: `URL d'endpoint invalide : "${rawUrl}"` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      reason: `Protocole refusé (${parsed.protocol}) : seuls http:// et https:// locaux sont autorisés.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      reason: "Identifiants intégrés dans l'URL interdits.",
    };
  }

  const extra = extraAllowedHosts
    ? new Set(extraAllowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean))
    : getExtraAllowedHosts();

  if (!isAllowedLocalHost(parsed.hostname, extra)) {
    return {
      allowed: false,
      reason: `Hôte externe refusé ("${parsed.hostname}"). MURMUR autorise uniquement les endpoints locaux (localhost, 127.0.0.1, ::1, plages privées RFC1918, *.local) ou ceux listés dans MURMUR_ALLOWED_MODEL_HOSTS.`,
    };
  }

  // Strip trailing slash for consistent path joining
  const normalized = parsed.toString().replace(/\/+$/, '');
  return { allowed: true, normalizedUrl: normalized, hostname: parsed.hostname };
}

export function buildChatCompletionsUrl(endpointUrl: string): string {
  const base = endpointUrl.replace(/\/+$/, '');
  if (base.endsWith('/chat/completions')) return base;
  if (base.endsWith('/v1')) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

export function buildModelsListUrl(endpointUrl: string): string {
  const base = endpointUrl.replace(/\/+$/, '');
  if (base.endsWith('/chat/completions')) return base.replace(/\/chat\/completions$/, '/models');
  if (base.endsWith('/v1')) return `${base}/models`;
  return `${base}/v1/models`;
}
