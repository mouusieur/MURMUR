#!/usr/bin/env bash
# MURMUR — labo de modèles : fusion de modèles (linear, SLERP, TIES...).
#
# STATUT : NON EXÉCUTÉ ICI dans le sandbox (ressources insuffisantes pour
# charger plusieurs modèles en mémoire — voir COMPUTE_REPORT.md). Aucune
# simulation : si les ressources manquent, ce script s'arrête et le dit.
#
# Nécessite : mergekit (pip install mergekit), RAM dispo ≈ 2× taille des
# modèles source, idéalement un GPU. Sur CPU, prévoir lent mais possible
# pour de tout petits modèles (≤ 1B).
#
# Usage : scripts/merge-models.sh <config.yml> <nom-du-modèle-merge>
# Exemple : scripts/merge-models.sh scripts/merge-config.example.yml murmur-slerp-0.5b
set -euo pipefail

CONFIG="${1:?usage: merge-models.sh <config.yml> <nom>}"
NAME="${2:?nom du modèle fusionné manquant}"

if ! python3 -c "import mergekit" 2>/dev/null; then
  echo "mergekit n'est pas installé (pip install mergekit)."
  echo "Étape NON EXÉCUTÉE ici — pas de simulation."
  exit 2
fi

# Mémoire disponible : refuser proprement si trop juste (< 2.5 Go).
AVAIL_KB=$(grep MemAvailable /proc/meminfo | awk '{print $2}')
if [ "${AVAIL_KB:-0}" -lt 2621440 ]; then
  echo "Mémoire disponible insuffisante ($((AVAIL_KB/1024)) MiB < 2560 MiB)."
  echo "Étape NON EXÉCUTÉE ici — pas de simulation. Voir COMPUTE_REPORT.md."
  exit 3
fi

mkdir -p models
OUT="models/$NAME"
echo "Fusion selon $CONFIG → $OUT"
python3 -m mergekit.multi "$CONFIG" "$OUT" --copy-tokenizer

cat <<EOF

Fusion terminée : $OUT
Enregistrez-la dans le registre MURMUR (panneau admin → Modèles) :
  nom       : $NAME
  type      : merge
  endpoint  : http://127.0.0.1:<port> (après scripts/serve-model.sh $OUT)
  licence   : celle des modèles source (la plus restrictive s'applique)
EOF
