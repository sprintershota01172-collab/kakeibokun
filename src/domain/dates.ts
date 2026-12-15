import type { YM, YMD } from './types';

export const pad = (n: number) => String(n).padStart(2, '0');

export function toYMD(d: Date): YMD {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function today(): YMD {
  return toYMD(new Date());
}

export function thisMonth(): YM {
  return today().slice(0, 7);
}

export function ymOf(date: YMD): YM {
  return date.slice(0, 7);
}

export function parseYM(ym: YM): [number, number] {
  const [y, m] = ym.split('-').map(Number);
  return [y, m];
}

export function addMonths(ym: YM, delta: number): YM {
  const [y, m] = parseYM(ym);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${pad((idx % 12) + 1)}`;
}

/** a から b までの月数(b − a) */
export function monthDiff(a: YM, b: YM): number {
  const [ay, am] = parseYM(a);
  const [by, bm] = parseYM(b);
  return (by - ay) * 12 + (bm - am);
}

export function daysInMonth(ym: YM): number {
  const [y, m] = parseYM(ym);
  return new Date(y, m, 0).getDate();
}

/** 月の日付。日が月末を超えるときは月末に丸める */
export function dateInMonth(ym: YM, day: number): YMD {
  return `${ym}-${pad(Math.max(1, Math.min(day, daysInMonth(ym))))}`;
}

export function addDays(date: YMD, n: number): YMD {
  const d = new Date(date + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return toYMD(d);
}

export function monthRange(from: YM, to: YM): YM[] {
  const out: YM[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

const WD = ['日', '月', '火', '水', '木', '金', '土'];

export function weekday(date: YMD): string {
  return WD[new Date(date + 'T12:00:00').getDay()];
}

export function fmtMonth(ym: YM, withYear = true): string {
  const [y, m] = parseYM(ym);
  return withYear ? `${y}年${m}月` : `${m}月`;
}

export function fmtDay(date: YMD): string {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}

export function fmtShort(date: YMD): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/** 今年なら 12/3、去年以前なら 2025/12/3 */
export function fmtShortY(date: YMD, now: YMD = today()): string {
  return date.slice(0, 4) === now.slice(0, 4) ? fmtShort(date) : `${date.slice(0, 4)}/${fmtShort(date)}`;
}

export function fmtYMDLong(date: YMD): string {
  return `${date.slice(0, 4)}年${fmtDay(date)}`;
}
