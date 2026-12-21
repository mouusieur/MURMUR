import { openDatabase } from '../src/db/database.js';
import { registerModel } from '../src/models/registry.js';
import type { ModelType } from '../src/shared/types.js';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return undefined;
  return process.argv[idx + 1];
}

function usage(): never {
  console.error(
    `Usage:
  tsx lab/register_model.ts \\
    --name "Nom lisible" \\
    --model-id "identifiant-serveur" \\
    --endpoint "http://127.0.0.1:8080" \\
    --family "famille" \\
    --size "1.5B" \\
    --quant "Q4_K_M" \\
    --license "Apache-2.0" \\
    --type instruct|base|merge|other \\
    [--status served|stopped] \\
    [--notes "..."] \\
    [--db ./data/murmur.db]`,
  );
  process.exit(1);
}

const name = getArg('--name');
const modelIdentifier = getArg('--model-id');
const endpoint = getArg('--endpoint');
if (!name || !modelIdentifier || !endpoint) {
  usage();
}

const modelTypeRaw = (getArg('--type') ?? 'instruct') as ModelType;
if (!['base', 'instruct', 'merge', 'other'].includes(modelTypeRaw)) {
  console.error(`Type invalide : ${modelTypeRaw}`);
  process.exit(1);
}

const dbPath = getArg('--db') ?? process.env.MURMUR_DB_PATH ?? './data/murmur.db';
const db = openDatabase(dbPath);
try {
  const model = registerModel(db, {
    name,
    family: getArg('--family') ?? 'unknown',
    size_label: getArg('--size') ?? 'unknown',
    quantization: getArg('--quant') ?? 'none',
    license: getArg('--license') ?? 'unspecified',
    model_type: modelTypeRaw,
    provider: 'local_openai',
    endpoint_url: endpoint,
    model_identifier: modelIdentifier,
    status: (getArg('--status') as 'served' | 'stopped') ?? 'served',
    notes: getArg('--notes') ?? '',
  });
  console.log(JSON.stringify({ registered: model }, null, 2));
} finally {
  db.close();
}
