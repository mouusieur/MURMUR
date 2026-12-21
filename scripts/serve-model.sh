#!/usr/bin/env bash
# MURMUR — labo de modèles : service local d'un modèle GGUF.
#
# Lance un serveur OpenAI-compatible sur 127.0.0.1 (jamais exposé à l'extérieur)
# avec, par ordre de préférence :
#   1) llama-server (llama.cpp) — binaire précompilé dans tools/llama.cpp/
#   2) python3 -m llama_cpp.server (llama-cpp-python)
#
# Usage : scripts/serve-model.sh <modèle.gguf> [port] [taille_contexte]
# Exemple : scripts/serve-model.sh models/qwen2.5-0.5b-instruct-q4_0.gguf 8081 4096
set -euo pipefail

MODEL="${1:?usage: serve-model.sh <modèle.gguf> [port] [ctx]}"
PORT="${2:-8081}"
CTX="${3:-4096}"

[ -f "$MODEL" ] || { echo "modèle introuvable : $MODEL" >&2; exit 1; }

LLAMA_SERVER=""
for cand in tools/llama.cpp/build/bin/llama-server tools/llama.cpp/llama-server "$(command -v llama-server || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then LLAMA_SERVER="$cand"; break; fi
done

if [ -n "$LLAMA_SERVER" ]; then
  echo "Serveur : $LLAMA_SERVER (llama.cpp)"
  exec "$LLAMA_SERVER" -m "$MODEL" --host 127.0.0.1 --port "$PORT" -c "$CTX"
fi

if python3 -c "import llama_cpp.server" 2>/dev/null; then
  echo "Serveur : llama-cpp-python (python3 -m llama_cpp.server)"
  export LLAMA_CPP_MODEL="$MODEL"
  export LLAMA_CPP_N_CTX="$CTX"
  export HOST=127.0.0.1
  export PORT="$PORT"
  exec python3 -m llama_cpp.server
fi

cat >&2 <<'EOF'
Aucun serveur de modèles disponible sur cette machine.
Installez l'un des deux :
  - llama.cpp : https://github.com/ggerganov/llama.cpp (binaire précompilé ou compilation)
  - llama-cpp-python : pip install llama-cpp-python
Puis relancez ce script.
EOF
exit 1
