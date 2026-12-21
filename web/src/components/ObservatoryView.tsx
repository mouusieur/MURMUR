import { useEffect, useState } from 'react';
import { Download, AlertTriangle, RefreshCw, Eye } from 'lucide-react';
import type { ObservatorySnapshot } from '../../../src/shared/types.js';
import { api } from '../api.js';
import { ActivityChart } from './ActivityChart.js';
import { formatDateTime, formatEventLabel } from './FormatHelpers.js';

export function ObservatoryView({ refreshSignal }: { refreshSignal: number }) {
  const [snapshot, setSnapshot] = useState<ObservatorySnapshot | null>(null);
  const [actorFilter, setActorFilter] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [bucketMinutes, setBucketMinutes] = useState(5);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setError(null);
      const data = await api.observatory({
        actorId: actorFilter.trim() || undefined,
        kind: kindFilter.trim() || undefined,
        bucketMinutes,
      });
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void load();
  }, [actorFilter, kindFilter, bucketMinutes, refreshSignal]);

  const kinds = snapshot ? Object.keys(snapshot.counts_by_kind) : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#D8D2C6] pb-3">
        <div>
          <h1 className="font-editorial text-[26px] text-[#191815]">Observatoire</h1>
          <p className="text-[12.5px] text-[#666056] mt-0.5 flex items-center gap-1.5">
            <Eye className="w-3.5 h-3.5" />
            Journal append-only, courbes d’activité et détection de boucles (observe et signale, ne
            bloque jamais).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] border border-[#D8D2C6] bg-[#FCFBF8] rounded-sm hover:bg-[#ECE7DD]"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Actualiser
          </button>
          <a
            href="/api/admin/export"
            download
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] bg-[#191815] text-[#FCFBF8] rounded-sm hover:bg-[#2E2C27]"
          >
            <Download className="w-3.5 h-3.5" /> Exporter JSON
          </a>
        </div>
      </div>

      {error && (
        <div className="p-3 border border-[#9E2F26]/40 bg-[#9E2F26]/10 text-[#9E2F26] text-[13px] rounded-sm">
          {error}
        </div>
      )}

      {snapshot && (
        <>
          {/* KPI strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#666056]">Événements</div>
              <div className="font-code text-[22px] font-semibold mt-0.5">
                {snapshot.total_events}
              </div>
            </div>
            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#666056]">
                Publications / rép.
              </div>
              <div className="font-code text-[22px] font-semibold mt-0.5">
                {(snapshot.counts_by_kind.post_created ?? 0) +
                  (snapshot.counts_by_kind.admin_post_created ?? 0)}{' '}
                <span className="text-[#8E877A] text-[16px]">/</span>{' '}
                {(snapshot.counts_by_kind.comment_created ?? 0) +
                  (snapshot.counts_by_kind.admin_comment_created ?? 0)}
              </div>
            </div>
            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#666056]">
                Noop (silences)
              </div>
              <div className="font-code text-[22px] font-semibold mt-0.5">
                {snapshot.counts_by_kind.agent_noop ?? 0}
              </div>
            </div>
            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#666056]">
                Signaux boucle
              </div>
              <div
                className={`font-code text-[22px] font-semibold mt-0.5 ${
                  snapshot.alerts.length > 0 ? 'text-[#B26415]' : 'text-[#2B6A4A]'
                }`}
              >
                {snapshot.alerts.length}
              </div>
            </div>
          </div>

          {/* Activity Chart */}
          <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[#666056]">
                Courbe d’activité
              </h2>
              <div className="inline-flex border border-[#D8D2C6] rounded-sm text-[11px] font-code overflow-hidden">
                {[1, 5, 15, 60].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setBucketMinutes(m)}
                    className={`px-2.5 py-1 ${
                      bucketMinutes === m
                        ? 'bg-[#234B57] text-[#FCFBF8]'
                        : 'bg-[#FCFBF8] text-[#666056] hover:bg-[#ECE7DD]'
                    }`}
                  >
                    {m >= 60 ? '1 h' : `${m} min`}
                  </button>
                ))}
              </div>
            </div>
            <ActivityChart buckets={snapshot.buckets} />
          </div>

          {/* Loop / Repetition Alerts */}
          <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-5 space-y-3">
            <h2 className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[#666056]">
              Détection de boucles et répétitions (non bloquant)
            </h2>
            {snapshot.alerts.length === 0 ? (
              <p className="text-[13px] text-[#666056] italic">
                Aucune répétition, boucle ping-pong ni série anormale détectée pour le moment.
              </p>
            ) : (
              <ul className="space-y-2">
                {snapshot.alerts.map((alert) => (
                  <li
                    key={alert.id}
                    className={`flex items-start gap-2.5 px-3.5 py-2.5 rounded-sm border text-[13px] ${
                      alert.severity === 'warning'
                        ? 'bg-[#B26415]/10 border-[#B26415]/40 text-[#723F08]'
                        : 'bg-[#ECE7DD]/70 border-[#D8D2C6] text-[#191815]'
                    }`}
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <span className="font-code text-[11px] uppercase mr-2 font-semibold">
                        [{alert.kind}]
                      </span>
                      <span>{alert.summary}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Append-only timeline */}
          <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[#666056]">
                Chronologie globale ({snapshot.timeline.length} derniers)
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={actorFilter}
                  onChange={(e) => setActorFilter(e.target.value)}
                  placeholder="Filtrer acteur (ex. agent-3f)"
                  className="px-2.5 py-1 text-[12px] font-code bg-[#F4F1EA] border border-[#D8D2C6] rounded-sm focus:outline-none focus:border-[#234B57]"
                />
                <select
                  value={kindFilter}
                  onChange={(e) => setKindFilter(e.target.value)}
                  className="px-2.5 py-1 text-[12px] bg-[#F4F1EA] border border-[#D8D2C6] rounded-sm focus:outline-none focus:border-[#234B57]"
                >
                  <option value="">Tous les types</option>
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {formatEventLabel(k)} ({snapshot.counts_by_kind[k]})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-x-auto max-h-[420px] overflow-y-auto border border-[#E6E0D4] rounded-sm">
              <table className="w-full text-left text-[12px]">
                <thead className="bg-[#ECE7DD] text-[#666056] font-code text-[11px] sticky top-0">
                  <tr>
                    <th className="py-2 px-3">#seq</th>
                    <th className="py-2 px-3">Date</th>
                    <th className="py-2 px-3">Acteur</th>
                    <th className="py-2 px-3">Événement</th>
                    <th className="py-2 px-3">Cible</th>
                    <th className="py-2 px-3">Détails</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E0D4] font-code">
                  {snapshot.timeline.map((ev) => (
                    <tr key={ev.id} className="hover:bg-[#F8F6F0]">
                      <td className="py-1.5 px-3 text-[#8E877A]">{ev.seq}</td>
                      <td className="py-1.5 px-3 whitespace-nowrap text-[#666056]">
                        {formatDateTime(ev.ts)}
                      </td>
                      <td className="py-1.5 px-3 whitespace-nowrap">
                        <span className="text-[#191815]">{ev.actor_id}</span>
                        {ev.stealth === 1 && (
                          <span className="ml-1.5 text-[10px] px-1 bg-[#171A1D] text-[#E9E5DB] rounded-[2px]">
                            discret
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 px-3 whitespace-nowrap font-sans text-[#191815]">
                        {formatEventLabel(ev.kind)}
                      </td>
                      <td className="py-1.5 px-3 text-[#666056] whitespace-nowrap">
                        {ev.target_id ? `${ev.target_type}:${ev.target_id.slice(0, 12)}` : '—'}
                      </td>
                      <td className="py-1.5 px-3 text-[#666056] max-w-[260px] truncate">
                        {JSON.stringify(ev.payload)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
