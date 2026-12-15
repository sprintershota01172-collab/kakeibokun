/**
 * グラフ。実線=確定値、点線=予測値。線2px、棒は最大24px・先端の角丸4px、目盛りは控えめ。
 * 触れた位置の値を上の行(readout)に出す。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { yen, yenCompact } from '../domain/money';

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const r = e.contentRect;
      setSize((s) => (Math.abs(s.w - r.width) > 0.5 || Math.abs(s.h - r.height) > 0.5 ? { w: r.width, h: r.height } : s));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return step * p;
}

function ticks(min: number, max: number, n = 3): number[] {
  const span = max - min;
  const step = niceMax(span / n);
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-6; v += step) out.push(Math.round(v));
  return out;
}

/** 指で触れたx位置から一番近いインデックス */
function usePick(count: number, xOf: (i: number) => number) {
  const [pick, setPick] = useState<number | null>(null);
  const onPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < count; i++) {
      const d = Math.abs(xOf(i) - x);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    setPick(best);
  };
  return { pick, setPick, onPointer };
}

const L = 40; // 左の目盛りの幅
const B = 18; // 下の目盛りの高さ
const T = 6;

/* ───────── 予算ペース ───────── */
export function PaceChart({ cumulative, dayIndex, budget, forecast }: { cumulative: number[]; dayIndex: number; budget: number; forecast: number }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const days = cumulative.length;
  const spentNow = dayIndex ? cumulative[dayIndex - 1] : 0;
  const max = niceMax(Math.max(budget, forecast, cumulative[days - 1] || 0, 1) * 1.05);
  const R = 8;
  const pw = Math.max(1, w - L - R);
  const ph = Math.max(1, h - B - T);
  const x = (d: number) => L + (d / days) * pw;
  const y = (v: number) => T + ph - (v / max) * ph;
  const shown = Math.min(dayIndex, days);
  const pts = [`${x(0)},${y(0)}`];
  for (let i = 0; i < shown; i++) pts.push(`${x(i + 1)},${y(cumulative[i])}`);
  const over = budget > 0 && forecast > budget;
  const { pick, setPick, onPointer } = usePick(shown, (i) => x(i + 1));
  const ys = ticks(0, max, 2);
  return (
    <div className="chart" ref={ref}>
      {w > 0 && (
        <svg
          width={w}
          height={h}
          onPointerDown={onPointer}
          onPointerMove={(e) => e.buttons && onPointer(e)}
          onPointerLeave={() => setPick(null)}
          role="img"
          aria-label={`今月の累計支出 ${yen(spentNow)}、月末の見込み ${yen(forecast)}${budget ? `、予算 ${yen(budget)}` : ''}`}
        >
          {ys.map((v) => (
            <g key={v}>
              <line className={v === 0 ? 'base' : 'grid'} x1={L} x2={w - R} y1={y(v)} y2={y(v)} />
              <text x={L - 6} y={y(v) + 4} textAnchor="end">
                {yenCompact(v)}
              </text>
            </g>
          ))}
          {[1, 10, 20, days].map((d) => (
            <text key={d} x={x(d)} y={h - 4} textAnchor={d === days ? 'end' : 'middle'}>
              {d}日
            </text>
          ))}
          {budget > 0 && <line className="ref" x1={x(0)} y1={y(0)} x2={x(days)} y2={y(budget)} />}
          {pick === null && (
            // 凡例は線が通らない左上に置く(累計は左下から始まるため)
            <g transform={`translate(${L + 4},${T + 6})`}>
              {[
                { label: '支出', cls: 'line', color: 'var(--accent)' },
                ...(budget > 0 ? [{ label: '予算ペース', cls: 'ref', color: '' }] : []),
                ...(shown < days ? [{ label: '見込み', cls: 'line fc', color: over ? 'var(--danger)' : 'var(--accent)' }] : []),
              ].reduce<{ x: number; el: ReactNode[] }>(
                (acc, it) => {
                  acc.el.push(
                    <g key={it.label} transform={`translate(${acc.x},0)`}>
                      <line className={it.cls} x1={0} x2={12} y1={-3} y2={-3} style={it.color ? { stroke: it.color } : undefined} />
                      <text x={16} y={1}>
                        {it.label}
                      </text>
                    </g>,
                  );
                  acc.x += 16 + it.label.length * 11 + 10;
                  return acc;
                },
                { x: 0, el: [] },
              ).el}
            </g>
          )}
          {shown < days && shown > 0 && (
            <line className="line fc" x1={x(shown)} y1={y(spentNow)} x2={x(days)} y2={y(forecast)} style={{ stroke: over ? 'var(--danger)' : 'var(--accent)' }} />
          )}
          <polyline className="line" points={pts.join(' ')} style={{ stroke: 'var(--accent)' }} />
          {shown > 0 && <circle cx={x(shown)} cy={y(spentNow)} r={4} fill="var(--accent)" stroke="var(--bg)" strokeWidth={2} />}
          {pick !== null && (
            <g>
              <line className="cursor" x1={x(pick + 1)} x2={x(pick + 1)} y1={T} y2={T + ph} />
              <circle cx={x(pick + 1)} cy={y(cumulative[pick])} r={4} fill="var(--accent)" stroke="var(--bg)" strokeWidth={2} />
              <text x={Math.min(w - R, Math.max(L + 40, x(pick + 1)))} y={T + 10} textAnchor="middle" style={{ fill: 'var(--text)', fontWeight: 500 }}>
                {pick + 1}日 {yen(cumulative[pick])}
              </text>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

/* ───────── 縦棒(月別) ───────── */
export interface ColSeries {
  name: string;
  color: string;
  values: number[];
}

export function Columns({ labels, series, format = yen, readoutLabel }: { labels: string[]; series: ColSeries[]; format?: (v: number) => string; readoutLabel?: (i: number) => ReactNode }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const n = labels.length;
  const all = series.flatMap((s) => s.values);
  const maxV = Math.max(0, ...all);
  const minV = Math.min(0, ...all);
  const max = niceMax(maxV || 1);
  const min = minV < 0 ? -niceMax(-minV) : 0;
  const R = 4;
  const pw = Math.max(1, w - L - R);
  const ph = Math.max(1, h - B - T);
  const band = pw / Math.max(1, n);
  const gap = 2;
  const barW = Math.min(24, (band * 0.7 - gap * (series.length - 1)) / series.length);
  const y = (v: number) => T + ph - ((v - min) / (max - min)) * ph;
  const cx = (i: number) => L + band * i + band / 2;
  const { pick, setPick, onPointer } = usePick(n, cx);
  const sel = pick ?? n - 1;
  const ys = ticks(min, max, 2);
  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto minmax(0,1fr)', height: '100%', gap: 4 }}>
      <div className="readout">
        {readoutLabel ? (
          readoutLabel(sel)
        ) : (
          <>
            <span className="muted">{labels[sel]}</span>
            {series.map((s) => (
              <span key={s.name}>
                <span className="muted">{s.name} </span>
                <span className="num">{format(s.values[sel] || 0)}</span>
              </span>
            ))}
          </>
        )}
      </div>
      <div className="chart" ref={ref}>
        {w > 0 && (
          <svg width={w} height={h} onPointerDown={onPointer} onPointerMove={(e) => e.buttons && onPointer(e)} onPointerLeave={() => setPick(null)} role="img" aria-label={series.map((s) => s.name).join('と') + 'の推移'}>
            {ys.map((v) => (
              <g key={v}>
                <line className={v === 0 ? 'base' : 'grid'} x1={L} x2={w - R} y1={y(v)} y2={y(v)} />
                <text x={L - 6} y={y(v) + 4} textAnchor="end">
                  {yenCompact(v)}
                </text>
              </g>
            ))}
            {sel !== null && <rect x={cx(sel) - band / 2} y={T} width={band} height={ph} fill="var(--accent-wash)" rx={4} />}
            {labels.map((lb, i) => (
              <g key={i}>
                {series.map((s, si) => {
                  const v = s.values[i] || 0;
                  const x0 = cx(i) - (barW * series.length + gap * (series.length - 1)) / 2 + si * (barW + gap);
                  const top = y(Math.max(v, 0));
                  const bot = y(Math.min(v, 0));
                  const hh = Math.max(0, bot - top);
                  if (hh < 0.5) return null;
                  const r = Math.min(4, hh, barW / 2);
                  // 先端だけ丸め、基線側は角のまま
                  const d =
                    v >= 0
                      ? `M${x0},${bot} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x0 + barW - r} Q${x0 + barW},${top} ${x0 + barW},${top + r} V${bot} Z`
                      : `M${x0},${top} V${bot - r} Q${x0},${bot} ${x0 + r},${bot} H${x0 + barW - r} Q${x0 + barW},${bot} ${x0 + barW},${bot - r} V${top} Z`;
                  return <path key={s.name} d={d} fill={v < 0 && series.length === 1 ? 'var(--danger)' : s.color} />;
                })}
                <text x={cx(i)} y={h - 4} textAnchor="middle" style={i === sel ? { fill: 'var(--text)' } : undefined}>
                  {lb}
                </text>
              </g>
            ))}
          </svg>
        )}
      </div>
    </div>
  );
}

/* ───────── 折れ線(実線→点線) ───────── */
export interface LineSeries {
  name: string;
  color: string;
  values: (number | null)[];
  /** この位置から先は予測(点線) */
  forecastFrom?: number;
  /** 線の終わりに名前を書く */
  endLabel?: boolean;
  width?: number;
}

export function Lines({
  labels,
  series,
  xTicks,
  readout,
  height,
  zero = true,
}: {
  labels: string[];
  series: LineSeries[];
  xTicks?: number[];
  readout?: (i: number) => ReactNode;
  height?: number;
  /** false なら縦軸を0から始めず、値の範囲に合わせる(推移の変化を見せたいとき) */
  zero?: boolean;
}) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const n = labels.length;
  const vals = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const maxV = Math.max(0, ...vals);
  const minV = Math.min(0, ...vals);
  let max = niceMax(maxV * 1.02 || 1);
  let min = minV < 0 ? -niceMax(-minV) : 0;
  let tickStep = 0;
  if (!zero && vals.length && minV >= 0) {
    const lo = Math.min(...vals);
    tickStep = niceMax((maxV - lo) / 2 || maxV || 1);
    min = Math.max(0, Math.floor(lo / tickStep) * tickStep);
    max = Math.max(min + tickStep, Math.ceil((maxV * 1.02) / tickStep) * tickStep);
  }
  const labelW = series.some((s) => s.endLabel) ? 30 : 8;
  const pw = Math.max(1, w - L - labelW);
  const ph = Math.max(1, h - B - T);
  const x = (i: number) => L + (n <= 1 ? pw / 2 : (i / (n - 1)) * pw);
  const y = (v: number) => T + ph - ((v - min) / (max - min)) * ph;
  const { pick, setPick, onPointer } = usePick(n, x);
  const ys = tickStep ? Array.from({ length: Math.round((max - min) / tickStep) + 1 }, (_, i) => min + i * tickStep) : ticks(min, max, 2);
  const xt = xTicks || [0, Math.floor((n - 1) / 2), n - 1];
  const path = (s: LineSeries, from: number, to: number) => {
    let d = '';
    for (let i = from; i <= to; i++) {
      const v = s.values[i];
      if (v === null || v === undefined) continue;
      d += (d ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(v).toFixed(1);
    }
    return d;
  };
  // 終わりのラベルが重ならないよう、近いものは押し下げる
  const ends = series
    .filter((s) => s.endLabel)
    .map((s) => {
      let i = s.values.length - 1;
      while (i > 0 && s.values[i] === null) i--;
      return { s, y: y(s.values[i] ?? 0) };
    })
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
  return (
    <div style={{ display: 'grid', gridTemplateRows: readout ? 'auto minmax(0,1fr)' : 'minmax(0,1fr)', height: height ?? '100%', gap: 4 }}>
      {readout && <div className="readout">{readout(pick ?? -1)}</div>}
      <div className="chart" ref={ref}>
        {w > 0 && (
          <svg width={w} height={h} onPointerDown={onPointer} onPointerMove={(e) => e.buttons && onPointer(e)} onPointerLeave={() => setPick(null)} role="img" aria-label={series.map((s) => s.name).join('、') + 'の推移'}>
            {ys.map((v) => (
              <g key={v}>
                <line className={v === 0 ? 'base' : 'grid'} x1={L} x2={L + pw} y1={y(v)} y2={y(v)} />
                <text x={L - 6} y={y(v) + 4} textAnchor="end">
                  {yenCompact(v)}
                </text>
              </g>
            ))}
            {xt.map((i, k) => (
              <text key={k} x={x(i)} y={h - 4} textAnchor={k === 0 && xt.length > 1 ? 'start' : k === xt.length - 1 && xt.length > 1 ? 'end' : 'middle'}>
                {labels[i]}
              </text>
            ))}
            {series.map((s) => {
              const f = s.forecastFrom ?? n;
              return (
                <g key={s.name}>
                  {f > 0 && <path className="line" d={path(s, 0, Math.min(f, n - 1))} style={{ stroke: s.color, strokeWidth: s.width ?? 2 }} />}
                  {f < n && <path className="line fc" d={path(s, Math.max(0, f), n - 1)} style={{ stroke: s.color, strokeWidth: s.width ?? 2 }} />}
                </g>
              );
            })}
            {ends.map(({ s, y: ly }) => (
              <text key={s.name} x={L + pw + 4} y={ly + 4} style={{ fill: 'var(--text)' }}>
                {s.name}
              </text>
            ))}
            {pick !== null && (
              <g>
                <line className="cursor" x1={x(pick)} x2={x(pick)} y1={T} y2={T + ph} />
                {series.map((s) => {
                  const v = s.values[pick];
                  return v === null || v === undefined ? null : <circle key={s.name} cx={x(pick)} cy={y(v)} r={4} fill={s.color} stroke="var(--bg)" strokeWidth={2} />;
                })}
              </g>
            )}
          </svg>
        )}
      </div>
    </div>
  );
}

/* ───────── 横棒の一覧(カテゴリー) ───────── */
export function BarRows({ rows, total, onPick, max: maxRows = 5 }: { rows: { id: string; name: string; amount: number }[]; total: number; onPick?: (id: string) => void; max?: number }) {
  const [ref, { h }] = useSize<HTMLDivElement>();
  const shown = rows.filter((r) => r.amount > 0);
  // 高さに収まる行数だけ出す(1行 30px)。収まらない分は「ほか」にまとめる
  const fit = h > 0 ? Math.max(2, Math.floor((h + 6) / 30)) : maxRows + 1;
  const max = Math.min(maxRows, shown.length > fit ? fit - 1 : fit);
  const top = shown.slice(0, max);
  const rest = shown.slice(max);
  const restSum = rest.reduce((s, r) => s + r.amount, 0);
  const list = restSum > 0 ? [...top, { id: '_rest', name: `ほか${rest.length}件`, amount: restSum }] : top;
  const peak = Math.max(1, ...list.map((r) => r.amount));
  if (!list.length) return <div className="empty">今月の支出はまだありません</div>;
  return (
    <div ref={ref} style={{ display: 'grid', gap: 6, alignContent: 'start', height: '100%', minHeight: 0, overflow: 'hidden' }}>
      {list.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => onPick?.(r.id)}
          style={{ display: 'grid', gridTemplateColumns: '64px minmax(0,1fr) auto 40px', alignItems: 'center', gap: 8, minHeight: 24 }}
          aria-label={`${r.name} ${yen(r.amount)} ${Math.round((r.amount / total) * 100)}%`}
        >
          <span className="label" style={{ color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {r.name}
          </span>
          <span style={{ height: 8, display: 'block' }}>
            <span style={{ display: 'block', height: 8, width: `${(r.amount / peak) * 100}%`, minWidth: 2, borderRadius: '0 4px 4px 0', background: r.id === '_rest' ? 'var(--neutral-c)' : 'var(--s1-c)' }} />
          </span>
          <span className="num" style={{ fontSize: 13, textAlign: 'right' }}>
            {yen(r.amount)}
          </span>
          <span className="num muted" style={{ fontSize: 13, textAlign: 'right' }}>
            {Math.round((r.amount / total) * 100)}%
          </span>
        </button>
      ))}
    </div>
  );
}
