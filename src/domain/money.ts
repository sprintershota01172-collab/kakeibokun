/** 金額の表示と入力。円は整数のみ扱う */

const nf = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 0 });

export function num(n: number): string {
  return nf.format(Math.round(n));
}

/** ¥1,234 / −¥1,234 */
export function yen(n: number, opts: { sign?: boolean } = {}): string {
  const r = Math.round(n);
  const s = nf.format(Math.abs(r));
  if (r < 0) return `−¥${s}`;
  if (opts.sign && r > 0) return `+¥${s}`;
  return `¥${s}`;
}

/** 大きな金額を短く: 1,234万 / 1.2億。グラフの目盛り用 */
export function yenCompact(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (a >= 1e8) return `${sign}${trim(a / 1e8, a >= 1e9 ? 0 : 1)}億`;
  if (a >= 1e4) return `${sign}${trim(a / 1e4, a >= 1e5 ? 0 : 1)}万`;
  return `${sign}${nf.format(a)}`;
}

function trim(v: number, digits: number): string {
  return v.toFixed(digits).replace(/\.0$/, '');
}

export function pct(ratio: number, digits = 0): string {
  if (!isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(digits)}%`;
}

/** 入力文字列から金額へ。全角数字、カンマ、円記号を許す */
/** 入力欄用。数字の並びを 3桁区切りにする(空なら空) */
export function commas(v: string | number | undefined | null): string {
  if (v === undefined || v === null || v === '') return '';
  const str = String(v);
  const neg = str.trim().startsWith('-');
  const digits = str.replace(/[^\d]/g, '');
  if (!digits) return neg ? '-' : '';
  return (neg ? '-' : '') + Number(digits).toLocaleString('en-US');
}

export function parseAmount(s: string): number {
  const half = s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const cleaned = half.replace(/[^\d.-]/g, '');
  const v = Math.round(Number(cleaned));
  return Number.isFinite(v) ? v : 0;
}

/** 合計100の割合で金額を分ける。端数は最後のメンバーへ寄せ、合計を必ず一致させる */
export function splitAmount(amount: number, split: Record<string, number>): Record<string, number> {
  const ids = Object.keys(split);
  const total = ids.reduce((s, id) => s + (split[id] || 0), 0) || 1;
  const out: Record<string, number> = {};
  let used = 0;
  ids.forEach((id, i) => {
    if (i === ids.length - 1) return;
    const v = Math.floor((amount * (split[id] || 0)) / total);
    out[id] = v;
    used += v;
  });
  if (ids.length) out[ids[ids.length - 1]] = amount - used;
  return out;
}
