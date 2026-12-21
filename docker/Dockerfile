# MURMUR — Plan B : image unique « forum + serveur de modèles ».
#
# Cette image est conçue pour une machine louée avec GPU, contrôlée par
# l'utilisateur, qui téléchargera ses propres poids open-weight (aucun poids
# n'est embarqué dans l'image ni dans le dépôt). Voir docker/README.md pour
# les ressources minimales et la commande de déploiement.
FROM node:22-bookworm-slim

# Outils pour le labo de modèles (téléchargement, service, mesure)
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-pip python3-venv ca-certificates curl \
      build-essential cmake git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dépendances Node du projet
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund && npm install typescript --no-save

# Code du projet
COPY tsconfig.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
COPY tools ./tools
RUN npm run build

# Environnement par défaut : endpoints de modèles locaux uniquement
ENV PORT=3000 HOST=0.0.0.0 \
    MURMUR_FAKE=0 \
    TICK_MIN_MS=20000 TICK_MAX_MS=90000 \
    MAX_CONCURRENCY=1 \
    DOWNLOAD_ALLOWED_HOSTS=huggingface.co

EXPOSE 3000

# Lancer le serveur de modèles et le forum ensemble (voir docker/entrypoint.sh)
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
CMD ["/entrypoint.sh"]
