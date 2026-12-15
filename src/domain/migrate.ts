/**
 * v0.2(localStorage 'kakeibokun:v1')からの引き継ぎ。元のデータは消さない。
 */
import { DEFAULT_CATEGORIES } from './categories';
import { thisMonth, today } from './dates';
import type { Account, Budget, Card, Category, Household, Recurring, Tx, Valuation } from './types';

export const LEGACY_KEY = 'kakeibokun:v1';

const NAME_TO_ID: Record<string, string> = {
  食費: 'food',
  日用品: 'daily',
  住居: 'housing',
  住宅費: 'housing',
  光熱費: 'utility',
  通信費: 'telecom',
  趣味: 'fun',
  娯楽: 'fun',
  医療: 'medical',
  その他: 'other',
  車関連: 'car',
  保険: 'insurance',
  旅行: 'travel',
  給与: 'salary',
  ボーナス: 'bonus',
  副収入: 'side',
};

interface LegacyTx {
  id?: string;
  kind?: string;
  date?: string;
  amount?: number;
  cat?: string;
  scope?: string;
  method?: string;
  accountId?: string;
  paidBy?: string;
  note?: string;
  fixed?: boolean;
  createdAt?: string;
}

interface Legacy {
  tx?: LegacyTx[];
  cards?: { id: string; name?: string; closingDay?: number; payDay?: number; payLag?: number; accountId?: string }[];
  accounts?: { id: string; name?: string; balance?: number; asOf?: string }[];
  recurring?: { id: string; name?: string; amount?: number; day?: number; cat?: string; scope?: string; method?: string; accountId?: string; paidBy?: string; active?: boolean }[];
  categories?: string[];
  budget?: { month?: number };
  prefs?: { fixedMe?: number };
}

export interface Migrated {
  household: Household;
  tx: Tx[];
  account: Account[];
  valuation: Valuation[];
  card: Card[];
  recurring: Recurring[];
  budget: Budget[];
}

const ME = 'm1';
const PARTNER = 'm2';

export function migrateLegacy(raw: unknown, base: Household): Migrated | null {
  if (!raw || typeof raw !== 'object') return null;
  const old = raw as Legacy;
  const now = Date.now();
  const stamp = { createdAt: now, updatedAt: now };
  const categories: Category[] = base.categories.map((c) => ({ ...c }));
  const catId = (name: string | undefined, kind: 'expense' | 'income'): string => {
    const n = (name || '').trim();
    if (!n) return kind === 'income' ? 'other_income' : 'other';
    if (NAME_TO_ID[n]) {
      const id = NAME_TO_ID[n];
      const c = categories.find((x) => x.id === id);
      if (c && c.kind === kind) return id;
    }
    if (kind === 'income') return 'other_income';
    let c = categories.find((x) => x.name === n && x.kind === kind);
    if (!c) {
      c = { id: 'c_' + n, name: n, kind, sort: 11 + categories.length };
      categories.push(c);
    }
    return c.id;
  };
  const member = (v?: string) => (v === 'partner' ? PARTNER : ME);
  const cardIds = new Set((old.cards || []).map((c) => c.id));
  const fixedMe = Math.max(0, Math.min(100, Number(old.prefs?.fixedMe ?? 50)));

  const tx: Tx[] = [];
  for (const t of old.tx || []) {
    if (!t || !t.date || !t.amount) continue;
    const kind = t.kind === 'income' ? 'income' : 'expense';
    const isCard = !!t.method && t.method !== 'cash' && cardIds.has(t.method);
    const id = (t.id || '').startsWith('repeat:') ? (t.id || '').replace(/^repeat:([^:]+):(\d{4}-\d{2})$/, 'rec_$1_$2') : t.id || crypto.randomUUID();
    const recurringId = id.startsWith('rec_') ? id.slice(4, id.length - 8) : undefined;
    tx.push({
      id,
      ...stamp,
      createdAt: t.createdAt ? Date.parse(t.createdAt) || now : now,
      kind,
      date: t.date,
      amount: Math.round(Number(t.amount) || 0),
      category: catId(t.cat, kind),
      memo: t.note || undefined,
      scope: t.scope === 'shared' ? 'shared' : 'personal',
      owner: member(t.paidBy),
      paidBy: member(t.paidBy),
      split: t.scope === 'shared' && t.fixed ? { [ME]: fixedMe, [PARTNER]: 100 - fixedMe } : undefined,
      method: isCard ? 'card' : t.accountId ? 'bank' : 'cash',
      cardId: isCard ? t.method : undefined,
      accountId: !isCard && t.accountId ? t.accountId : undefined,
      recurringId,
    });
  }

  const account: Account[] = [];
  const valuation: Valuation[] = [];
  (old.accounts || []).forEach((a, i) => {
    account.push({ id: a.id, ...stamp, name: a.name || '口座', type: 'bank', owner: 'shared', sort: i });
    if (typeof a.balance === 'number') {
      valuation.push({ id: 'v_' + a.id, ...stamp, accountId: a.id, date: a.asOf || today(), value: Math.round(a.balance) });
    }
  });

  const card: Card[] = (old.cards || []).map((c, i) => ({
    id: c.id,
    ...stamp,
    name: c.name || 'カード',
    owner: 'shared',
    closingDay: Number(c.closingDay) || 31,
    payDay: Number(c.payDay) || 27,
    payMonthOffset: Number(c.payLag) || 1,
    accountId: c.accountId || undefined,
    sort: i,
  }));

  const recurring: Recurring[] = (old.recurring || []).map((r) => {
    const isCard = !!r.method && r.method !== 'cash' && cardIds.has(r.method);
    return {
      id: r.id,
      ...stamp,
      name: r.name || '定期支出',
      kind: 'expense',
      amount: Math.round(Number(r.amount) || 0),
      category: catId(r.cat || '住居', 'expense'),
      day: Number(r.day) || 1,
      scope: r.scope === 'personal' ? 'personal' : 'shared',
      owner: member(r.paidBy),
      paidBy: member(r.paidBy),
      split: r.scope === 'personal' ? undefined : { [ME]: fixedMe, [PARTNER]: 100 - fixedMe },
      method: isCard ? 'card' : r.accountId ? 'bank' : 'cash',
      cardId: isCard ? r.method : undefined,
      accountId: !isCard && r.accountId ? r.accountId : undefined,
      startMonth: thisMonth(),
      active: r.active !== false,
    };
  });

  const budget: Budget[] = Number(old.budget?.month) > 0 ? [{ id: 'default', ...stamp, total: Math.round(Number(old.budget!.month)), byCategory: {} }] : [];

  return { household: { ...base, categories, updatedAt: now }, tx, account, valuation, card, recurring, budget };
}

export function defaultHousehold(): Household {
  const now = Date.now();
  return {
    id: 'household',
    createdAt: now,
    updatedAt: now,
    name: 'わが家',
    members: [
      { id: ME, name: '自分' },
      { id: PARTNER, name: 'パートナー' },
    ],
    defaultSplit: { [ME]: 50, [PARTNER]: 50 },
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    learned: {},
  };
}
