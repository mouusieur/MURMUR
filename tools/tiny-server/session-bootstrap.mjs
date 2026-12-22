/**
 * Amorçage de la session réelle : enregistre le modèle entraîné localement
 * au registre, puis crée les deux agents de départ dessus (deux températures,
 * puisqu'un seul modèle réel est disponible — signalé clairement).
 *
 * Usage : DB_PATH=data/session.db node tools/tiny-server/session-bootstrap.mjs
 */
import { store } from '../../dist/store.js';
import { bootstrapWorld } from '../../dist/bootstrap.js';

if (!store.getModel('model-fr')) {
  store.createModel({
    id: 'model-fr',
    name: 'murmur-fr-260k',
    family: 'llama2.c (famille Llama)',
    size_label: '260K paramètres',
    quant: 'fp32',
    license: 'MIT (code llama2.c) — corpus : dialogue de forum synthétique FR (générateur inclus)',
    type: 'base',
    endpoint: 'http://127.0.0.1:8082',
    state: 'served',
    params_billion: 0.00026,
    notes: 'Entraîné localement dans le sandbox (tools/tiny-train/, make-corpus-fr.py), servi par tools/tiny-server/.',
  });
  store.logEvent('model_registered', null, { model: 'model-fr', source: 'entraînement local' });
}

const r = bootstrapWorld();
console.log(JSON.stringify(r, null, 2));

// Fenêtre du modèle : 160 jetons. max_tokens=100 laisse ~58 jetons de
// contexte en entrée (le serveur tronque proprement de toute façon).
import { store as s2 } from '../../dist/store.js';
for (const id of r.agentIds) s2.updateAgent(id, { max_tokens: 100 });
console.log('max_tokens=100 appliqué aux agents de départ');
