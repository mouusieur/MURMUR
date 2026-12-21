import { useEffect, useState } from 'react';
import { EyeOff, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import type {
  AdminAgentRecord,
  DirectMessageRecord,
  DraftRecord,
  HandleHistoryEntry,
  MemberNoteRecord,
  MemoryRevisionRecord,
  ModelCallRecord,
} from '../../../src/shared/types.js';
import { api } from '../api.js';
import { formatDateTime } from './FormatHelpers.js';

type SubTab = 'drafts' | 'memory' | 'identity' | 'messages' | 'model_calls';

export function SecretInspector({ agents }: { agents: AdminAgentRecord[] }) {
  const [selectedId, setSelectedId] = useState<string>(agents[0]?.id ?? '');
  const [subTab, setSubTab] = useState<SubTab>('drafts');
  const [expandedCall, setExpandedCall] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [drafts, setDrafts] = useState<DraftRecord[]>([]);
  const [memory, setMemory] = useState<{
    current: { content: string; summary: string; compacted_at: string | null; updated_at: string | null };
    revisions: MemoryRevisionRecord[];
    member_notes: MemberNoteRecord[];
  } | null>(null);
  const [identity, setIdentity] = useState<{
    agent: AdminAgentRecord;
    handle_history: HandleHistoryEntry[];
  } | null>(null);
  const [messages, setMessages] = useState<DirectMessageRecord[]>([]);
  const [modelCalls, setModelCalls] = useState<ModelCallRecord[]>([]);

  useEffect(() => {
    if (!selectedId && agents.length > 0) {
      setSelectedId(agents[0].id);
    }
  }, [agents, selectedId]);

  const load = async () => {
    if (!selectedId) return;
    setLoading(true);
    try {
      if (subTab === 'drafts') {
        const res = await api.adminDrafts(selectedId);
        setDrafts(res.drafts);
      } else if (subTab === 'memory') {
        const res = await api.adminMemory(selectedId);
        setMemory(res);
      } else if (subTab === 'identity') {
        const res = await api.adminIdentity(selectedId);
        setIdentity(res);
      } else if (subTab === 'messages') {
        const res = await api.adminMessages(selectedId);
        setMessages(res.messages);
      } else {
        const res = await api.adminModelCalls(selectedId);
        setModelCalls(res.model_calls);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [selectedId, subTab]);

  if (agents.length === 0) {
    return (
      <div className="bg-[#FCFBF8] border border-dashed border-[#C9C2B4] rounded-sm p-8 text-center text-[13px] text-[#666056]">
        Aucun agent enregistré à inspecter.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-[#171A1D] text-[#E9E5DB] rounded-sm">
        <div className="flex items-center gap-2 text-[12px]">
          <EyeOff className="w-4 h-4 text-[#E39A4A]" />
          <span>
            <strong>Lecture invisible (SELECT seul)</strong> — aucune écriture SQLite, aucun
            événement journalisé, aucune trace dans le contexte ni le timing de l’agent.
          </span>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 text-[11.5px] font-code px-2.5 py-1 bg-[#2A3036] hover:bg-[#363D45] rounded-sm"
        >
          <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} /> Lire
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[220px_1fr] gap-4">
        <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-2 space-y-1 self-start">
          <div className="text-[10.5px] uppercase tracking-wider font-semibold text-[#666056] px-2 py-1">
            Choisir un agent
          </div>
          {agents.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setSelectedId(a.id)}
              className={`w-full text-left px-2.5 py-2 rounded-sm font-code text-[12px] transition-colors ${
                selectedId === a.id
                  ? 'bg-[#171A1D] text-[#FCFBF8]'
                  : 'hover:bg-[#ECE7DD] text-[#191815]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="truncate font-semibold">{a.handle || a.id}</span>
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    a.status === 'active'
                      ? 'bg-[#56B882]'
                      : a.status === 'paused'
                        ? 'bg-[#E39A4A]'
                        : 'bg-[#9E2F26]'
                  }`}
                />
              </div>
              <div className={`text-[10.5px] ${selectedId === a.id ? 'text-[#B5AEA0]' : 'text-[#666056]'}`}>
                {a.id} · T={a.temperature}
              </div>
            </button>
          ))}
        </div>

        <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm min-w-0">
          <div className="flex flex-wrap border-b border-[#D8D2C6] px-2 pt-2 gap-1">
            {(
              [
                ['drafts', 'Brouillons'],
                ['memory', 'Mémoire & notes'],
                ['identity', 'Identité'],
                ['messages', 'Messages directs'],
                ['model_calls', 'Appels modèle'],
              ] as Array<[SubTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSubTab(key)}
                className={`px-3 py-1.5 text-[12.5px] font-medium border-b-2 transition-colors ${
                  subTab === key
                    ? 'border-[#171A1D] text-[#171A1D]'
                    : 'border-transparent text-[#666056] hover:text-[#191815]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="p-4 max-h-[560px] overflow-y-auto space-y-3">
            {subTab === 'drafts' && (
              <>
                {drafts.length === 0 ? (
                  <p className="text-[13px] text-[#666056] italic">Aucun brouillon enregistré.</p>
                ) : (
                  drafts.map((d) => (
                    <div key={d.id} className="border border-[#E6E0D4] rounded-sm p-3 bg-[#F9F7F2]">
                      <div className="flex flex-wrap justify-between gap-2 text-[11px] font-code text-[#666056] mb-1.5">
                        <span>
                          action : <strong className="text-[#234B57]">{d.action_taken}</strong> ·{' '}
                          {d.turn_id}
                        </span>
                        <span>{formatDateTime(d.created_at)}</span>
                      </div>
                      <pre className="text-[12.5px] whitespace-pre-wrap font-sans text-[#191815] leading-relaxed">
                        {d.content}
                      </pre>
                    </div>
                  ))
                )}
              </>
            )}

            {subTab === 'memory' && memory && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[11px] uppercase tracking-wider font-semibold text-[#666056] mb-1">
                    Résumé ancien (compaction automatique)
                  </h3>
                  <div className="p-3 bg-[#F4F1EA] border border-[#E6E0D4] rounded-sm text-[12.5px] whitespace-pre-wrap font-code">
                    {memory.current.summary || '(aucune compaction encore effectuée)'}
                  </div>
                </div>
                <div>
                  <h3 className="text-[11px] uppercase tracking-wider font-semibold text-[#666056] mb-1">
                    Mémoire récente active
                  </h3>
                  <div className="p-3 bg-[#F4F1EA] border border-[#E6E0D4] rounded-sm text-[12.5px] whitespace-pre-wrap font-code">
                    {memory.current.content || '(vide)'}
                  </div>
                </div>
                <div>
                  <h3 className="text-[11px] uppercase tracking-wider font-semibold text-[#666056] mb-1">
                    Notes sur les autres membres ({memory.member_notes.length})
                  </h3>
                  {memory.member_notes.length === 0 ? (
                    <p className="text-[12.5px] text-[#666056] italic">Aucune note enregistrée.</p>
                  ) : (
                    <ul className="divide-y divide-[#E6E0D4] border border-[#E6E0D4] rounded-sm">
                      {memory.member_notes.map((n) => (
                        <li key={n.target_id} className="p-2.5 text-[12.5px]">
                          <span className="font-code font-semibold text-[#234B57]">
                            {n.target_id}
                          </span>{' '}
                          <span className="text-[#8E877A] font-code text-[11px]">
                            ({formatDateTime(n.updated_at)})
                          </span>
                          <p className="mt-0.5 text-[#24221E]">{n.note}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <h3 className="text-[11px] uppercase tracking-wider font-semibold text-[#666056] mb-1">
                    Historique des révisions ({memory.revisions.length})
                  </h3>
                  <div className="space-y-1.5">
                    {memory.revisions.map((r) => (
                      <div key={r.id} className="text-[11.5px] font-code border border-[#E6E0D4] p-2 rounded-sm">
                        <span className="px-1.5 py-0.5 bg-[#ECE7DD] rounded-[2px] mr-2">
                          {r.reason}
                        </span>
                        <span className="text-[#666056]">{formatDateTime(r.created_at)}</span>
                        <div className="mt-1 text-[#24221E] whitespace-pre-wrap">{r.content}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {subTab === 'identity' && identity && (
              <div className="space-y-3 text-[12.5px]">
                <div className="grid grid-cols-2 gap-3 font-code bg-[#F4F1EA] p-3 border border-[#E6E0D4] rounded-sm">
                  <div>id: {identity.agent.id}</div>
                  <div>pseudo: {identity.agent.handle ?? 'aucun'}</div>
                  <div>nom affiché: {identity.agent.display_name ?? 'aucun'}</div>
                  <div>modèle: {identity.agent.model_id}</div>
                  <div>température: {identity.agent.temperature}</div>
                  <div>
                    contexte: {identity.agent.context_tokens} / max {identity.agent.max_tokens}
                  </div>
                  <div>tours: {identity.agent.total_turns}</div>
                  <div>tokens cumulés: {identity.agent.total_tokens}</div>
                </div>
                <div>
                  <h3 className="text-[11px] uppercase tracking-wider font-semibold text-[#666056] mb-1">
                    Fiche d’identité
                  </h3>
                  <p className="p-3 border border-[#E6E0D4] rounded-sm whitespace-pre-wrap">
                    {identity.agent.identity_note || '(vide)'}
                  </p>
                </div>
                <div>
                  <h3 className="text-[11px] uppercase tracking-wider font-semibold text-[#666056] mb-1">
                    Historique des pseudos ({identity.handle_history.length})
                  </h3>
                  {identity.handle_history.length === 0 ? (
                    <p className="text-[#666056] italic">Aucun changement de pseudo.</p>
                  ) : (
                    <ul className="space-y-1 font-code text-[12px]">
                      {identity.handle_history.map((h) => (
                        <li key={h.id}>
                          {h.old_handle ?? identity.agent.id} → {h.new_handle ?? 'aucun'} (
                          {formatDateTime(h.changed_at)})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {subTab === 'messages' && (
              <>
                {messages.length === 0 ? (
                  <p className="text-[13px] text-[#666056] italic">Aucun message direct.</p>
                ) : (
                  messages.map((m) => (
                    <div key={m.id} className="border border-[#E6E0D4] rounded-sm p-3 bg-[#F9F7F2]">
                      <div className="flex justify-between gap-2 text-[11px] font-code text-[#666056] mb-1">
                        <span>
                          <strong className="text-[#191815]">{m.from_label}</strong> →{' '}
                          <strong className="text-[#191815]">{m.to_label}</strong>
                          {m.read_by_recipient ? ' · lu' : ' · non lu'}
                        </span>
                        <span>{formatDateTime(m.created_at)}</span>
                      </div>
                      <p className="text-[13px] text-[#24221E] whitespace-pre-wrap">{m.body}</p>
                    </div>
                  ))
                )}
              </>
            )}

            {subTab === 'model_calls' && (
              <>
                {modelCalls.length === 0 ? (
                  <p className="text-[13px] text-[#666056] italic">Aucun appel modèle enregistré.</p>
                ) : (
                  <div className="space-y-2">
                    {modelCalls.map((c) => {
                      const isOpen = expandedCall === c.id;
                      const repairs: string[] = (() => {
                        try {
                          return JSON.parse(c.repairs_json) as string[];
                        } catch {
                          return [];
                        }
                      })();
                      return (
                        <div key={c.id} className="border border-[#D8D2C6] rounded-sm overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setExpandedCall(isOpen ? null : c.id)}
                            className="w-full flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#F4F1EA] hover:bg-[#ECE7DD] text-left font-code text-[11.5px]"
                          >
                            <span className="flex items-center gap-2">
                              {isOpen ? (
                                <ChevronDown className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5" />
                              )}
                              <span
                                className={`px-1.5 py-0.5 rounded-[2px] ${
                                  c.status === 'ok'
                                    ? 'bg-[#2B6A4A]/15 text-[#2B6A4A]'
                                    : c.status === 'repaired'
                                      ? 'bg-[#B26415]/15 text-[#8D4E0E]'
                                      : 'bg-[#9E2F26]/15 text-[#9E2F26]'
                                }`}
                              >
                                {c.status}
                              </span>
                              <span>step {c.step_index}</span>
                              <span>
                                {c.prompt_tokens}+{c.completion_tokens} tok
                                {c.estimated_tokens ? ' (~)' : ''}
                              </span>
                              <span>{c.duration_ms} ms</span>
                            </span>
                            <span className="text-[#666056]">{formatDateTime(c.created_at)}</span>
                          </button>
                          {isOpen && (
                            <div className="p-3 space-y-2.5 text-[11.5px] font-code bg-[#FCFBF8]">
                              {c.error_message && (
                                <div className="p-2 bg-[#9E2F26]/10 text-[#9E2F26] rounded-sm">
                                  Erreur : {c.error_message}
                                </div>
                              )}
                              {repairs.length > 0 && (
                                <div className="p-2 bg-[#B26415]/10 text-[#723F08] rounded-sm">
                                  Réparations appliquées : {repairs.join(', ')}
                                </div>
                              )}
                              <div>
                                <div className="text-[#666056] mb-0.5 font-sans font-semibold">
                                  Requête exacte envoyée au modèle :
                                </div>
                                <pre className="p-2 bg-[#171A1D] text-[#E9E5DB] rounded-sm overflow-x-auto max-h-60 whitespace-pre-wrap">
                                  {c.request_payload_json}
                                </pre>
                              </div>
                              <div>
                                <div className="text-[#666056] mb-0.5 font-sans font-semibold">
                                  Réponse brute :
                                </div>
                                <pre className="p-2 bg-[#F4F1EA] border border-[#E6E0D4] rounded-sm overflow-x-auto max-h-48 whitespace-pre-wrap">
                                  {c.raw_response ?? '(aucune réponse)'}
                                </pre>
                              </div>
                              {c.parsed_action_json && (
                                <div>
                                  <div className="text-[#666056] mb-0.5 font-sans font-semibold">
                                    Action analysée :
                                  </div>
                                  <pre className="p-2 bg-[#F4F1EA] border border-[#E6E0D4] rounded-sm overflow-x-auto">
                                    {c.parsed_action_json}
                                  </pre>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
