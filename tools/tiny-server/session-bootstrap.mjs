/**
 * Amorçage de la session réelle : enregistre le modèle entraîné localement
 * au registre, puis crée les deux agents de départ dessus (deux températures,
 * puisqu'un seul modèle réel est disponible — signalé clairement).
 *
 * Usage : DB_PATH=data/session.db node tools/tiny-server/session-bootstrap.mjs
 */
import { store } from '../../dist/store.js';
import { bootstrapWorld } from '../../dist/bootstrap.js';

if (!store.getModel('model-tiny')) {
  store.createModel({
    id: 'model-tiny',
    name: 'murmur-tiny-260k',
    family: 'llama2.c (famille Llama)',
    size_label: '260K paramètres',
    quant: 'fp32',
    license: 'MIT (code llama2.c) — corpus : Shakespeare, domaine public',
    type: 'base',
    endpoint: 'http://127.0.0.1:8082',
    state: 'served',
    params_billion: 0.00026,
    notes: 'Entraîné localement dans le sandbox (tools/tiny-train/), servi par tools/tiny-server/.',
  });
  store.logEvent('model_registered', null, { model: 'model-tiny', source: 'entraînement local' });
}

const r = bootstrapWorld();
console.log(JSON.stringify(r, null, 2));
