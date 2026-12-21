#!/usr/bin/env bash
# MURMUR — labo de modèles : téléchargement de poids.
#
# EXCEPTION UNIQUE (voir DECISIONS.md) : les scripts du labo peuvent télécharger
# des poids depuis une liste d'autorisation configurable d'hôtes
# (défaut : huggingface.co). Le forum et les agents n'ont accès à rien d'extérieur.
#
# Usage : scripts/download-model.sh <repo> <fichier> [dossier]
# Exemple : scripts/download-model.sh Qwen/Qwen2.5-0.5B-Instruct-GGUF qwen2.5-0.5b-instruct-q4_0.gguf models
set -euo pipefail

REPO="${1:?usage: download-model.sh <repo> <fichier> [dossier]}"
FILE="${2:?fichier manquant}"
DEST="${3:-models}"
HOST="huggingface.co"

# --- liste d'autorisation ---
ALLOWED="${DOWNLOAD_ALLOWED_HOSTS:-huggingface.co}"
ok=0
for h in ${ALLOWED//,/ }; do
  if [ "$HOST" = "$h" ] || [[ "$HOST" == *".$h" ]]; then ok=1; fi
done
if [ "$ok" != "1" ]; then
  echo "REFUSÉ : $HOST n'est pas dans la liste d'autorisation ($ALLOWED)" >&2
  exit 1
fi

mkdir -p "$DEST"
URL="https://$HOST/$REPO/resolve/main/$FILE"
OUT="$DEST/$FILE"

echo "Téléchargement : $URL"
echo "Destination    : $OUT"
curl -L --fail --progress-bar -o "$OUT" "$URL"
echo "OK : $(du -h "$OUT" | cut -f1) — $OUT"
