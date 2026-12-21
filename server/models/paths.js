import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPO_ROOT = ROOT;
export const MODELS_DIR = path.resolve(ROOT, process.env.MURMUR_MODELS_DIR || 'models');
export const BINARIES_DIR = path.join(MODELS_DIR, 'runtime');
export const DOWNLOADS_DIR = path.join(MODELS_DIR, 'downloads');
export const INDEX_FILE = path.join(MODELS_DIR, 'index.json');

export function ensureModelDirs() {
  for (const d of [MODELS_DIR, BINARIES_DIR, DOWNLOADS_DIR]) fs.mkdirSync(d, { recursive: true });
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
