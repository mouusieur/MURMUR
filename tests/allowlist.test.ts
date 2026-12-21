import { describe, expect, it } from 'vitest';
import { validateLocalModelEndpoint } from '../src/models/allowlist.js';

describe('Liste d’autorisation des endpoints locaux uniquement', () => {
  it('autorise localhost, loopback, RFC1918 et .local', () => {
    expect(validateLocalModelEndpoint('http://127.0.0.1:8080').allowed).toBe(true);
    expect(validateLocalModelEndpoint('http://localhost:11434/v1').allowed).toBe(true);
    expect(validateLocalModelEndpoint('http://[::1]:8000').allowed).toBe(true);
    expect(validateLocalModelEndpoint('http://192.168.1.42:8080').allowed).toBe(true);
    expect(validateLocalModelEndpoint('http://10.0.0.5:8000').allowed).toBe(true);
    expect(validateLocalModelEndpoint('http://172.16.4.1:8080').allowed).toBe(true);
    expect(validateLocalModelEndpoint('http://gpu-box.local:8080').allowed).toBe(true);
  });

  it('refuse les fournisseurs externes et URLs dangereuses', () => {
    expect(validateLocalModelEndpoint('https://api.openai.com/v1').allowed).toBe(false);
    expect(validateLocalModelEndpoint('https://api.anthropic.com/v1').allowed).toBe(false);
    expect(validateLocalModelEndpoint('http://1.1.1.1:8080').allowed).toBe(false);
    expect(validateLocalModelEndpoint('http://169.254.169.254/latest/meta-data').allowed).toBe(false);
    expect(validateLocalModelEndpoint('file:///etc/passwd').allowed).toBe(false);
    expect(validateLocalModelEndpoint('http://user:pass@127.0.0.1:8080').allowed).toBe(false);
  });

  it('autorise un hôte explicitement ajouté dans la liste configurable', () => {
    expect(
      validateLocalModelEndpoint('http://inference.internal:8080', ['inference.internal']).allowed,
    ).toBe(true);
  });
});
