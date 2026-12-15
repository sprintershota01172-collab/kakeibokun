/** 画面の状態(どのタブ、どの月、どの切り替えか)。再読み込みしても戻れるよう sessionStorage に残す */
import { useSyncExternalStore } from 'react';
import { thisMonth } from '../domain/dates';

export type Tab = 'home' | 'ledger' | 'assets' | 'future';
export type LedgerSeg = 'list' | 'analysis' | 'budget' | 'couple';
export type AssetsSeg = 'assets' | 'cards';
export type FutureSeg = 'forecast' | 'events' | 'goals';

export interface Nav {
  tab: Tab;
  month: string;
  ledger: LedgerSeg;
  assets: AssetsSeg;
  future: FutureSeg;
  filter: 'all' | 'shared' | 'me' | 'partner' | 'card';
  focusCategory?: string;
}

const KEY = 'kb2:nav';
let nav: Nav = load();
const subs = new Set<() => void>();

function load(): Nav {
  const base: Nav = { tab: 'home', month: thisMonth(), ledger: 'list', assets: 'assets', future: 'forecast', filter: 'all' };
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) || '{}') as Partial<Nav>;
    return { ...base, ...s, month: s.month && s.month <= thisMonth() ? s.month : base.month };
  } catch {
    return base;
  }
}

export function go(patch: Partial<Nav>) {
  nav = { ...nav, ...patch };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(nav));
  } catch {
    /* 無視 */
  }
  subs.forEach((f) => f());
}

export function useNav(): Nav {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => nav,
  );
}
