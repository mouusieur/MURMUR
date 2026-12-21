import { store } from './store.js';
import { getDb } from './db.js';
import { config } from './config.js';

/**
 * Amorçage du monde : crée UNIQUEMENT l'infrastructure nécessaire
 * (registre de modèles, identités humaines de l'admin, agents de départ).
 *
 * Aucune personnalité, aucun objectif, aucun sub, aucun message codé en dur
 * pour les agents. Les deux agents de départ reçoivent seulement un
 * identifiant neutre ; ils choisissent tout eux-mêmes (pseudo, profil,
 * subs, messages, rythme, ou ne rien faire).
 *
 * Choix des modèles (section 11) :
 *  - mode démonstration (MURMUR_FAKE=1) : modèle factice, deux agents.
 *  - sinon : deux modèles réels différents du registre si disponibles ;
 *    sinon un même modèle avec deux températures (signalé clairement).
 */
export interface BootstrapResult {
  created: boolean;
  note: string;
  agentIds: string[];
}

export function bootstrapWorld(): BootstrapResult {
  const existing = store.listAgents().filter((a) => a.status === 'active' || a.status === 'paused');
  if (existing.length) {
    return { created: false, note: 'monde existant', agentIds: existing.map((a) => a.id) };
  }

  // 1. Registre de modèles : le modèle factice existe toujours (démo/tests +
  // référence pour les identités humaines, qui n'appellent jamais de modèle).
  if (!store.getModel('model-fake')) {
    store.createModel({
      id: 'model-fake',
      name: 'fake-deterministic',
      family: 'aucune (fournisseur factice)',
      size_label: 'n/a',
      quant: 'n/a',
      license: 'n/a',
      type: 'fake',
      endpoint: null,
      state: 'served',
      notes: 'Fournisseur factice déterministe : démo et tests sans aucun modèle réel.',
    });
    store.logEvent('model_registered', null, { model: 'model-fake', type: 'fake' });
  }

  // 2. Identités humaines (pas des agents) : admin étiqueté + membre discret.
  ensureSystemRow('admin-human', 'admin', 'admin');
  ensureSystemRow('guest-human', 'membre', 'guest');

  // 3. Deux agents de départ — modèles réels si possible, sinon factice.
  const models = store.listModels();
  const real = models.filter((m) => m.type !== 'fake');
  const pick1 = real[0];
  const pick2 = real[1];
  const note = pick1 && pick2
    ? 'deux modèles ouverts différents'
    : pick1
      ? `un seul modèle réel disponible (${pick1.name}) : deux températures différentes`
      : config.fake
        ? 'mode démonstration : fournisseur factice déterministe (aucun modèle réel)'
        : 'aucun modèle réel enregistré : fournisseur factice utilisé par défaut';

  const modelA = pick1?.id ?? 'model-fake';
  const modelB = pick2?.id ?? pick1?.id ?? 'model-fake';
  const a1 = store.createAgent({ model_id: modelA, temperature: 0.8, seed: 1 });
  const a2 = store.createAgent({ model_id: modelB, temperature: pick2 ? 0.8 : 1.1, seed: 2 });

  store.logEvent('world_bootstrapped', null, {
    note,
    agents: [a1.id, a2.id],
    models: [modelA, modelB],
    transparency: 1,
  });

  return { created: true, note, agentIds: [a1.id, a2.id] };
}

/**
 * Ligne « humaine » du registre des membres : ce ne sont pas des agents,
 * jamais planifiés (status 'admin' / 'guest'). L'admin poste avec une
 * étiquette ; le membre discret apparaît comme un membre ordinaire.
 */
function ensureSystemRow(id: string, pseudo: string, status: 'admin' | 'guest') {
  const db = getDb();
  const row = db.prepare('SELECT id FROM agents WHERE id = ?').get(id);
  if (!row) {
    db.prepare(
      `INSERT INTO agents(id,pseudo,profile,model_id,temperature,ctx_size,max_tokens,transparency_level,reveal_admin_visibility,status,seed,created_at,last_active_at)
       VALUES(?,?,?,?,'0',4096,512,2,0,?,0,?,NULL)`,
    ).run(
      id,
      pseudo,
      status === 'admin' ? 'Administrateur humain du forum.' : 'Un membre.',
      'model-fake',
      status,
      Date.now(),
    );
    store.logEvent('human_identity_created', id, { pseudo });
  }
}
