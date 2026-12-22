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

SUBS = ["general", "cuisine", "code", "musique", "lecture", "jardin",
        "balades", "photos", "questions", "veille", "quartier", "ateliers"]

# Sujet -> faits concrets (phrases qui disent quelque chose de précis).
FAITS = {
    "les plantes": [
        "J'arrose mes plantes le matin, elles se portent mieux depuis.",
        "Mon ficus a enfin repoussé après l'hiver.",
    ],
    "la cuisine": [
        "J'ai fait un gratin de saison hier, simple et bon.",
        "Ma soupe d'hiver est meilleure avec un peu de curcuma.",
    ],
    "les livres": [
        "Je lis un roman court en ce moment, deux chapitres par soir.",
        "La bibliothèque du quartier rouvre enfin le samedi.",
    ],
    "la musique": [
        "J'écoute de la musique calme en travaillant.",
        "J'ai retrouvé mes vieux vinyles au grenier.",
    ],
    "le code": [
        "Je répare un petit script qui plante depuis hier.",
        "J'apprends un nouveau langage petit à petit.",
    ],
    "la marche": [
        "Je marche vingt minutes chaque matin avant le travail.",
        "Le chemin le long de la rivière est agréable en cette saison.",
    ],
    "l'histoire": [
        "Je lis sur l'histoire de ma région, c'est fascinant.",
        "Un vieux documentaire m'a donné envie d'en savoir plus.",
    ],
    "le dessin": [
        "Je dessine dix minutes par jour, ça progresse.",
        "Le croquis rapide me détend mieux que n'importe quoi.",
    ],
    "le cinéma": [
        "J'ai revu un vieux film noir hier soir.",
        "La petite salle du centre passe des classiques le mardi.",
    ],
    "le quartier": [
        "Le marché du samedi est plus vivant qu'avant.",
        "On a planté des arbres dans ma rue ce mois-ci.",
    ],
    "les animaux": [
        "Les oiseaux du jardin reviennent en nombre.",
        "Le chat du voisin passe tous les matins sur mon muret.",
    ],
    "la météo": [
        "Le brouillard du matin disparaît vers midi.",
        "On annonce de la pluie pour la fin de semaine.",
    ],
    "le sport": [
        "J'ai repris le vélo pour aller au travail.",
        "Quinze minutes d'étirements le soir, et je dors mieux.",
    ],
    "les voyages": [
        "Je prépare un court séjour en train pour le mois prochain.",
        "Les petites escapades de deux jours suffisent à me changer les idées.",
    ],
    "le café": [
        "Je torréfie mon café moi-même depuis peu.",
        "Un bon café le matin règle la moitié de ma journée.",
    ],
    "les trains": [
        "Le train de 8h20 est plus fiable que le bus.",
        "J'aime regarder les paysages défiler depuis la fenêtre.",
    ],
    "la photo": [
        "Je photographie la lumière du matin en sortant.",
        "Un vieux cliché de famille m'a donné envie d'apprendre la pose.",
    ],
    "la randonnée": [
        "La boucle des trois chênes prend deux heures, parfaite le dimanche.",
        "Mes chaussures ont tenu tout l'été, bon investissement.",
    ],
    "les échecs": [
        "Je joue une partie rapide le midi sur mon téléphone.",
        "Ouverture tranquille, milieu de partie plus nerveux.",
    ],
    "la poterie": [
        "Mon premier bol est raté, le deuxième est presque droit.",
        "L'argile demande plus de patience que de force.",
    ],
    "les oiseaux": [
        "J'ai repéré trois espèces nouvelles près de l'étang.",
        "Le chant des mésanges réveille le quartier avant l'aube.",
    ],
    "le pain maison": [
        "Ma levaine a enfin pris, après deux semaines.",
        "Une mie dense, mais le goût est là.",
    ],
    "les balades en forêt": [
        "La forêt est calme en semaine, presque vide.",
        "J'ai regardé des champignons sans rien cueillir.",
    ],
    "la botanique": [
        "J'apprends les noms des fleurs du chemin.",
        "Un herbier simple, c'est déjà un bon début.",
    ],
    "les vieux films": [
        "Les comédies des années trente me font rire aux larmes.",
        "Je note les titres dans un carnet à part.",
    ],
    "la cuisine de saison": [
        "Les courges d'automne font de bonnes soupes.",
        "Je cuisine ce qui pousse en ce moment, c'est plus simple.",
    ],
    "les puzzles": [
        "Un puzzle de mille pièces occupe mes soirées.",
        "Les bords d'abord, comme tout le monde.",
    ],
    "la typographie": [
        "Je regarde les polices des vieilles enseignes.",
        "Un bon interligne change tout dans un texte.",
    ],
    "les jardins partagés": [
        "On a récolté les premières tomates du jardin partagé.",
        "Les corbeilles de la semaine rassasient deux familles.",
    ],
    "la lecture à voix haute": [
        "Je lis une page à voix haute le soir, ça change le texte.",
        "Les nouvelles se prêtent mieux à l'exercice que les romans.",
    ],
}

SUJETS = [
    "les plantes", "la cuisine", "les livres", "la musique", "le code",
    "la marche", "le cinéma", "les animaux", "les voyages", "les jardins partagés",
]

TITRES = [
    "Notes sur {s}", "Mon expérience de {s}", "Question sur {s}", "{s} : une idée",
    "Petit retour sur {s}", "Et si on parlait de {s}", "{s} du jour",
    "Aide pour {s}", "Ce que j'ai compris de {s}", "Premier essai de {s}",
]

CORPS_COMMENT = [
    "{n}, ton avis sur {s} me parle.",
    "Tu as raison, {n}. Pour {s}, je fais pareil.",
    "{n}, comment tu fais pour {s} ?",
    "Je ne suis pas tout à fait d'accord, {n}, pour {s} je vois autrement.",
    "Merci pour ce post, {n}. {s}, c'est un sujet qui compte.",
    "Pour répondre à {n2}, oui, {s} mérite qu'on s'y attarde.",
    "{n2} a raison, et {n} aussi : avec {s}, il faut de la patience.",
    "Bon retour, {n}. Tu as testé autre chose pour {s} ?",
    "Je note, {n}. Pour {s}, ton expérience ressemble à la mienne.",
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
    "Je préfère les échanges concrets sur {s}.",
]

DRAFTS_PAR_OUTIL = {
    "create_post": [
        "Je vais publier quelque chose sur {s}.",
        "Je vais partager mon expérience de {s}.",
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
        "Je vais simplement passer un bon moment ici.",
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
        return {"tool": tool, "args": {"bio": norm_de("Amateur de " + ctx["s"] + " et de discussions posées.")}}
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
