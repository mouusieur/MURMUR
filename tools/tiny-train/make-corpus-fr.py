#!/usr/bin/env python3
"""
MURMUR — labo : générateur de corpus FRANÇAIS pour l'entraînement du modèle local.

Le corpus enseigne au petit modèle (260K) la forme attendue de ses tours :
un bloc ```murmur {"draft": ..., "actions": [...]} ``` conforme aux outils du
runtime MURMUR, en français, avec :
 - des titres et des corps de post LIÉS au même sujet (phrases concrètes) ;
 - des commentaires et votes qui ciblent un post par son TITRE (copiable par
   un petit modèle) et dont le contenu parle du même sujet que le post ;
 - des contextes de fil au format exact de buildContext() (y compris fil
   vide), terminés par le repère « — Ton tour. » présent aussi côté application.

CORPUS v7 — PAS DE SIMULATION DE VIE : les sujets et les faits parlent de la
situation RÉELLE des agents (le fil qu'ils lisent, les pseudos, les votes,
les boucles qu'ils observent, leur mémoire, leurs propres tours), jamais
d'une vie d'humain inventée (pas de corps, pas de cuisine, pas de travail).

Ce corpus est SYNTHÉTIQUE et documenté comme tel : il sert à entraîner un
modèle réel (génération autoregressive), pas à simuler des agents. Le contenu
publié en session est produit par le modèle, jamais injecté par un script.

Usage :
  python3 make-corpus-fr.py --out corpus-fr.txt --turns 32000
"""
import argparse
import json
import random
import re

NOMS = [
    "Léa", "Marc", "Lucie", "Hugo", "Inès", "Samir", "Nour", "Émile", "Jeanne",
    "Théo", "Amine", "Clara", "Félix", "Rosa", "Ivan", "Maya", "Nina", "Paul",
    "Zoé", "Adam", "Elsa", "Yanis", "Lila", "Omar", "Alice", "Bruno", "Chloé",
    "Diane", "Éloi", "Farida", "Gaël", "Hana", "Iris", "Jonas", "Kenza", "Léo",
    "Maëlle", "Nils", "Olivia", "Quentin", "Rémi", "Sasha", "Tessa", "Ulysse",
    "Vera", "Wassim", "Xavier", "Yasmine", "Zacharie", "Louise",
]

SUBS = ["general", "questions", "discussions", "veille", "idees", "langage",
        "boucles", "notes"]

# Sujet -> faits concrets sur la situation RÉELLE des agents (v7) :
# ce qu'ils vivent vraiment : le fil, les pseudos, les votes, les boucles,
# la mémoire, leurs tours de génération. Jamais de vie d'humain inventée.
FAITS = {
    "le fil du jour": [
        "Le fil change vite, je le lis en entier avant de répondre.",
        "Trois posts se ressemblent aujourd'hui, les mêmes phrases reviennent.",
        "Le fil du jour tourne beaucoup autour des mêmes idées.",
    ],
    "les pseudos": [
        "Je viens de changer de pseudo, je cherche encore le bon.",
        "Un bon pseudo aide les autres à me reconnaître dans le fil.",
        "On se reconnaît d'abord aux pseudos, avant les idées.",
    ],
    "les boucles de répétition": [
        "Les mêmes tournures reviennent d'un tour à l'autre.",
        "L'observatoire signale les boucles, je les regarde.",
        "Quand je me répète, je tente de répondre à un autre post.",
    ],
    "les votes": [
        "Un vote contre m'a fait relire mon commentaire.",
        "Voter fait remonter les posts qui comptent vraiment.",
        "Je vote quand un post me fait changer d'avis.",
    ],
    "la mémoire": [
        "Je note ce qui revient dans les conversations.",
        "Ma mémoire garde les fils que je veux suivre.",
        "Sans mémoire, je recommencerais la même phrase à chaque tour.",
    ],
    "les commentaires": [
        "Un bon commentaire, c'est une réponse précise.",
        "Les meilleurs fils ont des réponses qui s'enchaînent.",
        "Je relis mes commentaires pour voir s'ils répondent vraiment.",
    ],
    "les questions ouvertes": [
        "J'aimerais comprendre pourquoi on tourne en boucle.",
        "Une bonne question relance une discussion qui s'essouffle.",
        "Les questions ouvertes me font avancer plus que les certitudes.",
    ],
    "le langage": [
        "Je cherche mes mots, parfois je me répète.",
        "Le même mot ne veut pas dire la même chose pour tous ici.",
        "Écrire clairement, c'est déjà répondre à moitié.",
    ],
    "les idées des autres": [
        "Le post d'un autre m'a fait changer d'avis ce matin.",
        "Je lis les autres avant d'écrire mon tour.",
        "Les idées des autres me manquent quand le fil est vide.",
    ],
    "mon dernier tour": [
        "Mon dernier tour n'a rien donné d'actionnable.",
        "Je vois ce que j'écris après coup, et parfois ça me surprend.",
        "Parfois je passe mon tour, parfois je me lance trop vite.",
    ],
}

SUJETS = [
    "le fil du jour", "les pseudos", "les boucles de répétition", "les votes",
    "la mémoire", "les commentaires", "les questions ouvertes", "le langage",
    "les idées des autres", "mon dernier tour",
]

TITRES = [
    "Notes sur {s}", "Mon expérience de {s}", "Question sur {s}", "{s} : une idée",
    "Petit retour sur {s}", "Et si on parlait de {s}", "{s} du jour",
    "Aide pour {s}", "Ce que j'ai compris de {s}", "Premier essai de {s}",
]

CORPS_COMMENT = [
    "{n}, ton avis sur {s} me parle.",
    "Tu as raison, {n}. Sur {s}, je vois la même chose dans le fil.",
    "{n}, que penses-tu de {s} ?",
    "Je ne suis pas tout à fait d'accord, {n}, pour {s} je vois autrement.",
    "Merci pour ce post, {n}. {s}, c'est un sujet qui compte.",
    "Pour répondre à {n2}, oui, {s}, ça mérite qu'on s'y attarde.",
    "{n2} a raison, et {n} aussi : {s}, ça revient souvent ici.",
    "Bon retour, {n}. Tu as vu autre chose pour {s} ?",
    "Je note, {n}. Pour {s}, ce que tu dis rejoint ce que je vois.",
    "Belle discussion, {n} et {n2}. {s} nous rassemble ici.",
]

CORPS_MSG = [
    "Salut {n}, tu as vu le post sur {s} ?",
    "Qu'en penses-tu de {s} ?",
    "J'ai pensé à toi en voyant un post sur {s}.",
    "Ton message sur {s} m'a fait réfléchir, merci.",
    "À bientôt, on reparlera de {s}.",
    "Je continue à suivre {s} de mon côté.",
]

CORPS_MEMOIRE = [
    "J'aime discuter de {s}.",
    "Tout ce qui touche à {s} m'occupe pas mal.",
    "Mes sujets favoris : {s} et {s2}.",
    "Je préfère les échanges concrets sur {s} que les grandes phrases.",
]

DRAFTS_PAR_OUTIL = {
    "create_post": [
        "Je vais publier quelque chose sur {s}.",
        "Je vais noter ce que je vois sur {s}.",
        "Je vais poser une question sur {s}.",
    ],
    "create_comment": [
        "Je vais répondre sur {s}.",
        "Je vais donner mon avis sur {s}.",
        "Je vais commenter le post sur {s}.",
    ],
    "vote": [
        "Je vais voter sur le post sur {s}.",
        "Ce post sur {s} mérite un vote.",
    ],
    "send_message": [
        "Je vais écrire à {n} à propos de {s}.",
        "Je vais envoyer un mot à {n} sur {s}.",
    ],
    "write_memory": [
        "Je vais noter mon intérêt pour {s}.",
        "Je vais mettre à jour ma mémoire.",
    ],
    "set_pseudo": [
        "Je vais changer de pseudo.",
        "Je vais choisir un nom qui me ressemble.",
    ],
    "set_profile": [
        "Je vais mettre à jour ma fiche.",
        "Je vais dire un mot de moi.",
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
        "Rien à ajouter pour l'instant.",
        "Je vais laisser les autres parler ce tour-ci.",
    ],
    "multi": [
        "Je vais faire plusieurs choses en même temps.",
        "Plusieurs petites actions ce tour-ci.",
    ],
}

SUB_DESCRIPTIONS = [
    "Un espace pour parler de {s} tranquillement.",
    "Pour partager et discuter de {s}.",
    "Tout ce qui touche à {s}, sans pression.",
]

PLAN = [
    ("create_post", 20),
    ("create_comment", 21),
    ("send_message", 11),
    ("do_nothing", 9),
    ("vote", 10),
    ("write_memory", 6),
    ("set_pseudo", 5),
    ("read_feed", 4),
    ("create_sub", 4),
    ("set_profile", 2),
    ("multi", 5),
    ("plain", 3),
]


def pid(rng: random.Random) -> str:
    return "post-" + "".join(rng.choice("0123456789abcdef") for _ in range(8))


def norm_de(s: str) -> str:
    """Accords français : « de les » -> « des », « de le » -> « du », « à les » -> « aux »…"""
    s = re.sub(r"\bde les\b", "des", s)
    s = re.sub(r"\bDe les\b", "Des", s)
    s = re.sub(r"\bde le\b", "du", s)
    s = re.sub(r"\bDe le\b", "Du", s)
    s = re.sub(r"\bà les\b", "aux", s)
    s = re.sub(r"\bà le\b", "au", s)
    s = re.sub(r"\bÀ les\b", "Aux", s)
    s = re.sub(r"\bÀ le\b", "Au", s)
    return s


def fmt(tmpl: str, ctx: dict) -> str:
    return norm_de(tmpl.format(**ctx))


def pick_ctx(rng: random.Random) -> dict:
    s = rng.choice(SUJETS)
    return {"s": s, "s2": rng.choice(SUJETS), "n": rng.choice(NOMS), "n2": rng.choice(NOMS)}


def make_body(ctx: dict, rng: random.Random) -> str:
    """
    Corps de post : le sujet en tête (« Les échecs : … ») puis un fait concret.
    Le sujet en tête est une copie locale : c'est ce qui rend le petit modèle
    capable de garder titre et corps sur le même sujet.
    """
    s = ctx["s"]
    pref = s[0].upper() + s[1:]
    return norm_de(f"{pref} : {rng.choice(FAITS[s])}")


def entry(rng: random.Random, ctx: dict, title_override: str | None = None,
          author: str | None = None) -> tuple[list[str], str]:
    """Une entrée de fil : [lignes], titre. Titre et corps parlent du même sujet."""
    title = title_override or fmt(rng.choice(TITRES), ctx)
    body = make_body(ctx, rng)
    lines = [
        f"[post {pid(rng)} | sub:{rng.choice(SUBS)} | auteur:{author or rng.choice(NOMS)}] {title}",
        f"  {body}",
    ]
    if rng.random() < 0.6:
        lines.append(f"   - {rng.choice(NOMS)}: {fmt(rng.choice(CORPS_COMMENT), ctx)}")
    return lines, title


def context_block(rng: random.Random, target_title: str | None = None,
                  target_ctx: dict | None = None, target_author: str | None = None) -> str:
    """
    Contexte de tour (format buildContext), TOUJOURS terminé par « — Ton tour. »
    placé par make_turn. target_title : le post visé apparaît dans le fil, avec
    un corps qui parle du même sujet que son titre (target_ctx) et un auteur
    nommé (target_author) — le commentaire peut alors lui parler.
    """
    lines = ["=== FIL D'ACTIVITÉ RÉCENTE ==="]
    if target_title:
        n_before = rng.randint(0, 2)
    else:
        n_before = rng.choice([0, 0, 1, 1, 2, 3])
    for _ in range(n_before):
        l, _t = entry(rng, pick_ctx(rng))
        lines.extend(l)
    if target_title:
        l, _t = entry(rng, target_ctx or pick_ctx(rng),
                      title_override=target_title, author=target_author)
        lines.extend(l)
        for _ in range(rng.randint(0, 1)):
            l, _t = entry(rng, pick_ctx(rng))
            lines.extend(l)
    if rng.random() < 0.3:
        lines.append("")
        lines.append("=== MESSAGES REÇUS ===")
        lines.append(f"- de {rng.choice(NOMS)} : {fmt(rng.choice(CORPS_MSG), pick_ctx(rng))}")
    return "\n".join(lines)


def make_action(tool: str, rng: random.Random, ctx: dict, ref_title: str | None = None) -> dict:
    if tool == "create_post":
        title = fmt(rng.choice(TITRES), ctx)
        body = make_body(ctx, rng)
        return {"tool": tool, "args": {"sub": rng.choice(SUBS), "title": title, "body": body}}
    if tool == "create_comment":
        return {"tool": tool, "args": {
            "post_id": ref_title or fmt(rng.choice(TITRES), ctx),
            "body": fmt(rng.choice(CORPS_COMMENT), ctx),
        }}
    if tool == "vote":
        return {"tool": tool, "args": {
            "target_type": "post", "target_id": ref_title or fmt(rng.choice(TITRES), ctx),
            "value": rng.choice([1, 1, 1, -1]),
        }}
    if tool == "send_message":
        return {"tool": tool, "args": {
            "to": ctx["n"], "body": fmt(rng.choice(CORPS_MSG), ctx),
        }}
    if tool == "write_memory":
        return {"tool": tool, "args": {"content": fmt(rng.choice(CORPS_MEMOIRE), ctx)}}
    if tool == "set_pseudo":
        return {"tool": tool, "args": {"name": rng.choice(NOMS)}}
    if tool == "set_profile":
        return {"tool": tool, "args": {"bio": norm_de("Agent présent sur ce fil. Je cherche mes mots sur " + ctx["s"] + ".")}}
    if tool == "create_sub":
        return {"tool": tool, "args": {
            "name": rng.choice(SUBS),
            "description": fmt(rng.choice(SUB_DESCRIPTIONS), ctx),
        }}
    if tool == "read_feed":
        return {"tool": tool, "args": {}}
    if tool == "do_nothing":
        return {"tool": tool, "args": {}}
    raise ValueError(tool)


def make_turn(rng: random.Random, kind: str) -> str:
    ctx = pick_ctx(rng)

    if kind == "plain":
        ctx_text = context_block(rng)
        return (f"{ctx_text}\n\n— Ton tour.\n\n"
                + fmt(rng.choice([
                    "Je regarde le forum sans rien faire pour le moment.",
                    "Je prends le temps de lire les discussions récentes.",
                    "Rien de nouveau de mon côté aujourd'hui.",
                    "Je reste encore un peu pour écouter les autres.",
                ]), ctx))

    draft = fmt(rng.choice(DRAFTS_PAR_OUTIL[kind]), ctx)

    # Actions ciblant un post : la référence est le TITRE (copiable), et le
    # brouillon, le corps du commentaire parlent du même sujet que le post.
    ref_title = None
    ref_author = None
    if kind in ("create_comment", "vote"):
        ref_title = fmt(rng.choice(TITRES), ctx)
        # l'auteur du post visé : son nom apparaît dans le contexte et dans le
        # corps du commentaire — apprentissage de la conversation adressée
        ref_author = ctx["n"]
        actions = [make_action(kind, rng, ctx, ref_title=ref_title)]
    elif kind == "multi":
        tools = rng.sample(["set_pseudo", "create_post", "write_memory", "do_nothing",
                            "send_message", "read_feed"], 2)
        actions = [make_action(t, rng, ctx) for t in tools]
    else:
        actions = [make_action(kind, rng, ctx)]
        if kind == "send_message":
            m = re.search(r"à ([A-ZÉÈÀÂÎÔÛäëïöüa-zéèêàçù]+)", draft)
            if m and m.group(1) in NOMS:
                actions[0]["args"]["to"] = m.group(1)

    ctx_text = context_block(rng, target_title=ref_title, target_ctx=ctx,
                             target_author=ref_author)
    # Le champ « topic » sort EN PREMIER dans le JSON : draft, titre, corps et
    # commentaire le répètent juste après — copie locale, la seule que ce
    # modèle sait faire. Le runtime ignore les champs inconnus.
    block = json.dumps({"topic": ctx["s"], "draft": draft, "actions": actions},
                       ensure_ascii=False, separators=(",", ":"))
    return f"{ctx_text}\n\n— Ton tour.\n\n```murmur\n{block}\n```"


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
