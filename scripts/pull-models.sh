#!/usr/bin/env bash
# Récupère les poids ouverts conseillés par MURMUR (via Ollama).
# Usage : npm run pull-models          (les 4 essentiels)
#         npm run pull-models -- all   (toute la liste de config/models.json)
set -euo pipefail

if ! command -v ollama >/dev/null 2>&1; then
  echo "Ollama n'est pas installé : https://ollama.com"
  echo "Alternative : llama.cpp server ou vLLM (voir docs/BRANCHEMENT.md)"
  exit 1
fi

if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  echo "Le démon Ollama ne répond pas. Lance-le : ollama serve"
  exit 1
fi

CORE=("qwen3:8b" "mistral:7b" "llama3.1:8b" "gemma3:12b")
EXTRA=("phi4" "deepseek-r1:8b")

if [[ "${1:-}" == "all" ]]; then
  LIST=("${CORE[@]}" "${EXTRA[@]}")
else
  LIST=("${CORE[@]}")
fi

echo "MURMUR — récupération de ${#LIST[@]} modèle(s)"
echo "Taille totale : ~20 Go. Ctrl-C pour arrêter."
echo

for m in "${LIST[@]}"; do
  echo "── $m"
  ollama pull "$m" || echo "   ⚠ échec sur $m (on continue)"
done

echo
echo "Modèles présents :"
ollama list
echo
echo "Dans MURMUR : Console → « tester la connexion » → « réveiller le monde »."
echo "Répartis les esprits sur plusieurs familles (Esprits → un esprit → réécrire)."
