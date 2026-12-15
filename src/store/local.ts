/** 端末ごとの設定(同期しない)。localStorage に保存する */
import type { MemberId, PayMethod, Scope, TxKind } from '../domain/types';

export interface LastEntry {
  kind: TxKind;
  category: string;
  method: PayMethod;
  accountId?: string;
  cardId?: string;
  scope: Scope;
  paidBy: MemberId;
  memo?: string;
  amount?: number;
  fromAccountId?: string;
  toAccountId?: string;
}

export interface SyncConfig {
  url: string;
  anonKey: string;
  householdId?: string;
  email?: string;
}

export interface LocalPrefs {
  me: MemberId;
  theme: 'system' | 'light' | 'dark';
  last?: LastEntry;
  draft?: { at: number; value: unknown };
  lock?: { hash: string; salt: string; iterations: number; length: number };
  sync?: SyncConfig;
  legacyMigrated?: boolean;
  homeChart?: number;
  lastBackupAt?: number;
}

const KEY = 'kb2:local';

let cache: LocalPrefs | null = null;
const listeners = new Set<() => void>();

export function getLocal(): LocalPrefs {
  if (cache) return cache;
  try {
    cache = { me: 'm1', theme: 'system', ...(JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<LocalPrefs>) };
  } catch {
    cache = { me: 'm1', theme: 'system' };
  }
  return cache;
}

export function setLocal(patch: Partial<LocalPrefs>): void {
  cache = { ...getLocal(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* 容量不足などは無視(同じ内容はメモリ上に残る) */
  }
  listeners.forEach((f) => f());
}

export function subscribeLocal(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
