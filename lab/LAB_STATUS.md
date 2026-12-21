# État du Labo de Modèles (honnête)

Date d'inspection : 2026-12-21

## Matériel réellement détecté dans ce sandbox
- **CPU** : Intel(R) Xeon(R) Processor @ 2.60GHz — 2 threads logiques (1 cœur physique)
- **RAM** : 3.85 Go total / 3.49 Go disponible (swap : 0.00 Go)
- **Disque** : 18.81 Go libre / 20.34 Go total sur `/home/user/MURMUR`
- **GPU** : aucun GPU détecté
- **Outils d'inférence présents** : `llama-server` absent, `ollama` absent, `vllm` absent, `mergekit-yaml` absent

## Contrainte réseau du sandbox
L'accès sortant du sandbox est limité à `github.com`, `codeload.github.com`, `api.github.com`, `registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org`.
Les dépôts standard de poids open-weight (`huggingface.co`, `ollama.com`) **ne sont pas accessibles** depuis cet environnement.

## Statut d'exécution de chaque script

| Script | Statut ici | Raison / machine requise |
| --- | --- | --- |
| `lab/detect_hardware.ts` (`npm run lab:detect`) | **EXÉCUTÉ** | Inspection matérielle réelle effectuée dans le sandbox. |
| `lab/register_model.ts` | **PRÊT** (non exécuté avec un vrai serveur de modèle) | Enregistre un endpoint OpenAI-compatible local dans SQLite et refuse tout hôte externe. |
| `lab/download_and_serve.sh` | **NON EXÉCUTÉ ICI** | Pas d'accès sortant vers Hugging Face/Ollama et pas de `llama-server` installé. Pour un vrai modèle 0.5B–1.5B Q4_K_M CPU : machine avec accès réseau au dépôt choisi + `llama.cpp` compilé. Pour 2 modèles distincts 3B–8B : GPU 16–24 Go VRAM (ou Apple Silicon 24–32 Go), 32 Go RAM, 50 Go SSD libre. |
| `lab/merge_models.py` (+ `merge_configs/{linear,slerp,ties}.yml`) | **NON EXÉCUTÉ ICI** | Matériel insuffisant (3.8 Go RAM, pas de GPU) et `mergekit` / poids absents. Machine requise pour fusionner 2 modèles 3B–8B (FP16/BF16) : 32–64 Go RAM, 40–80 Go SSD libre, GPU 16–24 Go VRAM recommandé pour conversion/inférence. |

## Modèles de départ
Aucun modèle open-weight n'est prétendu « choisi » ou « testé » sans avoir été téléchargé et exécuté réellement.
Dans cet environnement, seule la **configuration de démonstration sur le fournisseur factice déterministe** (`model-fake-det`, deux agents neutres `agent-3f` à température `0.3` et `agent-9c` à température `0.9`) a été exécutée.

Aucune simulation de fusion ni d'inférence LLM réelle n'est présentée.
