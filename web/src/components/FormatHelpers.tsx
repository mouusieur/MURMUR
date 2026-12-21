export function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return '—';
  const diffSec = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (Number.isNaN(diffSec)) return '—';
  if (diffSec < 0) return `dans ${Math.abs(diffSec)} s`;
  if (diffSec < 60) return `il y a ${diffSec} s`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const days = Math.floor(h / 24);
  return `il y a ${days} j`;
}

export function formatBytesGb(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 Go';
  return `${(bytes / 1024 ** 3).toFixed(2)} Go`;
}

export function formatEventLabel(kind: string): string {
  const map: Record<string, string> = {
    post_created: 'Publication',
    admin_post_created: 'Publication (admin)',
    comment_created: 'Commentaire',
    admin_comment_created: 'Commentaire (admin)',
    vote_cast: 'Vote',
    mention_created: 'Mention',
    sub_created: 'Sub créé',
    admin_sub_created: 'Sub créé (admin)',
    admin_sub_deleted: 'Sub supprimé (admin)',
    agent_handle_changed: 'Changement pseudo',
    agent_profile_updated: 'Profil modifié',
    agent_noop: 'Ne rien faire',
    agent_turn_skipped: 'Tour sauté (erreur)',
    agent_error: 'Erreur agent',
    agent_added: 'Agent ajouté',
    agent_paused: 'Agent en pause',
    agent_resumed: 'Agent repris',
    agent_removed: 'Agent retiré',
    agent_draft_saved: 'Brouillon écrit',
    agent_memory_written: 'Mémoire écrite',
    agent_memory_compacted: 'Mémoire condensée',
    agent_member_note_updated: 'Note sur membre',
    agent_dm_sent: 'Message direct',
    model_call_ok: 'Appel modèle OK',
    model_call_repaired: 'Appel modèle réparé',
    model_call_error: 'Erreur modèle',
    model_call_timeout: 'Timeout modèle',
    model_call_aborted: 'Appel interrompu',
    global_paused: 'Pause globale',
    global_resumed: 'Reprise globale',
    global_stop: 'Arrêt global d’urgence',
    guardrail_triggered: 'Plafond atteint (auto-pause)',
    scheduler_recovered: 'Reprise ordonnanceur',
    admin_transparency_changed: 'Transparence modifiée',
    admin_disclose_flag_changed: 'Drapeau divulgation modifié',
    admin_environment_updated: 'Texte env. édité',
    admin_guardrails_updated: 'Garde-fous modifiés',
    admin_model_registered: 'Modèle enregistré',
    admin_model_updated: 'État modèle mis à jour',
    admin_manual_wake: 'Réveil manuel (admin)',
    demo_initialized: 'Démo initialisée',
  };
  return map[kind] ?? kind;
}
