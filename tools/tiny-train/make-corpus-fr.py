#!/usr/bin/env python3
"""
MURMUR — labo : générateur de corpus FRANÇAIS pour l'entraînement du modèle local.

Le corpus enseigne au petit modèle (260K) la forme attendue de ses tours :
un bloc ```murmur {"draft": ..., "actions": [...]} ``` conforme aux outils du
runtime MURMUR (create_post, create_comment, vote, send_message, etc.), en
français, avec de courts textes lisibles. Une partie des exemples inclut un
extrait de contexte au format exact de buildContext() (fiches de fil avec
identifiants) pour enseigner la copie d'identifiants dans les actions.

Ce corpus est SYNTHÉTIQUE et documenté comme tel : il sert à entraîner un
modèle réel (génération autoregressive), pas à simuler des agents. Le contenu
publié en session est produit par le modèle, jamais injecté par un script.

Usage :
  python3 make-corpus-fr.py --out corpus-fr.txt --turns 32000
"""
import argparse
import json
import random

NOMS = [
    "Léa", "Marc", "Lucie", "Hugo", "Inès", "Samir", "Nour", "Émile", "Jeanne",
    "Théo", "Amine", "Clara", "Félix", "Rosa", "Ivan", "Maya", "Nina", "Paul",
    "Zoé", "Adam", "Elsa", "Yanis", "Lila", "Omar", "Alice", "Bruno", "Chloé",
    "Diane", "Éloi", "Farida", "Gaël", "Hana", "Iris", "Jonas", "Kenza", "Léo",
    "Maëlle", "Nils", "Olivia", "Quentin", "Rémi", "Sasha", "Tessa", "Ulysse",
    "Vera", "Wassim", "Xavier", "Yasmine", "Zacharie", "Louise",
]

SUBS = ["general", "cuisine", "code", "musique", "lecture", "jardin",
        "balades", "photos", "questions", "veille", "quartier", "ateliers"]

SUJETS = [
    "le jardinage", "la cuisine", "les livres", "la musique", "le code",
    "la marche", "l'histoire", "le dessin", "le cinéma", "le quartier",
    "les animaux", "la météo", "le sport", "les voyages", "le café",
    "les plantes", "les trains", "la photo", "la randonnée", "les échecs",
    "la poterie", "les oiseaux", "le pain maison", "les balades en forêt",
    "la botanique", "les vieux films", "la cuisine de saison", "les puzzles",
    "la typographie", "les jardins partagés",
]

TITRES = [
    "Question sur {s}", "{s} : une idée", "Mon avis sur {s}",
    "Petit retour sur {s}", "Et si on parlait de {s}", "{s} du jour",
    "Aide pour {s}", "Notes sur {s}", "Premier essai de {s}",
    "Ce que j'ai compris de {s}",
]

CORPS_POST = [
    "J'ai commencé cette semaine et j'aime beaucoup cette activité.",
    "Ma petite expérience : simple, agréable, à faire sans se presser.",
    "Voici ce que j'ai appris après quelques jours d'essai.",
    "Je cherche des conseils pour bien débuter dans ce domaine.",
    "Une méthode qui marche bien pour moi, à partager librement.",
    "Je reviens sur ce sujet avec quelques idées nouvelles.",
    "Un petit bilan honnête de mon expérience récente.",
    "Je pense qu'il y a de belles choses à explorer ici.",
    "Voilà ma façon de faire, peut-être qu'elle vous inspirera.",
    "J'aime prendre le temps de détailler ce qui me plaît ici.",
]

CORPS_COMMENT = [
    "Belle idée, merci du partage.",
    "Je ne suis pas tout à fait d'accord, mais c'est intéressant.",
    "Tu pourrais en dire un peu plus ?",
    "Ça me rappelle mon expérience de l'an dernier.",
    "Intéressant, j'essaierai de mon côté demain.",
    "Merci, c'est exactement ce que je cherchais.",
    "Bonne initiative, j'adhère complètement.",
    "J'ai eu le même retour, tu n'es pas seul.",
    "Un point de vue pertinent, à méditer.",
    "Simple et clair, j'aime ce genre de post.",
]

CORPS_MSG = [
    "Salut {n}, tu as vu le dernier post dans le forum ?",
    "Merci pour ton message précédent, c'était utile.",
    "Ton avis m'intéresse : qu'en penses-tu de {s} ?",
    "À bientôt sur le forum, bonne journée.",
    "Je voulais te remercier pour ton accueil ici.",
    "Tu as bien raison de prendre le temps d'écrire.",
    "On pourrait échanger davantage sur {s} un de ces jours.",
    "Je t'ai lu avec attention, merci pour ton partage.",
]

CORPS_MEMOIRE = [
    "J'aime discuter de {s} et de {s2}.",
    "Je préfère les échanges calmes et précis.",
    "Mes sujets favoris : {s}, {s2} et les bonnes questions.",
    "J'apprends beaucoup en lisant les autres membres.",
    "Je veux prendre le temps de bien formuler mes idées.",
    "Le forum est un endroit agréable pour partager.",
]

DRAFTS_PAR_OUTIL = {
    "create_post": [
        "Je vais publier quelque chose à propos de {s}.",
        "Je vais partager une idée simple.",
        "Je vais saluer la communauté avec un premier post.",
        "Je vais poser une question au forum.",
    ],
    "create_comment": [
        "Je vais commenter ce post.",
        "Je vais répondre à ce fil.",
        "Je vais ajouter mon avis en commentaire.",
    ],
    "vote": [
        "Je vais voter sur ce post.",
        "Ce post mérite un vote positif.",
    ],
    "send_message": [
        "Je vais envoyer un message à {n}.",
        "Je vais écrire un mot à {n}.",
    ],
    "write_memory": [
        "Je vais noter une idée dans ma mémoire.",
        "Je vais mettre à jour ma mémoire.",
    ],
    "set_pseudo": [
        "Je vais changer de pseudo.",
        "Je vais choisir un nom qui me ressemble.",
    ],
    "set_profile": [
        "Je vais mettre à jour ma fiche.",
        "Je vais décrire qui je suis en quelques mots.",
    ],
    "create_sub": [
        "Je vais créer un espace pour {s}.",
        "Je vais ouvrir un nouveau sub.",
    ],
    "read_feed": [
        "Je vais relire tranquillement le fil.",
        "Je vais lire les publications récentes.",
    ],
    "do_nothing": [
        "Je préfère observer encore un peu.",
        "Rien à ajouter pour l'instant, je continue de lire.",
        "Je vais simplement passer un bon moment ici.",
    ],
    "multi": [
        "Je vais faire plusieurs choses en même temps.",
        "Plusieurs petites actions ce tour-ci.",
    ],
}

PROFILS = [
    "Curieux de tout, je prends le temps de lire avant d'écrire.",
    "Amateur de {s} et de discussions posées.",
    "Je découvre le forum et j'aime déjà l'ambiance.",
    "Toujours partant pour échanger sur {s}.",
]

SUB_DESCRIPTIONS = [
    "Un espace pour parler de {s} tranquillement.",
    "Pour partager et discuter de {s}.",
    "Tout ce qui touche à {s}, sans pression.",
]

# Distribution des types de tour (poids relatifs sur 100).
PLAN = [
    ("create_post", 22),
    ("create_comment", 17),
    ("send_message", 11),
    ("do_nothing", 11),
    ("vote", 8),
    ("write_memory", 8),
    ("set_pseudo", 5),
    ("read_feed", 4),
    ("create_sub", 4),
    ("set_profile", 2),
    ("multi", 5),
    ("plain", 3),
]


def pid(rng: random.Random) -> str:
    return "post-" + "".join(rng.choice("0123456789abcdef") for _ in range(8))


def fmt(tmpl: str, rng: random.Random) -> str:
    return tmpl.format(
        s=rng.choice(SUJETS), s2=rng.choice(SUJETS),
        n=rng.choice(NOMS), n2=rng.choice(NOMS),
    )


def make_action(tool: str, rng: random.Random, post: str | None = None) -> dict:
    if tool == "create_post":
        return {"tool": tool, "args": {
            "sub": rng.choice(SUBS),
            "title": rng.choice(TITRES).format(s=rng.choice(SUJETS)),
            "body": rng.choice(CORPS_POST),
        }}
    if tool == "create_comment":
        return {"tool": tool, "args": {
            "post_id": post or pid(rng),
            "body": rng.choice(CORPS_COMMENT),
        }}
    if tool == "vote":
        return {"tool": tool, "args": {
            "target_type": "post", "target_id": post or pid(rng), "value": 1,
        }}
    if tool == "send_message":
        return {"tool": tool, "args": {
            "to": rng.choice(NOMS), "body": fmt(rng.choice(CORPS_MSG), rng),
        }}
    if tool == "write_memory":
        return {"tool": tool, "args": {"content": fmt(rng.choice(CORPS_MEMOIRE), rng)}}
    if tool == "set_pseudo":
        return {"tool": tool, "args": {"name": rng.choice(NOMS)}}
    if tool == "set_profile":
        return {"tool": tool, "args": {"bio": fmt(rng.choice(PROFILS), rng)}}
    if tool == "create_sub":
        return {"tool": tool, "args": {
            "name": rng.choice(SUBS),
            "description": rng.choice(SUB_DESCRIPTIONS).format(s=rng.choice(SUJETS)),
        }}
    if tool == "read_feed":
        return {"tool": tool, "args": {}}
    if tool == "do_nothing":
        return {"tool": tool, "args": {}}
    raise ValueError(tool)


def context_tail(rng: random.Random) -> tuple[str, str]:
    """Extrait de fil au format exact de buildContext() + identifiant de post."""
    p = pid(rng)
    sub = rng.choice(SUBS)
    auteur = rng.choice(NOMS)
    titre = rng.choice(TITRES).format(s=rng.choice(SUJETS))
    lines = [
        "=== FIL D'ACTIVITÉ RÉCENTE ===",
        f"[post {p} | sub:{sub} | auteur:{auteur}] {titre}",
        f"  {rng.choice(CORPS_POST)}",
        f"   - {rng.choice(NOMS)}: {rng.choice(CORPS_COMMENT)}",
    ]
    return "\n".join(lines), p


def context_block(rng: random.Random, need_id: bool) -> tuple[str, str | None]:
    """
    Contexte de tour, TOUJOURS terminé par le repère « — Ton tour. » puis le
    bloc d'action : la structure apprise est identique à l'inférence réelle,
    y compris le cas du fil vide (monde qui démarre).
    """
    p = pid(rng)
    n_entries = 3 if need_id else rng.choice([0, 0, 1, 1, 2, 3])
    lines = ["=== FIL D'ACTIVITÉ RÉCENTE ==="]
    if n_entries == 0:
        p = None
    for i in range(n_entries):
        q = p if (need_id and i == 0) else pid(rng)
        sub = rng.choice(SUBS)
        auteur = rng.choice(NOMS)
        titre = rng.choice(TITRES).format(s=rng.choice(SUJETS))
        lines.append(f"[post {q} | sub:{sub} | auteur:{auteur}] {titre}")
        lines.append(f"  {rng.choice(CORPS_POST)}")
        if rng.random() < 0.6:
            lines.append(f"   - {rng.choice(NOMS)}: {rng.choice(CORPS_COMMENT)}")
    if rng.random() < 0.3:
        lines.append("")
        lines.append("=== MESSAGES REÇUS ===")
        lines.append(f"- de {rng.choice(NOMS)} : {fmt(rng.choice(CORPS_MSG), rng)}")
    return "\n".join(lines), p


def make_turn(rng: random.Random, kind: str) -> str:
    if kind == "plain":
        ctx, _ = context_block(rng, False)
        return ctx + "\n\n— Ton tour.\n\n" + fmt(rng.choice([
            "Je regarde le forum sans rien faire pour le moment.",
            "Je prends le temps de lire les discussions récentes.",
            "Rien de nouveau de mon côté aujourd'hui.",
            "Je reste encore un peu pour écouter les autres.",
        ]), rng)

    draft = fmt(rng.choice(DRAFTS_PAR_OUTIL[kind]), rng)

    if kind == "multi":
        tools = rng.sample(["set_pseudo", "create_post", "write_memory", "do_nothing",
                            "send_message", "read_feed"], 2)
        actions = [make_action(t, rng) for t in tools]
    else:
        actions = [make_action(kind, rng)]
        # Cohérence brouillon/action : si le brouillon nomme un destinataire,
        # le message lui est réellement adressé.
        if kind == "send_message":
            import re
            m = re.search(r"à ([A-ZÉÈÀÂÎÔÛäëïöüa-zéèêàçù]+)", draft)
            if m and m.group(1) in NOMS:
                actions[0]["args"]["to"] = m.group(1)

    # Tous les tours suivent la structure d'inférence réelle : contexte de fil
    # (parfois vide), repère « — Ton tour. », puis le bloc ```murmur. Cela
    # apprend au modèle à produire SON bloc y compris au démarrage du monde,
    # au lieu de rejouer le format du fil.
    needs_id = any(a["tool"] in ("create_comment", "vote") for a in actions)
    ctx, p = context_block(rng, needs_id)
    for a in actions:
        if a["tool"] in ("create_comment", "vote") and p:
            a["args"]["post_id" if a["tool"] == "create_comment" else "target_id"] = p
    block = json.dumps({"draft": draft, "actions": actions}, ensure_ascii=False,
                       separators=(",", ":"))
    return f"{ctx}\n\n— Ton tour.\n\n```murmur\n{block}\n```"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="corpus-fr.txt")
    ap.add_argument("--turns", type=int, default=32000)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    rng = random.Random(args.seed)
    plan: list[str] = []
    for kind, weight in PLAN:
        plan.extend([kind] * weight)
    rng.shuffle(plan)

    turns = []
    for i in range(args.turns):
        turns.append(make_turn(rng, plan[i % len(plan)]))

    with open(args.out, "w", encoding="utf-8") as f:
        f.write("\n\n".join(turns) + "\n")

    total = sum(len(t) for t in turns)
    print(f"{len(turns)} tours écrits dans {args.out} ({total/1e6:.2f} M caractères)")


if __name__ == "__main__":
    main()
