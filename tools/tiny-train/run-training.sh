#!/usr/bin/env bash
# MURMUR — labo : entraînement d'un tout petit modèle (famille llama2.c) sur CPU.
# Voir prepare-corpus.py pour la préparation des données, et COMPUTE_REPORT.md
# pour les résultats réels de l'essai.
set -euo pipefail
cd "$(dirname "$0")"
PY="${PYTHON:-python3}"
[ -x ".venv-lab/bin/python" ] && PY=".venv-lab/bin/python"
[ -x "../../.venv-lab/bin/python" ] && PY="../../.venv-lab/bin/python"

cp -f llama2c-src/configurator.py configurator.py
export PYTHONPATH="$PWD/llama2c-src"
# Matrices minuscules : un seul thread bat souvent OpenMP sur 2 cœurs.
export OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1

exec "$PY" -u llama2c-src/train.py \
  --out_dir="${OUT_DIR:-out-mini}" \
  --device=cpu --dtype=float32 --compile=False \
  --vocab_source=custom --vocab_size="${VOCAB_SIZE:-512}" \
  --dim="${DIM:-64}" --n_layers="${N_LAYERS:-5}" --n_heads="${N_HEADS:-8}" --n_kv_heads="${N_KV_HEADS:-4}" --multiple_of=4 \
  --batch_size=32 --max_seq_len="${MAX_SEQ_LEN:-128}" --gradient_accumulation_steps=1 \
  --learning_rate=1e-3 --dropout=0.05 --weight_decay=0.01 --beta2=0.99 \
  --max_iters="${MAX_ITERS:-1200}" --warmup_iters=60 \
  --eval_interval=200 --eval_iters=8 --log_interval=10
