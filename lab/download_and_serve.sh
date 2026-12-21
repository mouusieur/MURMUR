#!/usr/bin/env bash
# ==============================================================================
# MURMUR — Téléchargement d'un modèle open-weight GGUF et lancement local
# STATUT DANS CE SANDBOX : NON EXÉCUTÉ ICI
# Raison : accès sortant bloqué vers huggingface.co / ollama.com dans ce sandbox
#          et matériel limité (2 vCPU, 3.8 Go RAM, aucun GPU).
# ==============================================================================
set -euo pipefail

MODEL_URL="${1:-}"
MODEL_NAME="${2:-}"
FAMILY="${3:-open-weight}"
SIZE_LABEL="${4:-unknown}"
QUANT="${5:-Q4_K_M}"
LICENSE_NAME="${6:-voir-carte-modele}"
MODEL_TYPE="${7:-instruct}"
PORT="${PORT:-8080}"
CTX_SIZE="${CTX_SIZE:-4096}"
MODELS_DIR="${MODELS_DIR:-./models}"
SHA256_EXPECTED="${SHA256_EXPECTED:-}"
DRY_RUN="${DRY_RUN:-0}"

if [[ -z "$MODEL_URL" || -z "$MODEL_NAME" ]]; then
  echo "Usage :"
  echo "  $0 <URL_GGUF_DIRECTE> <NOM> [FAMILLE] [TAILLE] [QUANT] [LICENCE] [base|instruct|merge|other]"
  echo ""
  echo "Variables optionnelles : PORT=8080 CTX_SIZE=4096 MODELS_DIR=./models SHA256_EXPECTED=... DRY_RUN=1"
  echo "Les poids sont enregistrés dans ./models/ (ignoré par Git)."
  echo ""
  echo "Prérequis locaux :"
  echo "  - llama-server (compilé depuis https://github.com/ggml-org/llama.cpp)"
  echo "  - Accès réseau vers le dépôt open-weight choisi (ex. Hugging Face)"
  exit 1
fi

mkdir -p "$MODELS_DIR"
FILENAME="$(basename "${MODEL_URL%%\?*}")"
DEST="${MODELS_DIR}/${FILENAME}"

echo "=== MURMUR Model Lab ==="
echo "Cible     : $DEST"
echo "Port      : 127.0.0.1:${PORT}"
echo "Contexte  : $CTX_SIZE tokens"
echo "Licence   : $LICENSE_NAME"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[DRY_RUN] Commande de téléchargement : curl -fL \"$MODEL_URL\" -o \"$DEST\""
  echo "[DRY_RUN] Commande serveur           : llama-server --host 127.0.0.1 --port \"$PORT\" -m \"$DEST\" -c \"$CTX_SIZE\""
  echo "[DRY_RUN] Enregistrement MURMUR      : npx tsx lab/register_model.ts --name \"$MODEL_NAME\" --model-id \"$FILENAME\" --endpoint \"http://127.0.0.1:${PORT}\" --family \"$FAMILY\" --size \"$SIZE_LABEL\" --quant \"$QUANT\" --license \"$LICENSE_NAME\" --type \"$MODEL_TYPE\""
  exit 0
fi

if ! command -v llama-server >/dev/null 2>&1; then
  echo "ERREUR : 'llama-server' introuvable. Installez ou compilez llama.cpp avant d'exécuter ce script." >&2
  exit 2
fi

if [[ ! -f "$DEST" ]]; then
  echo "Téléchargement depuis ${MODEL_URL} ..."
  curl -fL --retry 3 -o "$DEST" "$MODEL_URL"
else
  echo "Fichier déjà présent : $DEST"
fi

if [[ -n "$SHA256_EXPECTED" ]]; then
  echo "Vérification SHA-256 ..."
  echo "${SHA256_EXPECTED}  ${DEST}" | sha256sum -c -
fi

echo "Démarrage de llama-server sur http://127.0.0.1:${PORT} ..."
llama-server --host 127.0.0.1 --port "$PORT" -m "$DEST" -c "$CTX_SIZE" > "${MODELS_DIR}/llama-server-${PORT}.log" 2>&1 &
SERVER_PID=$!
echo "PID llama-server : $SERVER_PID (log : ${MODELS_DIR}/llama-server-${PORT}.log)"

for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:${PORT}/v1/models" >/dev/null 2>&1; then
    echo "Serveur prêt !"
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "ERREUR : llama-server s'est arrêté prématurément." >&2
    tail -n 30 "${MODELS_DIR}/llama-server-${PORT}.log" >&2
    exit 3
  fi
  sleep 1
done

npx tsx lab/register_model.ts \
  --name "$MODEL_NAME" \
  --model-id "$FILENAME" \
  --endpoint "http://127.0.0.1:${PORT}" \
  --family "$FAMILY" \
  --size "$SIZE_LABEL" \
  --quant "$QUANT" \
  --license "$LICENSE_NAME" \
  --type "$MODEL_TYPE" \
  --status served \
  --notes "Servi via llama-server PID ${SERVER_PID} depuis ${DEST}"

echo "Modèle enregistré dans MURMUR. Pour arrêter le serveur : kill ${SERVER_PID}"
