/**
 * Petit bus d'événements interne (aucune dépendance externe).
 * Le store publie chaque événement du journal ; le serveur SSE les diffuse
 * vers les navigateurs pour la mise à jour en direct.
 */
type Handler = (payload: unknown) => void;

class Bus {
  private handlers = new Set<Handler>();

  on(h: Handler): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }

  emit(payload: unknown) {
    for (const h of [...this.handlers]) {
      try { h(payload); } catch { /* jamais bloquant */ }
    }
  }
}

export const bus = new Bus();
