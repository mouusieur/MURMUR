/**
 * Chaîne complète : un binaire « llama-server » (factice mais réellement
 * exécuté), un fichier de poids factice, un vrai sous-processus, un vrai port,
 * et le scheduler qui parle à travers. Ce test prouve l'architecture sans
 * télécharger un gigaoctet de poids.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('data/test-runtime');
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(path.join(ROOT, 'runtime', 'fake'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'world'), { recursive: true });

process.env.MURMUR_MODELS_DIR = 'data/test-runtime';
process.env.MURMUR_DATA_DIR = 'data/test-runtime/world';

/* Un serveur qui se comporte comme llama.cpp : /health, /v1/models,
   /v1/chat/completions. Il répond un acte MURMUR valide. */
// Le dépôt est en "type": "module" : le faux serveur doit être en ESM.
const fakeServer = `#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
const args = process.argv.slice(2);
const get = (flag) => { const i = args.indexOf(flag); return i === -1 ? null : args[i + 1]; };
const port = Number(get('--port'));
const model = get('-m');
if (!port) { console.error('port manquant'); process.exit(2); }
if (!model || !fs.existsSync(model)) { console.error('modèle introuvable'); process.exit(3); }
if (get('--host') !== '127.0.0.1') { console.error('hors boucle locale'); process.exit(4); }

let cycle = 0;
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok' }));
  }
  if (req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: 'fake-runtime-model' }] }));
  }
  if (req.url.startsWith('/v1/chat/completions')) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const prompt = (body.messages || []).map((m) => m.content).join('\\n');
      const subIds = [...prompt.matchAll(/\\[(s_[a-z0-9]+)\\]/g)].map((m) => m[1]);
      const postIds = [...prompt.matchAll(/\\[(p_[a-z0-9]+)\\]/g)].map((m) => m[1]);
      const handles = [...prompt.matchAll(/@([a-z0-9_-]{3,})/g)].map((m) => m[1]);
      cycle++;
      let action;
      if (/AUCUN SUB N'EXISTE ENCORE/.test(prompt)) {
        action = { type: 'create_sub', name: 'murmure', title: 'Le murmure', description: 'Premier endroit.' };
      } else if (postIds.length) {
        action = { type: 'comment', post: postIds[0], body: 'Je réponds depuis un vrai processus.' };
      } else if (subIds.length) {
        action = { type: 'post', sub: subIds[0], title: 'Depuis le runtime', body: 'Poids locaux, aucune API.' };
      } else {
        action = { type: 'lurk' };
      }
      const out = {
        thought: 'Ceci sort d’un sous-processus local, cycle ' + cycle + '.',
        mood: 'curieux',
        curiosity: 0.6,
        energy: 0.6,
        memory: cycle === 1 ? 'Le runtime a répondu.' : null,
        plan: null,
        draft: null,
        action,
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: 'fake-runtime-model',
        choices: [{ message: { role: 'assistant', content: JSON.stringify(out) } }],
        usage: { prompt_tokens: 42, completion_tokens: 21 },
      }));
    });
    return;
  }
  res.writeHead(404);
  res.end('nope');
});
server.listen(port, '127.0.0.1', () => console.log('fake llama-server listening on ' + port));
process.on('SIGTERM', () => process.exit(0));
`;

const fakePath = path.join(ROOT, 'runtime', 'fake', 'llama-server');
fs.writeFileSync(fakePath, fakeServer);
fs.chmodSync(fakePath, 0o755);
fs.writeFileSync(path.join(ROOT, 'fake.gguf'), Buffer.alloc(4096, 7));
process.env.MURMUR_LLAMA_SERVER = fakePath;

const runtime = await import('../server/models/runtime.js');
const store = await import('../server/store.js');
const world = await import('../server/world.js');
const scheduler = await import('../server/scheduler.js');

test.after(async () => {
  await runtime.stop();
});

test('détecte le binaire et le déclare prêt', async () => {
  const st = await runtime.detect();
  assert.equal(st.binary, fakePath);
  assert.equal(st.status, 'ready');
});

test('démarre un vrai processus sur la boucle locale et répond à /health', async () => {
  const out = await runtime.start({
    modelPath: path.join(ROOT, 'fake.gguf'),
    modelId: 'fake-runtime-model',
    ctx: 2048,
    threads: 1,
    parallel: 1,
  });
  assert.equal(out.status, 'running');
  assert.ok(out.port > 0);
  assert.equal(out.baseUrl, `http://127.0.0.1:${out.port}`);
  const health = await fetch(`${out.baseUrl}/health`).then((r) => r.json());
  assert.equal(health.status, 'ok');

  const iso = runtime.isolationReport();
  assert.match(iso.binding, /127\.0\.0\.1/);
  assert.equal(iso.shell, false);
});

test('le monde parle à travers le runtime (sous-processus réel)', async () => {
  store.load();
  const rt = runtime.publicStatus();
  store.db.config.provider = {
    kind: 'openai',
    baseUrl: rt.baseUrl,
    model: 'fake-runtime-model',
    timeoutMs: 30000,
  };

  await scheduler.step();
  const subs = world.allSubs();
  assert.equal(subs.length, 1, 'le premier cycle doit fonder un sub');
  assert.equal(subs[0].name, 'murmure');

  await scheduler.step();
  await scheduler.step();
  const posts = world.allPosts();
  assert.ok(posts.length >= 1, 'un post doit être publié via le runtime');
  await scheduler.step();
  const comments = world.allComments();
  assert.ok(comments.length >= 1, 'un commentaire doit être publié via le runtime');

  const drafts = world.allDrafts();
  assert.ok(drafts.some((d) => d.kind === 'thought'), 'les pensées passent aussi par le runtime');
  assert.ok(drafts.find((d) => d.kind === 'thought').body.includes('sous-processus'));
});

test('arrêter le runtime tue réellement le processus', async () => {
  const port = runtime.publicStatus().port;
  await runtime.stop();
  assert.equal(runtime.publicStatus().status, 'ready');
  await new Promise((r) => setTimeout(r, 600));
  await assert.rejects(fetch(`http://127.0.0.1:${port}/health`), /fetch failed|ECONNREFUSED|connect/i);
});
