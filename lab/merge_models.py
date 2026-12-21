#!/usr/bin/env python3
"""
MURMUR — Fusion de modèles open-weight via mergekit (linear, SLERP, TIES).

STATUT DANS CE SANDBOX : NON EXÉCUTÉ ICI
Raisons :
  1. Matériel insuffisant (2 vCPU, 3.8 Go RAM, aucun GPU).
     Pour fusionner deux modèles 3B–8B en FP16/BF16 : prévoir 32–64 Go RAM,
     40–80 Go SSD libre (GPU 16–24 Go VRAM recommandé pour conversion/inférence).
  2. mergekit et les poids Hugging Face ne sont pas téléchargeables dans ce sandbox.

Ce script n'exécute AUCUNE simulation. Il appelle réellement mergekit-yaml
puis enregistre la fusion dans le registre SQLite de MURMUR avec model_type='merge'.
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys


def main() -> int:
    parser = argparse.ArgumentParser(description="Fusion mergekit enregistrée dans MURMUR")
    parser.add_argument("--config", required=True, help="Fichier YAML mergekit (ex. lab/merge_configs/slerp.yml)")
    parser.add_argument("--output-dir", required=True, help="Dossier de sortie HF (dans ./models/, ignoré par Git)")
    parser.add_argument("--name", required=True, help="Nom lisible de la fusion dans le registre MURMUR")
    parser.add_argument("--license", required=True, help="Licence résultante (héritée des modèles parents)")
    parser.add_argument("--size", default="voir-config", help="Taille approximative (ex. 7B)")
    parser.add_argument("--family", default="merge", help="Famille d'architecture")
    parser.add_argument("--endpoint", default="http://127.0.0.1:8081", help="Endpoint local prévu après conversion GGUF")
    parser.add_argument("--db", default=os.environ.get("MURMUR_DB_PATH", "./data/murmur.db"))
    parser.add_argument("--dry-run", action="store_true", help="Afficher le plan sans lancer mergekit")
    args = parser.parse_args()

    if not os.path.exists(args.config):
        print(f"ERREUR : config introuvable : {args.config}", file=sys.stderr)
        return 1

    # Vérification matérielle minimale avant de démarrer une fusion
    mem_gb = 0.0
    try:
        with open("/proc/meminfo", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    mem_gb = int(line.split()[1]) / (1024 * 1024)
                    break
    except OSError:
        pass

    mergekit_bin = shutil.which("mergekit-yaml")

    print("=== MURMUR Model Lab — Fusion mergekit ===")
    print(f"Config      : {args.config}")
    print(f"Sortie      : {args.output_dir}")
    print(f"RAM détectée: {mem_gb:.1f} Go")
    print(f"mergekit    : {mergekit_bin or 'absent'}")

    if args.dry_run:
        print(f"[DRY_RUN] mergekit-yaml {args.config} {args.output_dir} --copy-tokenizer --allow-crimes")
        print(
            "[DRY_RUN] Étape suivante (conversion GGUF pour llama.cpp) : "
            f"python3 <llama.cpp>/convert_hf_to_gguf.py {args.output_dir} --outtype q8_0"
        )
        print(
            "[DRY_RUN] Enregistrement MURMUR : "
            f"npx tsx lab/register_model.ts --name \"{args.name}\" --model-id \"{os.path.basename(args.output_dir)}\" "
            f"--endpoint \"{args.endpoint}\" --family \"{args.family}\" --size \"{args.size}\" "
            f"--quant bf16-merge --license \"{args.license}\" --type merge --status stopped"
        )
        return 0

    if not mergekit_bin:
        print(
            "ERREUR : 'mergekit-yaml' introuvable. Installez mergekit dans un environnement adapté "
            "(pip install mergekit) sur une machine disposant de 32–64 Go RAM.",
            file=sys.stderr,
        )
        return 2

    if mem_gb and mem_gb < 16.0:
        print(
            f"AVERTISSEMENT / REFUS PRUDENT : RAM ({mem_gb:.1f} Go) inférieure à 16 Go. "
            "Relancez sur une machine adaptée (32–64 Go RAM pour 3B–8B).",
            file=sys.stderr,
        )
        return 3

    os.makedirs(args.output_dir, exist_ok=True)
    cmd = [mergekit_bin, args.config, args.output_dir, "--copy-tokenizer"]
    print("Exécution :", " ".join(cmd))
    subprocess.run(cmd, check=True)

    reg_cmd = [
        "npx",
        "tsx",
        "lab/register_model.ts",
        "--name",
        args.name,
        "--model-id",
        os.path.basename(args.output_dir),
        "--endpoint",
        args.endpoint,
        "--family",
        args.family,
        "--size",
        args.size,
        "--quant",
        "bf16",
        "--license",
        args.license,
        "--type",
        "merge",
        "--status",
        "stopped",
        "--notes",
        f"Fusion mergekit depuis {args.config} vers {args.output_dir} (non encore servie : convertir en GGUF si utilisé avec llama-server).",
        "--db",
        args.db,
    ]
    subprocess.run(reg_cmd, check=True)
    print("Fusion terminée et enregistrée dans MURMUR.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
