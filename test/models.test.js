import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

process.env.MURMUR_MODELS_DIR = 'data/test-models';
fs.rmSync('data/test-models', { recursive: true, force: true });

const { extractTar, extractZip, extractTarGz, safeJoin, findFile } = await import('../server/models/archive.js');
const hub = await import('../server/models/hub.js');
const dl = await import('../server/models/download.js');
const runtime = await import('../server/models/runtime.js');

/* ── Fabriques d'archives ───────────────────────────────────────────── */

function tarHeader(name, size, mode = 0o644) {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write(mode.toString(8).padStart(7, '0'), 100);
  h.write('0000000', 108);
  h.write('0000000', 116);
  h.write(size.toString(8).padStart(11, '0'), 124);
  h.write('00000000000', 136);
  h.write('        ', 148);
  h.write('0', 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}

function makeTar(files) {
  const chunks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    chunks.push(tarHeader(name, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const nameBuf = Buffer.from(name);
    const crc = zlib.crc32 ? zlib.crc32(data) : 0;
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    locals.push(local, data);
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

/* ── Archives ───────────────────────────────────────────────────────── */

test('extrait un tar (dossiers compris) et refuse les chemins qui sortent', () => {
  const dest = 'data/test-models/extract-tar';
  fs.mkdirSync(dest, { recursive: true });
  const tar = makeTar({ 'build/bin/llama-server': '#!/bin/sh\necho ok\n', 'build/bin/libllama.so': 'ELF' });
  const entries = extractTar(tar, dest);
  assert.equal(entries.length, 2);
  assert.ok(fs.existsSync(path.join(dest, 'build/bin/llama-server')));
  assert.equal(fs.readFileSync(path.join(dest, 'build/bin/libllama.so'), 'utf8'), 'ELF');
  assert.throws(() => safeJoin(dest, '../../etc/passwd'), /dangereuse/);
  assert.ok(findFile(dest, ['llama-server']));
});

test('extrait un tar.gz', () => {
  const dest = 'data/test-models/extract-targz';
  fs.mkdirSync(dest, { recursive: true });
  extractTarGz(zlib.gzipSync(makeTar({ 'a/b.txt': 'contenu' })), dest);
  assert.equal(fs.readFileSync(path.join(dest, 'a/b.txt'), 'utf8'), 'contenu');
});

test('extrait un zip (méthode stored)', () => {
  const dest = 'data/test-models/extract-zip';
  fs.mkdirSync(dest, { recursive: true });
  const entries = extractZip(makeZip({ 'llama-server.exe': 'MZ', 'libs/ggml.dll': 'DLL' }), dest);
  assert.equal(entries.length, 2);
  assert.equal(fs.readFileSync(path.join(dest, 'llama-server.exe'), 'utf8'), 'MZ');
  assert.ok(findFile(dest, ['llama-server.exe']));
});

/* ── Résolution hub ─────────────────────────────────────────────────── */

const FILES = [
  { name: 'tiny-Q2_K.gguf', size: 100, sha256: null },
  { name: 'tiny-Q4_K_M.gguf', size: 200, sha256: null },
  { name: 'tiny-Q8_0.gguf', size: 400, sha256: null },
  { name: 'tiny-Q4_K_M-00001-of-00002.gguf', size: 50, sha256: null },
  { name: 'tiny-Q4_K_M-00002-of-00002.gguf', size: 60, sha256: null },
];

test('reconnaît les quants et les fichiers multipart', () => {
  assert.equal(hub.quantOf('Qwen2.5-7B-Q4_K_M.gguf'), 'Q4_K_M');
  assert.equal(hub.quantOf('modele-IQ3_XS.gguf'), 'IQ3_XS');
  assert.deepEqual(hub.partInfo('x-Q4_K_M-00002-of-00003.gguf'), { index: 2, total: 3 });
  assert.equal(hub.partInfo('x-Q4_K_M.gguf'), null);
  const groups = hub.groupQuants(FILES.map((f) => ({ ...f })));
  const q4 = groups.find((g) => g.quant === 'Q4_K_M');
  assert.ok(q4.multipart);
  assert.equal(q4.parts.length, 2);
  assert.equal(q4.size, 110);
});

test('choisit le quant demandé, sinon le plus proche', () => {
  const groups = hub.groupQuants(FILES.map((f) => ({ ...f })));
  assert.equal(hub.chooseQuant(groups, { prefer: 'Q4_K_M' }).quant, 'Q4_K_M');
  // Q5_K_M absent : on prend le plus proche sur l'échelle (Q4_K_M)
  assert.equal(hub.chooseQuant(groups, { prefer: 'Q5_K_M' }).quant, 'Q4_K_M');
  // 150 o de budget : le Q4_K_M multipart (110 o) passe encore
  const tight = hub.chooseQuant(groups, { prefer: 'Q4_K_M', maxBytes: 150 });
  assert.equal(tight.quant, 'Q4_K_M');
  assert.ok(tight.size <= 150);
  // 105 o : plus aucun Q4 ne passe, on descend dans l'échelle
  assert.equal(hub.chooseQuant(groups, { prefer: 'Q4_K_M', maxBytes: 105 }).quant, 'Q2_K');
  // à défaut de tout, le plus petit reste préférable à rien
  assert.equal(hub.chooseQuant(groups, { prefer: 'F16' }).quant, 'Q8_0');
});

test('construit les URLs, y compris via miroir', () => {
  assert.equal(
    hub.fileUrl('a/b', 'x-Q4.gguf'),
    'https://huggingface.co/a/b/resolve/main/x-Q4.gguf?download=true'
  );
  assert.equal(
    hub.fileUrl('a/b', 'x-Q4.gguf', { mirror: 'mirror' }),
    'https://hf-mirror.com/a/b/resolve/main/x-Q4.gguf?download=true'
  );
  assert.equal(hub.humanBytes(1536), '1.5 Ko');
});

/* ── Téléchargement (serveur local, jamais le réseau) ───────────────── */

function makeFileServer(getBody) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push({ url: req.url, range: req.headers.range || null });
    const body = getBody(req);
    if (!body) {
      res.writeHead(404);
      return res.end('nope');
    }
    const range = req.headers.range;
    if (range) {
      const start = Number(/bytes=(\d+)-/.exec(range)[1]);
      res.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}` });
      return res.end(body.subarray(start));
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length });
    res.end(body);
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ hits, base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) });
    })
  );
}

test('télécharge, reprend un .part et vérifie le sha256', async () => {
  const payload = crypto.randomBytes(512 * 1024);
  const sha = crypto.createHash('sha256').update(payload).digest('hex');
  const srv = await makeFileServer(() => payload);
  const dest = 'data/test-models/dl/model.gguf';

  // première tentative : on coupe après 100 Ko en laissant un .part
  fs.mkdirSync('data/test-models/dl', { recursive: true });
  fs.writeFileSync(`${dest}.part`, payload.subarray(0, 100 * 1024));
  const out = await dl.downloadFile(`${srv.base}/model.gguf`, dest, { size: payload.length, sha256: sha });
  assert.equal(out.resumed, true, 'la reprise doit utiliser Range');
  assert.equal(out.verified, true);
  assert.ok(fs.existsSync(dest));
  assert.equal(fs.statSync(dest).size, payload.length);
  assert.ok(srv.hits.some((h) => h.range === `bytes=${100 * 1024}-`));
  assert.ok(!fs.existsSync(`${dest}.part`));

  // mauvaise empreinte : le fichier doit être supprimé
  const dest2 = 'data/test-models/dl/bad.gguf';
  await assert.rejects(
    dl.downloadFile(`${srv.base}/model.gguf`, dest2, { sha256: '0'.repeat(64) }),
    /empreinte/
  );
  assert.ok(!fs.existsSync(dest2));
  await srv.close();
});

test('un téléchargement de modèle multipart se termine et laisse une trace', async () => {
  const p1 = crypto.randomBytes(64 * 1024);
  const p2 = crypto.randomBytes(32 * 1024);
  const srv = await makeFileServer((req) => (req.url.includes('part1') ? p1 : p2));
  const done = new Promise((resolve) => {
    const job = dl.startModelDownload({
      modelId: 'test/multipart',
      repo: 'test/multipart',
      files: [
        { name: 'p1.gguf', size: p1.length, sha256: crypto.createHash('sha256').update(p1).digest('hex') },
        { name: 'p2.gguf', size: p2.length, sha256: crypto.createHash('sha256').update(p2).digest('hex') },
      ],
      urls: [`${srv.base}/part1`, `${srv.base}/part2`],
      destDir: 'data/test-models/multipart',
      onDone: resolve,
    });
    assert.equal(job.status, 'queued');
  });
  const saved = await done;
  assert.equal(saved.length, 2);
  assert.equal(fs.statSync('data/test-models/multipart/p1.gguf').size, p1.length);
  assert.equal(fs.statSync('data/test-models/multipart/p2.gguf').size, p2.length);
  const finished = dl.listJobs().find((j) => j.modelId === 'test/multipart');
  assert.equal(finished.status, 'done');
  await srv.close();
});

test('on peut annuler un téléchargement en cours', async () => {
  const big = Buffer.alloc(4 * 1024 * 1024, 7);
  const srv = await new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Length': big.length });
      let sent = 0;
      const timer = setInterval(() => {
        if (sent >= big.length) {
          clearInterval(timer);
          return res.end();
        }
        res.write(big.subarray(sent, sent + 64 * 1024));
        sent += 64 * 1024;
      }, 40);
      req.on('close', () => clearInterval(timer));
    });
    server.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }));
  });
  const job = dl.startModelDownload({
    modelId: 'test/annule',
    repo: 'test/annule',
    files: [{ name: 'gros.gguf', size: big.length, sha256: null }],
    urls: [`${srv.base}/gros.gguf`],
    destDir: 'data/test-models/annule',
  });
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(dl.cancelJob(job.id));
  await new Promise((r) => setTimeout(r, 500));
  const after = dl.getJob(job.id);
  assert.equal(after.status, 'cancelled');
  await srv.close();
});

/* ── Runtime llama.cpp ─────────────────────────────────────────────── */

test('les arguments du runtime sont locaux et bornés', () => {
  const args = runtime.buildArgs({ modelPath: '/tmp/m.gguf', port: 4321, ctx: 4096, threads: 3, gpuLayers: 0, parallel: 2 });
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(args[args.indexOf('--port') + 1], '4321');
  assert.equal(args[args.indexOf('-c') + 1], '4096');
  assert.ok(args.includes('--jinja'));
  assert.ok(!args.includes('0.0.0.0'));
  assert.ok(!args.join(' ').includes('shell'));
});

test('la plateforme est reconnue et l’isolement documenté', () => {
  const spec = runtime.platformSpec('cpu');
  assert.ok(spec && spec.patterns.length && spec.ext);
  const iso = runtime.isolationReport();
  assert.equal(iso.shell, false);
  assert.equal(iso.killOnServerExit, true);
  assert.match(iso.actions, /jamais évaluée/);
});

test('sans binaire, le runtime refuse de démarrer avec un message clair', async () => {
  await runtime.detect();
  const saved = process.env.MURMUR_LLAMA_SERVER;
  process.env.MURMUR_LLAMA_SERVER = '/nope/llama-server';
  try {
    await assert.rejects(
      runtime.start({ modelPath: '/tmp/inexistant.gguf', modelId: 'x' }),
      /runtime absent|introuvable|installe/i
    );
  } finally {
    if (saved) process.env.MURMUR_LLAMA_SERVER = saved;
    else delete process.env.MURMUR_LLAMA_SERVER;
  }
});

/* ── Registre local ────────────────────────────────────────────────── */

test('importe un GGUF local et le liste', async () => {
  const models = await import('../server/models/index.js');
  const src = 'data/test-models/source.gguf';
  fs.mkdirSync('data/test-models', { recursive: true });
  fs.writeFileSync(src, Buffer.alloc(2048, 1));
  const entry = models.importLocalFile(path.resolve(src), 'Petit modèle de test');
  assert.ok(entry.id.startsWith('local-'));
  const listed = models.listInstalled();
  assert.ok(listed.some((m) => m.id === entry.id));
  const file = models.mainFile(models.findInstalled(entry.id));
  assert.ok(file && fs.existsSync(file));
  assert.ok(models.summary().usage.bytes >= 2048);
  assert.ok(models.remove(entry.id));
  assert.ok(!models.listInstalled().some((m) => m.id === entry.id));
});
