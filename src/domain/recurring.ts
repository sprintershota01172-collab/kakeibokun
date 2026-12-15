import { addMonths, dateInMonth, monthRange, today, ymOf } from './dates';
import type { Recurring, Tx, YM, YMD } from './types';

/** 定期の明細ID。2台が同時に生成しても同じIDになるので重複しない */
export function recurringTxId(r: Pick<Recurring, 'id'>, ym: YM): string {
  return `rec_${r.id}_${ym}`;
}

export function dueDate(r: Pick<Recurring, 'day'>, ym: YM): YMD {
  return dateInMonth(ym, r.day);
}

/**
 * 支払日を過ぎた定期の明細のうち、まだ作られていないもの。
 * exists には削除済みも含めて渡す(消した明細を復活させないため)。
 */
export function dueRecurring(list: Recurring[], exists: (id: string) => boolean, now: YMD = today()): Omit<Tx, 'createdAt' | 'updatedAt'>[] {
  const out: Omit<Tx, 'createdAt' | 'updatedAt'>[] = [];
  const cur = ymOf(now);
  for (const r of list) {
    if (!r.active || r.deleted) continue;
    const from = r.startMonth;
    const to = r.endMonth && r.endMonth < cur ? r.endMonth : cur;
    // 長期間開いていなかった場合でも、さかのぼるのは24か月まで
    const start = from < addMonths(cur, -24) ? addMonths(cur, -24) : from;
    if (start > to) continue;
    for (const ym of monthRange(start, to)) {
      const date = dueDate(r, ym);
      if (date > now) continue;
      const id = recurringTxId(r, ym);
      if (exists(id)) continue;
      out.push({
        id,
        kind: r.kind,
        date,
        amount: r.amount,
        category: r.category,
        memo: r.name,
        scope: r.scope,
        owner: r.owner,
        paidBy: r.paidBy,
        split: r.split,
        method: r.method,
        accountId: r.accountId,
        cardId: r.cardId,
        fromAccountId: r.fromAccountId,
        toAccountId: r.toAccountId,
        recurringId: r.id,
      });
    }
  }
  return out;
}

/** 今月これから発生する定期支出の合計(予算の見込み用) */
export function scheduledExpense(list: Recurring[], now: YMD = today()): number {
  const ym = ymOf(now);
  let s = 0;
  for (const r of list) {
    if (!r.active || r.deleted || r.kind !== 'expense') continue;
    if (r.startMonth > ym || (r.endMonth && r.endMonth < ym)) continue;
    if (dueDate(r, ym) > now) s += r.amount;
  }
  return s;
}

/** 毎月の固定費の合計(有効な定期支出) */
export function monthlyFixed(list: Recurring[], ym: YM): number {
  return list
    .filter((r) => r.active && !r.deleted && r.kind === 'expense' && r.startMonth <= ym && (!r.endMonth || r.endMonth >= ym))
    .reduce((s, r) => s + r.amount, 0);
}
