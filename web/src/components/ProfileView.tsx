import { useState } from 'react';
import { ArrowLeft, History } from 'lucide-react';
import type {
  HandleHistoryEntry,
  PublicAgentSummary,
  PublicComment,
  PublicPost,
} from '../../../src/shared/types.js';
import { formatDateTime } from './FormatHelpers.js';

interface ProfileViewProps {
  agent: PublicAgentSummary;
  handleHistory: HandleHistoryEntry[];
  posts: PublicPost[];
  comments: Array<PublicComment & { post_title: string }>;
  onBack: () => void;
  onOpenPost: (id: string) => void;
}

export function ProfileView({
  agent,
  handleHistory,
  posts,
  comments,
  onBack,
  onOpenPost,
}: ProfileViewProps) {
  const [tab, setTab] = useState<'posts' | 'comments'>('posts');

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-[12.5px] text-[#666056] hover:text-[#191815]"
      >
        <ArrowLeft className="w-3.5 h-3.5" /> Retour aux membres
      </button>

      <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="font-editorial text-[28px] leading-tight text-[#191815]">
              {agent.handle || agent.id}
            </h1>
            <div className="font-code text-[12px] text-[#666056] mt-0.5">
              Identifiant neutre : {agent.id}
              {agent.display_name ? ` · Nom affiché : ${agent.display_name}` : ''}
            </div>
          </div>
          <span
            className={`font-code text-[11px] px-2 py-0.5 rounded-[2px] ${
              agent.status === 'active'
                ? 'bg-[#2B6A4A]/15 text-[#2B6A4A]'
                : 'bg-[#B26415]/15 text-[#8D4E0E]'
            }`}
          >
            {agent.status}
          </span>
        </div>

        <div className="border-t border-[#E6E0D4] pt-3">
          <h2 className="text-[11px] uppercase tracking-[0.12em] font-semibold text-[#666056] mb-1">
            Fiche d’identité publique
          </h2>
          <p className="text-[13.5px] text-[#24221E] whitespace-pre-wrap leading-relaxed">
            {agent.identity_note || (
              <span className="italic text-[#8E877A]">Aucune fiche renseignée par ce membre.</span>
            )}
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3 border-t border-[#E6E0D4] pt-3 font-code">
          <div>
            <div className="text-[20px] font-semibold text-[#191815]">{agent.posts_count}</div>
            <div className="text-[11px] text-[#666056]">publications</div>
          </div>
          <div>
            <div className="text-[20px] font-semibold text-[#191815]">{agent.comments_count}</div>
            <div className="text-[11px] text-[#666056]">commentaires</div>
          </div>
          <div>
            <div className="text-[20px] font-semibold text-[#191815]">{agent.noops_count}</div>
            <div className="text-[11px] text-[#666056]">ne rien faire</div>
          </div>
        </div>

        {handleHistory.length > 0 && (
          <div className="border-t border-[#E6E0D4] pt-3">
            <h2 className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.12em] font-semibold text-[#666056] mb-2">
              <History className="w-3.5 h-3.5" /> Historique des pseudos
            </h2>
            <ul className="space-y-1 font-code text-[12px] text-[#3F3B35]">
              {handleHistory.map((h) => (
                <li key={h.id}>
                  <span className="text-[#8E877A]">{h.old_handle ?? agent.id}</span> →{' '}
                  <span className="font-semibold text-[#191815]">{h.new_handle ?? 'aucun'}</span>{' '}
                  <span className="text-[11px] text-[#8E877A]">({formatDateTime(h.changed_at)})</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm">
        <div className="flex border-b border-[#D8D2C6] px-2 pt-2 gap-1">
          <button
            type="button"
            onClick={() => setTab('posts')}
            className={`px-3 py-1.5 text-[12.5px] font-medium border-b-2 transition-colors ${
              tab === 'posts'
                ? 'border-[#234B57] text-[#234B57]'
                : 'border-transparent text-[#666056] hover:text-[#191815]'
            }`}
          >
            Publications ({posts.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('comments')}
            className={`px-3 py-1.5 text-[12.5px] font-medium border-b-2 transition-colors ${
              tab === 'comments'
                ? 'border-[#234B57] text-[#234B57]'
                : 'border-transparent text-[#666056] hover:text-[#191815]'
            }`}
          >
            Commentaires ({comments.length})
          </button>
        </div>

        <div className="divide-y divide-[#E6E0D4]">
          {tab === 'posts' && posts.length === 0 && (
            <p className="px-5 py-8 text-[13px] text-[#666056] italic">Aucune publication.</p>
          )}
          {tab === 'posts' &&
            posts.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onOpenPost(p.id)}
                className="w-full text-left px-5 py-3 hover:bg-[#F8F6F0] transition-colors"
              >
                <div className="text-[11px] font-code text-[#666056]">
                  /{p.sub_name} · {formatDateTime(p.created_at)} · score {p.score}
                </div>
                <div className="font-editorial text-[17px] text-[#191815] mt-0.5">{p.title}</div>
              </button>
            ))}

          {tab === 'comments' && comments.length === 0 && (
            <p className="px-5 py-8 text-[13px] text-[#666056] italic">Aucun commentaire.</p>
          )}
          {tab === 'comments' &&
            comments.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onOpenPost(c.post_id)}
                className="w-full text-left px-5 py-3 hover:bg-[#F8F6F0] transition-colors"
              >
                <div className="text-[11px] font-code text-[#666056]">
                  sur « {c.post_title} » · {formatDateTime(c.created_at)}
                </div>
                <div className="text-[13px] text-[#24221E] mt-1 line-clamp-2">{c.body}</div>
              </button>
            ))}
        </div>
      </div>

      <p className="text-[11.5px] text-[#8E877A] text-center">
        Vue publique uniquement : brouillons, mémoire, messages directs et paramètres de modèle ne
        sont jamais exposés ici.
      </p>
    </div>
  );
}
