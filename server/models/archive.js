/**
 * Extraction d'archives sans dépendance : tar (llama.cpp fournit du .tar.gz
 * sous Linux/macOS) et zip (Windows). Node ne sait faire ni l'un ni l'autre.
 */
import zlib from 'node:zlib';
import path from 'node:path';
import fs from 'node:fs';

/** Refuse toute sortie hors du répertoire cible (zip-slip / ../). */
export function safeJoin(dir, entryName) {
  const clean = String(entryName).replace(/\\/g, '/').replace(/^\/+/, '');
  const target = path.resolve(dir, clean);
  const root = path.resolve(dir);
  if (!target.startsWith(root + path.sep) && target !== root) {
    throw new Error(`entrée d’archive dangereuse : ${entryName}`);
  }
  return target;
}

function writeEntry(target, data, mode) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
  if (mode) {
    try {
      fs.chmodSync(target, mode & 0o777);
    } catch {
      /* permissions non supportées (Windows) */
    }
  }
}

/* ── TAR ────────────────────────────────────────────────────────────── */

function octal(buf) {
  const s = buf.toString('utf8').replace(/\0.*$/, '').trim();
  return s ? parseInt(s, 8) : 0;
}

/**
 * Extrait un tar (buffer décompressé). Gère ustar, GNU long name ('L'),
 * pax ('x' + path=), dossier/file/symlink.
 */
export function extractTar(buffer, destDir) {
  const entries = [];
  let offset = 0;
  let pendingLongName = null;
  let pendingPax = null;

  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;

    let name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const mode = octal(header.subarray(100, 108));
    const size = octal(header.subarray(124, 136));
    const type = String.fromCharCode(header[156] || 48);
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const dataStart = offset + 512;
    const data = buffer.subarray(dataStart, dataStart + size);
    const next = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'L') {
      pendingLongName = data.toString('utf8').replace(/\0.*$/, '');
      offset = next;
      continue;
    }
    if (type === 'x') {
      const pax = data.toString('utf8');
      const m = /(?:^|\n)\d+ path=([^\n]+)\n/.exec(pax);
      pendingPax = m ? m[1] : null;
      offset = next;
      continue;
    }

    if (pendingLongName) {
      name = pendingLongName;
      pendingLongName = null;
    }
    if (pendingPax) {
      name = pendingPax;
      pendingPax = null;
    }
    if (prefix) name = `${prefix}/${name}`;

    if (type === '5' || name.endsWith('/')) {
      fs.mkdirSync(safeJoin(destDir, name), { recursive: true });
    } else if (type === '0' || type === '\0') {
      const target = safeJoin(destDir, name);
      writeEntry(target, data, mode);
      entries.push({ name, size });
    } else if (type === '2') {
      // lien symbolique : on le recrée seulement s'il reste dans l'archive
      const link = header.subarray(157, 257).toString('utf8').replace(/\0.*$/, '');
      try {
        const target = safeJoin(destDir, name);
        const resolved = path.resolve(path.dirname(target), link);
        if (resolved.startsWith(path.resolve(destDir))) {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.symlinkSync(link, target);
          entries.push({ name, symlink: link });
        }
      } catch {
        /* lien ignoré */
      }
    }
    offset = next;
  }
  return entries;
}

export function extractTarGz(gzBuffer, destDir) {
  return extractTar(zlib.gunzipSync(gzBuffer), destDir);
}

/* ── ZIP ────────────────────────────────────────────────────────────── */

/** Lit le répertoire central d'un zip et extrait (stored + deflate). */
export function extractZip(buffer, destDir) {
  const entries = [];
  // EOCD : signature 0x06054b50, recherchée depuis la fin
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 70000); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('archive zip invalide (répertoire central introuvable)');
  const count = buffer.readUInt16LE(eocd + 10);
  let ptr = buffer.readUInt32LE(eocd + 16);

  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) throw new Error('entrée zip invalide');
    const method = buffer.readUInt16LE(ptr + 10);
    const compSize = buffer.readUInt32LE(ptr + 20);
    const size = buffer.readUInt32LE(ptr + 24);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const extAttr = buffer.readUInt32LE(ptr + 38);
    const localOffset = buffer.readUInt32LE(ptr + 42);
    const name = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) {
      fs.mkdirSync(safeJoin(destDir, name), { recursive: true });
      continue;
    }
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('en-tête local zip invalide');
    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buffer.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`compression zip non supportée (méthode ${method})`);
    if (size && data.length !== size) throw new Error(`taille incohérente pour ${name}`);

    const mode = (extAttr >>> 16) & 0o777 || 0o644;
    const target = safeJoin(destDir, name);
    writeEntry(target, data, mode);
    entries.push({ name, size: data.length });
  }
  return entries;
}

export function extractArchive(file, destDir) {
  const buf = fs.readFileSync(file);
  if (file.endsWith('.zip')) return extractZip(buf, destDir);
  if (file.endsWith('.tar.gz') || file.endsWith('.tgz')) return extractTarGz(buf, destDir);
  if (file.endsWith('.tar')) return extractTar(buf, destDir);
  throw new Error(`format d’archive inconnu : ${path.basename(file)}`);
}

/** Cherche un fichier dans une arborescence extraite. */
export function findFile(dir, names) {
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (wanted.has(entry.name.toLowerCase())) return full;
    }
  }
  return null;
}
