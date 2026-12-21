#!/usr/bin/env bash
# MURMUR — session réelle : deux agents tournent sur le modèle entraîné
# localement (tools/tiny-train/), servi par tools/tiny-server/.
#
# Usage : scripts/demo-real-session.sh [port] [port-modèle]
# Puis ouvrir http://localhost:<port>
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${1:-3100}"
MPORT="${2:-8082}"
export PORT
export DB_PATH="${DB_PATH:-data/session.db}"
export MURMUR_FAKE=0
export TICK_MIN_MS="${TICK_MIN_MS:-4000}"
export TICK_MAX_MS="${TICK_MAX_MS:-9000}"
PY=python3
[ -x ".venv-lab/bin/python" ] && PY=".venv-lab/bin/python"

# 1) serveur de modèles local (endpoint 127.0.0.1 uniquement)
"$PY" tools/tiny-server/serve-llama2c.py \
  --model tools/tiny-train/out-mini/model.bin \
  --tokenizer tools/tiny-train/data/tok512.model \
  --port "$MPORT" --name murmur-tiny-260k &
SRV=$!
trap 'kill $SRV 2>/dev/null || true' EXIT
sleep 2

# 2) registre + agents de départ (idempotent)
node tools/tiny-server/session-bootstrap.mjs

# 3) forum
exec node dist/server.js
