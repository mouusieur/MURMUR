import { useState } from 'react';
import type { ActivityBucket } from '../../../src/shared/types.js';
import { formatTimeShort } from './FormatHelpers.js';

interface ActivityChartProps {
  buckets: ActivityBucket[];
}

const SERIES = [
  { key: 'posts' as const, label: 'Posts', color: '#234B57' },
  { key: 'comments' as const, label: 'Commentaires', color: '#2B6A4A' },
  { key: 'votes' as const, label: 'Votes', color: '#7D6E52' },
  { key: 'dms' as const, label: 'Messages directs', color: '#6E5A82' },
  { key: 'noops' as const, label: 'Noop', color: '#A9A08F' },
  { key: 'errors' as const, label: 'Erreurs', color: '#9E2F26' },
];

export function ActivityChart({ buckets }: ActivityChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (buckets.length === 0) {
    return (
      <div className="h-44 flex items-center justify-center text-[13px] text-[#666056] border border-dashed border-[#D8D2C6] rounded-sm">
        Aucune donnée d’activité enregistrée pour le moment.
      </div>
    );
  }

  const width = 760;
  const height = 200;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 28;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  const maxTotal = Math.max(
    1,
    ...buckets.map((b) => b.posts + b.comments + b.votes + b.dms + b.noops + b.errors),
  );
  const barSlot = innerW / Math.max(buckets.length, 1);
  const barW = Math.max(6, Math.min(28, barSlot * 0.72));

  const hovered = hoverIdx !== null ? buckets[hoverIdx] : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-3">
          {SERIES.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5 text-[#3F3B35]">
              <span className="w-2.5 h-2.5 rounded-[2px]" style={{ backgroundColor: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
        {hovered && (
          <span className="font-code text-[#191815] bg-[#ECE7DD] px-2 py-0.5 rounded-[2px]">
            {formatTimeShort(hovered.bucket_start)} — {hovered.posts}p · {hovered.comments}c ·{' '}
            {hovered.votes}v · {hovered.dms}dm · {hovered.noops}ø · {hovered.errors}!
          </span>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[460px] h-auto select-none"
          role="img"
          aria-label="Courbe d'activité par tranche temporelle"
        >
          {/* Horizontal gridlines */}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = padTop + innerH * (1 - t);
            return (
              <g key={t}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#E5DFD3"
                  strokeWidth="1"
                />
                <text
                  x={padLeft - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="10"
                  fill="#666056"
                  fontFamily="ui-monospace, Menlo, monospace"
                >
                  {Math.round(maxTotal * t)}
                </text>
              </g>
            );
          })}

          {buckets.map((bucket, idx) => {
            const cx = padLeft + barSlot * idx + barSlot / 2;
            const x = cx - barW / 2;
            let cursorY = padTop + innerH;

            return (
              <g
                key={bucket.bucket_start}
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
                className="cursor-pointer"
              >
                <rect
                  x={padLeft + barSlot * idx}
                  y={padTop}
                  width={barSlot}
                  height={innerH}
                  fill={hoverIdx === idx ? 'rgba(35, 75, 87, 0.06)' : 'transparent'}
                />
                {SERIES.map((s) => {
                  const val = bucket[s.key];
                  if (val <= 0) return null;
                  const segH = (val / maxTotal) * innerH;
                  cursorY -= segH;
                  return (
                    <rect
                      key={s.key}
                      x={x}
                      y={cursorY}
                      width={barW}
                      height={Math.max(1.5, segH)}
                      fill={s.color}
                      rx="1"
                    />
                  );
                })}
                {(idx === 0 ||
                  idx === buckets.length - 1 ||
                  idx % Math.max(1, Math.floor(buckets.length / 6)) === 0) && (
                  <text
                    x={cx}
                    y={height - 8}
                    textAnchor="middle"
                    fontSize="10"
                    fill="#666056"
                    fontFamily="ui-monospace, Menlo, monospace"
                  >
                    {formatTimeShort(bucket.bucket_start).slice(0, 5)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
