import { useEffect, useState } from 'react';
import { Cpu, HardDrive, RefreshCw, AlertCircle, CheckCircle2, Terminal } from 'lucide-react';
import type { HardwareReport } from '../../../src/shared/types.js';
import { api } from '../api.js';
import { formatBytesGb } from './FormatHelpers.js';

export function LabView() {
  const [hw, setHw] = useState<HardwareReport | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.hardware();
      setHw(res.hardware);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#D8D2C6] pb-3">
        <div>
          <h1 className="font-editorial text-[26px] text-[#191815]">Labo de modèles</h1>
          <p className="text-[12.5px] text-[#666056] mt-0.5">
            Détection matérielle réelle, scripts open-weight locaux et transparence totale sur ce
            qui a vraiment tourné ici.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] border border-[#D8D2C6] bg-[#FCFBF8] rounded-sm hover:bg-[#ECE7DD]"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Réanalyser
        </button>
      </div>

      {hw && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-4 space-y-1">
              <div className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-[#666056]">
                <Cpu className="w-3.5 h-3.5" /> CPU
              </div>
              <div className="font-code text-[15px] font-semibold">
                {hw.cpu.logical_cores} threads
                {hw.cpu.physical_cores ? ` (${hw.cpu.physical_cores} cœur)` : ''}
              </div>
              <div className="text-[11.5px] text-[#666056] truncate">{hw.cpu.model}</div>
            </div>

            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-4 space-y-1">
              <div className="text-[11px] uppercase tracking-wider text-[#666056]">RAM</div>
              <div className="font-code text-[15px] font-semibold">
                {formatBytesGb(hw.memory.total_bytes)}
              </div>
              <div className="text-[11.5px] text-[#666056]">
                {formatBytesGb(hw.memory.available_bytes)} dispo · swap{' '}
                {formatBytesGb(hw.memory.swap_total_bytes)}
              </div>
            </div>

            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-4 space-y-1">
              <div className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-[#666056]">
                <HardDrive className="w-3.5 h-3.5" /> Disque
              </div>
              <div className="font-code text-[15px] font-semibold">
                {formatBytesGb(hw.disk.free_bytes)} libre
              </div>
              <div className="text-[11.5px] text-[#666056]">
                sur {formatBytesGb(hw.disk.total_bytes)} ({hw.disk.mount})
              </div>
            </div>

            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-4 space-y-1">
              <div className="text-[11px] uppercase tracking-wider text-[#666056]">GPU</div>
              <div className="font-code text-[15px] font-semibold">
                {hw.gpu.detected ? 'Détecté' : 'Absent'}
              </div>
              <div className="text-[11.5px] text-[#666056]">{hw.gpu.summary}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-5 space-y-3">
              <h2 className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[#666056]">
                Recommandations réalistes pour cette machine
              </h2>
              <div className="font-code text-[12.5px] space-y-1">
                <div>
                  Palier : <strong>{hw.recommendation.tier}</strong>
                </div>
                <div>
                  Modèle unique réaliste : <strong>{hw.recommendation.max_single_model_params}</strong>
                </div>
                <div>
                  Deux modèles distincts en parallèle :{' '}
                  <strong>{hw.recommendation.two_distinct_models_parallel ? 'oui' : 'non'}</strong>
                </div>
                <div>
                  Stratégie de file recommandée :{' '}
                  <strong>{hw.recommendation.recommended_strategy}</strong>
                </div>
              </div>
              <ul className="list-disc pl-5 text-[12.5px] text-[#3F3B35] space-y-1">
                {hw.recommendation.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
              <div className="pt-2 border-t border-[#E6E0D4] text-[12px] text-[#666056] space-y-1">
                <p>
                  <strong>Pour 2 modèles 3B–8B :</strong> {hw.recommendation.hardware_for_two_3b_to_8b}
                </p>
                <p>
                  <strong>Pour fusion mergekit :</strong>{' '}
                  {hw.recommendation.hardware_for_mergekit_fusion}
                </p>
              </div>
            </div>

            <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-5 space-y-3">
              <h2 className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[#666056]">
                Outils locaux détectés
              </h2>
              <div className="grid grid-cols-2 gap-1.5 font-code text-[11.5px]">
                {Object.entries(hw.tools).map(([tool, bin]) => (
                  <div
                    key={tool}
                    className={`flex items-center justify-between px-2.5 py-1.5 rounded-sm border ${
                      bin
                        ? 'bg-[#2B6A4A]/10 border-[#2B6A4A]/30 text-[#1F5037]'
                        : 'bg-[#F4F1EA] border-[#E6E0D4] text-[#8E877A]'
                    }`}
                  >
                    <span>{tool}</span>
                    <span>{bin ? 'présent' : 'absent'}</span>
                  </div>
                ))}
              </div>
              <p className="text-[12px] text-[#666056] pt-2 border-t border-[#E6E0D4]">
                {hw.sandbox_network_note}
              </p>
            </div>
          </div>

          <div className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-5 space-y-3">
            <h2 className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[#666056]">
              <Terminal className="w-3.5 h-3.5" /> Scripts du labo (aucune simulation)
            </h2>
            <div className="divide-y divide-[#E6E0D4] text-[12.5px]">
              <div className="py-3 flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-code font-semibold text-[#191815]">
                    lab/detect_hardware.ts
                  </div>
                  <div className="text-[#666056]">
                    Détecte CPU, RAM, swap, disque, GPU et outils présents. Commande :{' '}
                    <code className="font-code bg-[#ECE7DD] px-1">npm run lab:detect</code>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 font-code text-[11px] px-2 py-0.5 bg-[#2B6A4A]/15 text-[#2B6A4A] rounded-[2px]">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Exécuté ici
                </span>
              </div>

              <div className="py-3 flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-code font-semibold text-[#191815]">
                    lab/download_and_serve.sh + lab/register_model.ts
                  </div>
                  <div className="text-[#666056]">
                    Télécharge un GGUF dans <code>./models/</code> (ignoré par Git), lance{' '}
                    <code>llama-server --host 127.0.0.1</code> et enregistre le modèle dans SQLite.
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 font-code text-[11px] px-2 py-0.5 bg-[#B26415]/15 text-[#8D4E0E] rounded-[2px]">
                  <AlertCircle className="w-3.5 h-3.5" /> Non exécuté ici
                </span>
              </div>

              <div className="py-3 flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-code font-semibold text-[#191815]">
                    lab/merge_models.py + lab/merge_configs/{'{linear,slerp,ties}'}.yml
                  </div>
                  <div className="text-[#666056]">
                    Fusion réelle via <code>mergekit-yaml</code> (linéaire, SLERP, TIES) puis
                    enregistrement avec <code>model_type='merge'</code>. Requiert 32–64 Go RAM.
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 font-code text-[11px] px-2 py-0.5 bg-[#B26415]/15 text-[#8D4E0E] rounded-[2px]">
                  <AlertCircle className="w-3.5 h-3.5" /> Non exécuté ici
                </span>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
