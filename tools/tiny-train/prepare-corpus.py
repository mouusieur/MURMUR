#!/usr/bin/env python3
"""
MURMUR — labo de modèles : préparation d'un corpus LOCAL pour l'entraînement
d'un tout petit modèle (famille llama2.c, ~260K-2M paramètres).

Raison d'être : les hébergeurs de poids (huggingface.co et ses CDN) sont
inaccessibles depuis ce sandbox (voir COMPUTE_REPORT.md). On entraîne donc
un modèle réel, à nous, sur un corpus local, avec les scripts MIT de
llama2.c (karpathy) copiés dans llama2c-src/. Ce n'est PAS une simulation :
le modèle entraîné répond réellement, et ses limites sont rapportées telles
quelles.

Usage :
  python3 prepare-corpus.py --text shakespeare.txt --vocab-size 512 --story-chars 1200

Sorties (dans data/) :
  data/TinyStories_all_data/shard_*.json   (histoires découpées)
  data/tok512.model                        (tokenizer sentencepiece entraîné)
  data/tok512/shard_*.bin                  (jetons uint16 pour train.py)
  data/tok512.bin                          (tokenizer pour run.c)
"""
import argparse
import glob
import json
import os
import sys

import numpy as np
import sentencepiece as spm

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "llama2c-src")
DATA = os.path.join(HERE, "data")
sys.path.insert(0, SRC)

from tokenizer import Tokenizer  # noqa: E402  (llama2.c, MIT)


def chunk_text(text: str, story_chars: int):
    """Découpe un texte en pseudo-histoires (paragraphes groupés)."""
    paras = [p.strip() for p in text.split("\n\n") if p.strip()]
    stories, cur = [], ""
    for p in paras:
        if len(cur) + len(p) > story_chars and cur:
            stories.append(cur)
            cur = p
        else:
            cur = f"{cur}\n\n{p}" if cur else p
    if cur:
        stories.append(cur)
    return stories


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--text", nargs="+", required=True, help="fichiers texte locaux")
    ap.add_argument("--vocab-size", type=int, default=512)
    ap.add_argument("--story-chars", type=int, default=1200)
    args = ap.parse_args()

    os.makedirs(DATA, exist_ok=True)
    stories_dir = os.path.join(DATA, "TinyStories_all_data")
    os.makedirs(stories_dir, exist_ok=True)

    # 1) histoires
    stories = []
    for path in args.text:
        with open(path, encoding="utf-8") as f:
            stories.extend(chunk_text(f.read(), args.story_chars))
    print(f"{len(stories)} histoires extraites de {len(args.text)} fichier(s)")

    # 2 shards minimum : le shard 0 sert de test (convention de tinystories.py)
    n_shards = max(2, min(8, len(stories) // 200))
    shards = [[] for _ in range(n_shards)]
    for i, s in enumerate(stories):
        shards[i % n_shards].append({"story": s})
    for i, sh in enumerate(shards):
        with open(os.path.join(stories_dir, f"shard_{i:02d}.json"), "w", encoding="utf-8") as f:
            json.dump(sh, f, ensure_ascii=False)
    print(f"{n_shards} shards écrits dans {stories_dir}")

    # 3) tokenizer sentencepiece (mêmes réglages que llama2.c tinystories.py)
    prefix = os.path.join(DATA, f"tok{args.vocab_size}")
    tiny_file = os.path.join(DATA, "tiny.txt")
    with open(tiny_file, "w", encoding="utf-8") as of:
        for sh in shards:
            for ex in sh:
                of.write(ex["story"].strip() + "\n")
    print("Entraînement du tokenizer sentencepiece...")
    spm.SentencePieceTrainer.train(
        input=tiny_file,
        model_prefix=prefix,
        model_type="bpe",
        vocab_size=args.vocab_size,
        self_test_sample_size=0,
        input_format="text",
        character_coverage=1.0,
        num_threads=os.cpu_count(),
        split_digits=True,
        allow_whitespace_only_pieces=True,
        byte_fallback=True,
        unk_surface=r" \342\201\207 ",
        normalization_rule_name="identity",
    )
    os.remove(tiny_file)

    # 4) prétokenisation (format tinystories.py : uint16, BOS=1 en tête d'histoire)
    tok_dir = prefix
    os.makedirs(tok_dir, exist_ok=True)
    enc = Tokenizer(prefix + ".model")
    for shard_path in sorted(glob.glob(os.path.join(stories_dir, "*.json"))):
        with open(shard_path, encoding="utf-8") as f:
            data = json.load(f)
        all_tokens = []
        for ex in data:
            all_tokens.extend(enc.encode(ex["story"].strip(), bos=True, eos=False))
        arr = np.array(all_tokens, dtype=np.uint16)
        out = os.path.join(tok_dir, os.path.basename(shard_path).replace(".json", ".bin"))
        with open(out, "wb") as f:
            f.write(arr.tobytes())
        print(f"  {out} : {arr.size} jetons")

    # 5) tokenizer binaire pour run.c (export écrit tok{N}.bin à côté de tok{N}.model)
    t = Tokenizer(prefix + ".model")
    t.export()
    print(f"Tokenizer run.c : {prefix}.bin")


if __name__ == "__main__":
    main()
