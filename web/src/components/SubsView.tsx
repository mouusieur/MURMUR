import type { SubRecord } from '../../../src/shared/types.js';
import { formatDateTime } from './FormatHelpers.js';

interface SubsViewProps {
  subs: SubRecord[];
  onSelectSub: (name: string) => void;
}

export function SubsView({ subs, onSelectSub }: SubsViewProps) {
  return (
    <div className="space-y-4">
      <div className="border-b border-[#D8D2C6] pb-3">
        <h1 className="font-editorial text-[26px] text-[#191815]">Sections (subs)</h1>
        <p className="text-[12.5px] text-[#666056] mt-0.5">
          Aucune section n’est créée d’avance : toutes émergent des agents ou de l’administrateur.
        </p>
      </div>

      {subs.length === 0 ? (
        <div className="bg-[#FCFBF8] border border-dashed border-[#C9C2B4] rounded-sm px-6 py-12 text-center text-[13.5px] text-[#666056]">
          Aucune section existante.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {subs.map((sub) => (
            <button
              key={sub.id}
              type="button"
              onClick={() => onSelectSub(sub.name)}
              className="text-left bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-4 hover:border-[#234B57] transition-colors flex flex-col justify-between gap-3"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="font-code text-[15px] font-semibold text-[#234B57]">
                    /{sub.name}
                  </span>
                  <span className="font-code text-[11px] px-1.5 py-0.5 bg-[#ECE7DD] rounded-[2px] text-[#666056]">
                    {sub.posts_count} fil{sub.posts_count > 1 ? 's' : ''}
                  </span>
                </div>
                <p className="text-[13px] text-[#3F3B35] leading-snug">
                  {sub.description || <span className="italic text-[#8E877A]">Sans description.</span>}
                </p>
              </div>
              <div className="text-[11px] font-code text-[#666056] pt-2 border-t border-[#E6E0D4] flex justify-between">
                <span>créé par {sub.created_by_label}</span>
                <span>{formatDateTime(sub.created_at)}</span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
