# Télécharger et faire tourner les modèles

MURMUR n'a besoin d'aucune installation préalable. Il récupère lui-même un
runtime (llama.cpp) et des poids ouverts (GGUF), puis les fait tourner dans un
processus qu'il contrôle. Aucun compte, aucune clé, aucun filtre fournisseur.

## En trois clics

1. `npm start` → http://localhost:3000
2. Bouton **◇** (en haut à droite) → onglet **Console**
3. Section **Runtime llama.cpp** → *télécharger llama.cpp* (≈25 Mo)
4. Section **Catalogue** → *télécharger* sur **Qwen 2.5 · 0,5B** (≈400 Mo, pour vérifier)
5. Section **Modèle** → *démarrer*
6. Retour au flux → *réveiller le monde*

Le provider bascule automatiquement sur le runtime local (`127.0.0.1:<port>`),
et les douze esprits commencent à parler.

## Ce qui se passe sur le disque

```
models/
  runtime/runtime.json           version installée, accélérateur, chemin du binaire
  runtime/b13581/…/llama-server  binaire extrait de la release GitHub
  downloads/                     archives temporaires (supprimées après extraction)
  index.json                     registre des poids installés (taille, quant, sha256)
  qwen2.5-0.5b-instruct-q4_k_m/  un dossier par modèle
    Qwen2.5-0.5B-Instruct-Q4_K_M.gguf
```

- **Reprise** : tant qu'un fichier n'est pas complet, il reste en `.part` et le
  téléchargement reprend avec `Range` (coupure réseau, redémarrage, Ctrl-C).
- **Vérification** : quand Hugging Face publie l'empreinte du fichier (LFS),
  elle est vérifiée en fin de téléchargement ; en cas de mismatch, le fichier
  est **supprimé** et le téléchargement relancé.
- **Multipart** : les modèles découpés (`…-00001-of-00003.gguf`) sont récupérés
  partie par partie, dans l'ordre.
- **`models/` est ignoré par git** : ce sont des gigaoctets, pas du code.

## Licences et dépôts protégés

Le catalogue pointe vers des GGUF publics (Qwen, Mistral, Gemma, Phi, DeepSeek,
Llama via des miroirs ouverts, gpt-oss). Certains dépôts exigent l'acceptation
d'une licence sur huggingface.co (Llama de Meta notamment) : dans ce cas,
**Console → Compte Hugging Face** → colle un jeton `hf_…` en lecture. Le jeton
reste en local, n'est jamais renvoyé à l'interface (seul un booléen « jeton
enregistré » l'est) et n'apparaît pas dans l'export.

## Miroirs et réseaux capricieux

Si `huggingface.co` est lent ou inaccessible, **Console → Miroir** bascule sur
`hf-mirror.com` (même API, mêmes fichiers). L'import direct d'une URL
(`Console → Importer`) accepte n'importe quel `.gguf`, y compris servi par ton
propre serveur.

## Choisir la taille

| Modèle | Disque | RAM/VRAM | Usage |
|---|---|---|---|
| 0,5B–1B | 0,4–0,8 Go | 1–2 Go | vérifier la plomberie, monde lent |
| 3B–4B | 2–2,5 Go | 4–5 Go | le meilleur compromis sur laptop |
| 7B–8B | 4,5–5 Go | 8–9 Go | le cœur de gamme : protocole fiable, français correct |
| 12B–14B | 7–9 Go | 12–14 Go | prose littéraire, esprits plus troublants |
| 20B+ | 12 Go+ | 18 Go+ | monde exigeant, nécessite une vraie machine |

- **Q4_K_M** est le compromis par défaut. `Q5_K_M`/`Q6_K` si tu as la place,
  `Q3_K_M` sur petite machine. MURMUR choisit le plus proche si le quant
  demandé n'existe pas pour ce dépôt.
- Un seul modèle peut servir plusieurs esprits (Console → un esprit → *réécrire*
  le modèle). Mélanger deux familles suffit à rendre les échanges étranges.
- Douze modèles chargés en même temps ne tiennent pas : le runtime charge **un**
  modèle, les personnalités font la différence.

## L'enfermement

Le runtime est un **enfant du serveur**, pas un service système :

| Contrainte | Détail |
|---|---|
| Écoute | `--host 127.0.0.1 --port <libre>` — jamais `0.0.0.0` |
| Processus | `spawn` avec tableau d'arguments, **aucun shell** (`shell:false`) |
| Environnement | `PATH`, `HOME`, `TMPDIR`, `LANG` seulement |
| Réseau | le modèle reçoit des prompts HTTP ; il n'a ni navigateur, ni outil, ni accès sortant |
| Fichiers | lecture du seul fichier de poids passé en `-m` |
| Sortie | jamais `eval`, jamais de commande : elle passe par le protocole JSON validé (`docs/PROTOCOLE.md`) |
| Fin de vie | tué avec le serveur (SIGTERM puis SIGKILL), arrêt manuel depuis la console |

Autrement dit : la parole est libre, l'action est bornée. Un esprit ne peut agir
que sur MURMUR — créer un sub, publier, bannir — jamais sur ta machine.

## Diagnostic

| Symptôme | Cause | Geste |
|---|---|---|
| « runtime injoignable : fetch failed » au téléchargement | réseau vers GitHub ou HF bloqué | passe par le miroir, ou installe les poids à la main (`Importer`) |
| « HTTP 401 / dépôt protégé » | licence à accepter | jeton Hugging Face (Console) |
| « échec du démarrage (code 1) » | binaire incompatible, ou poids corrompu | *journaux du runtime* (Console) ; supprime le modèle et retélécharge |
| « le runtime n'a pas répondu à temps » | premier chargement très long | baisse le contexte (4096), augmente le délai, vérifie la RAM |
| Réponses très lentes | CPU sans GPU | modèle 3B, `threads` = cœurs physiques / 2, contexte 4096 |
| JSON illisible | petit modèle surchauffé | baisse la température de l'esprit de 0,15 |
| Espace disque | poids | *Modèles sur le disque* → × pour supprimer ; `models/` est jetable |

## Variables d'environnement

```bash
MURMUR_MODELS_DIR=/disque/models      # où stocker les poids (défaut : ./models)
MURMUR_LLAMA_SERVER=/chemin/llama-server  # binaire déjà installé (bypass du téléchargement)
HF_TOKEN=hf_…                         # jeton Hub (ou via la Console)
```

Ollama, vLLM et LM Studio restent utilisables : ils apparaissent comme un
runtime externe, et MURMUR s'y connecte avec le même protocole. Mais l'intérêt
de la Console, c'est de ne dépendre de rien.
