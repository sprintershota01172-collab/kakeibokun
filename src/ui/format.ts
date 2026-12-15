import type { Account, Card, Household, Tx } from '../domain/types';
import { memberName } from '../store/app';

export function categoryName(h: Household, id: string): string {
  if (id === 'transfer') return '振替';
  return h.categories.find((c) => c.id === id)?.name || '未分類';
}

export function methodLabel(t: Pick<Tx, 'method' | 'cardId' | 'accountId'>, cards: Card[], accounts: Account[]): string {
  if (t.method === 'card') return cards.find((c) => c.id === t.cardId)?.name || 'カード';
  if (t.method === 'bank') return accounts.find((a) => a.id === t.accountId)?.name || '口座';
  if (t.method === 'cash') return accounts.find((a) => a.id === t.accountId)?.name || '現金';
  return 'その他';
}

/** 明細の2行目: カテゴリー · 支払方法 · 誰の */
export function txMeta(t: Tx, h: Household, cards: Card[], accounts: Account[], me: string): string {
  if (t.kind === 'transfer') {
    const a = (id?: string) => accounts.find((x) => x.id === id)?.name || '—';
    return `${a(t.fromAccountId)} → ${a(t.toAccountId)}`;
  }
  const name = (id: string) => (id === me ? '自分' : memberName(h, id));
  const head = `${categoryName(h, t.category)} · ${methodLabel(t, cards, accounts)}`;
  if (t.scope === 'shared') return `${head} · 共通 · ${name(t.paidBy)}${t.kind === 'income' ? 'が受取' : 'が支払い'}`;
  return head + (t.owner !== me ? ` · ${name(t.owner)}` : '') + (t.paidBy !== t.owner ? ` · ${name(t.paidBy)}が立替` : '');
}
