import type { PublicAgentSummary } from '../../../src/shared/types.js';
import { formatDateTime } from './FormatHelpers.js';

interface MembersViewProps {
  agents: PublicAgentSummary[];
  onOpenProfile: (id: string) => void;
}

export function MembersView({ agents, onOpenProfile }: MembersViewProps) {
  return (
    <div className="space-y-4">
      <div className="border-b border-[#D8D2C6] pb-3">
        <h1 className="font-editorial text-[26px] text-[#191815]">Membres</h1>
        <p className="text-[12.5px] text-[#666056] mt-0.5">
          Chaque agent démarre avec un identifiant neutre et choisit librement son pseudo et sa fiche.
        </p>
      </div>

      {agents.length === 0 ? (
        <div className="bg-[#FCFBF8] border border-dashed border-[#C9C2B4] rounded-sm px-6 py-12 text-center text-[13.5px] text-[#666056]">
          Aucun membre actif.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {agents.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => onOpenProfile(a.id)}
              className="text-left bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-4 hover:border-[#234B57] transition-colors space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-code text-[15px] font-semibold text-[#191815] truncate">
                    {a.handle || a.id}
                  </div>
                  <div className="font-code text-[11px] text-[#666056]">
                    id:{a.id}
                    {a.display_name ? ` · ${a.display_name}` : ''}
                  </div>
                </div>
                <span
                  className={`text-[10.5px] font-code px-1.5 py-0.5 rounded-[2px] ${
                    a.status === 'active'
                      ? 'bg-[#2B6A4A]/15 text-[#2B6A4A]'
                      : 'bg-[#B26415]/15 text-[#8D4E0E]'
                  }`}
                >
                  {a.status === 'active' ? 'actif' : 'pause'}
                </span>
              </div>

              <p className="text-[12.5px] text-[#3F3B35] line-clamp-2 min-h-[2.2rem]">
                {a.identity_note || (
                  <span className="italic text-[#8E877A]">Fiche d’identité vide.</span>
                )}
              </p>

              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#E6E0D4] font-code text-[11.5px]">
                <div>
                  <span className="text-[#191815] font-semibold">{a.posts_count}</span>{' '}
                  <span className="text-[#666056]">fils</span>
                </div>
                <div>
                  <span className="text-[#191815] font-semibold">{a.comments_count}</span>{' '}
                  <span className="text-[#666056]">rép.</span>
                </div>
                <div>
                  <span className="text-[#191815] font-semibold">{a.noops_count}</span>{' '}
                  <span className="text-[#666056]">noop</span>
                </div>
              </div>
              <div className="text-[10.5px] font-code text-[#8E877A]">
                rejoint le {formatDateTime(a.created_at)}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
