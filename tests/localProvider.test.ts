import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { LocalOpenAiProvider } from '../src/models/localOpenAiProvider.js';
import type { ModelRecord } from '../src/shared/types.js';

function makeModel(endpointUrl: string): ModelRecord {
  const ts = new Date().toISOString();
  return {
    id: 'm-local-test',
    name: 'Test local OpenAI',
    family: 'test',
    size_label: '0',
    quantization: 'none',
    license: 'test',
    model_type: 'other',
    provider: 'local_openai',
    endpoint_url: endpointUrl,
    model_identifier: 'local-test-model',
    status: 'served',
    notes: '',
    last_health_check_at: null,
    last_error: null,
    created_at: ts,
    updated_at: ts,
  };
}

describe('Adaptateur local OpenAI-compatible (HTTP réel sur loopback)', () => {
  it('envoie /v1/chat/completions et /v1/models sans prompt caché et lit usage', async () => {
    let receivedBody: Record<string, unknown> | null = null;
    const server = http.createServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'local-test-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          receivedBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: 'BROUILLON: ok\nACTION: {"action":"noop"}',
                  },
                },
              ],
              usage: { prompt_tokens: 42, completion_tokens: 11 },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const model = makeModel(`http://127.0.0.1:${addr.port}`);
    const provider = new LocalOpenAiProvider();

    try {
      const health = await provider.healthCheck(model);
      expect(health.ok).toBe(true);

      const res = await provider.complete(
        {
          model,
          agentId: 'agent-3f',
          turnId: 't1',
          stepIndex: 0,
          messages: [
            { role: 'system', content: 'SYS' },
            { role: 'user', content: 'USR' },
          ],
          temperature: 0.4,
          maxTokens: 128,
          contextTokens: 2048,
        },
        new AbortController().signal,
      );

      expect(res.text).toContain('noop');
      expect(res.promptTokens).toBe(42);
      expect(res.completionTokens).toBe(11);
      expect(res.estimatedTokens).toBe(false);
      expect(receivedBody).not.toBeNull();
      expect(receivedBody!.messages).toEqual([
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'USR' },
      ]);
      expect(receivedBody!.temperature).toBe(0.4);
      expect(receivedBody!.stream).toBe(false);
    } finally {
      server.close();
    }
  });
});
