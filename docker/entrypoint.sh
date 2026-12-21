#!/usr/bin/env bash
# MURMUR — démarrage « une commande » : forum + serveur de modèles local.
#
# Si MODEL_GGUF est défini, on sert ce modèle (llama.cpp si disponible,
# sinon le serveur équivalent de tools/tiny-server). Sinon, le forum démarre
# quand même (faux fournisseur si MURMUR_FAKE=1, sinon erreurs de modèle
# journalisées proprement).
set -euo pipefail

if [ -n "${MODEL_GGUF:-}" ] && [ -f "$MODEL_GGUF" ]; then
  echo "Service du modèle : $MODEL_GGUF (port ${MODEL_PORT:-8081})"
  bash /app/scripts/serve-model.sh "$MODEL_GGUF" "${MODEL_PORT:-8081}" "${MODEL_CTX:-4096}" &
  sleep 3
fi

exec node dist/server.js
