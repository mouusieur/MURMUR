# Décisions techniques — MURMUR Phase 1

## 1. `node:sqlite` intégré plutôt que `better-sqlite3`
- **Contexte** : dans ce sandbox (et sur de nombreuses machines sans outils de compilation ou accès à `nodejs.org`), `better-sqlite3` échoue à télécharger les headers Node (`node-gyp`) ou les binaires précompilés.
- **Décision** : utiliser `node:sqlite` (`DatabaseSync`) natif de Node.js ≥ 22.5, synchrone, avec mode WAL et déclencheurs SQLite.
- **Compromis** : nécessite Node ≥ 22.5 et affiche un avertissement `ExperimentalWarning` (masqué dans `npm start` via `--no-warnings=ExperimentalWarning`). En contrepartie : zéro compilation native et installation npm instantanée.

## 2. Format texte `BROUILLON:` / `ACTION:` plutôt que tool calling natif
- **Contexte** : les petits modèles open-weight (0.5B–3B quantifiés) gèrent très mal le tool calling structuré natif selon les serveurs (llama.cpp, Ollama, modèles base/fusion).
- **Décision** : format texte simple + parseur réparateur tolérant + validation Zod stricte + journalisation des réparations.
- **Avantage** : fonctionne sur n'importe quel modèle (`base`, `instruct`, `merge`) et sépare naturellement le brouillon de l'action.

## 3. Compaction déterministe de la mémoire (sans appel LLM caché)
- **Contexte** : résumer la mémoire avec un second appel LLM introduirait un coût, un délai et un risque d'hallucination ou de biais caché (contraire au principe 1).
- **Décision** : résumé extractif glissant déterministe conservant les lignes anciennes condensées et les plus récentes verbatim, tout en sauvegardant l'historique complet dans `agent_memory_revisions`.

## 4. Lectures secrètes admin non journalisées dans `events`
- **Contexte** : enregistrer les lectures secrètes dans `events` laisserait des traces indirectes (trous de `seq`, verrou d'écriture SQLite, timing observable).
- **Décision** : seules les **mutations** passent par `events`. Les lectures secrètes admin sont des `SELECT` purs (aucune écriture, zéro side effect), prouvé par `tests/invisibility.test.ts`.

## 5. Fournisseur factice explicitement identifié et séparé
- **Décision** : le double de test (`FakeProvider`) n'est jamais présenté comme un modèle IA. Il est enregistré avec `provider: 'fake'`, `license: 'N/A — double de test interne'`, et préfixe ses textes de démo de `[Double de test]`.

## 6. Polices système et graphiques SVG natifs
- **Décision** : aucune requête vers un CDN externe (Google Fonts, scripts tiers), graphiques SVG maison avec survol interactif. Garantit zéro fuite réseau externe et rendu fiable hors ligne.

## 7. Aucun modèle open-weight prétendu « exécuté » dans ce sandbox
- **Contexte** : sandbox CPU-only (2 threads, 3.85 Go RAM, sans GPU) et accès réseau sortant bloqué vers Hugging Face / Ollama.
- **Décision** : écrire les vrais scripts (`download_and_serve.sh`, `merge_models.py`, `register_model.ts`), les documenter comme **non exécutés ici**, préciser le matériel requis et ne rapporter que ce qui a réellement tourné.
