/**
 * アプリ全体の状態と操作。画面はこのファイルの関数とフックだけを使う。
 */
import { useMemo, useSyncExternalStore } from 'react';
import { defaultHousehold, LEGACY_KEY, migrateLegacy } from '../domain/migrate';
import { dueRecurring } from '../domain/recurring';
import { defaultPlan } from '../domain/simulation';
import { addMonths, thisMonth, today } from '../domain/dates';
import type { Data } from '../domain/ledger';
import type { Base, CollectionName, Collections, Household, LifeEvent, PlanAssumptions, Recurring } from '../domain/types';
import { clearRecords, kvGet, kvSet, listBackups, putBackup, readAll, requestPersistence, writeRows } from './db';
import { getLocal, setLocal, subscribeLocal } from './local';
import { Store, type Change } from './store';

export const store = new Store({ readAll, writeRows, clearRecords });

export interface AppData extends Data {
  recurring: Recurring[];
  event: LifeEvent[];
  plan: PlanAssumptions;
}

/* ───────── 起動 ───────── */

export async function boot(): Promise<void> {
  store.me = getLocal().me;
  await store.load();
  if (!store.raw('household', 'household')) {
    const base = defaultHousehold();
    let migrated = false;
    if (!getLocal().legacyMigrated) {
      try {
        const raw = localStorage.getItem(LEGACY_KEY);
        const m = raw ? migrateLegacy(JSON.parse(raw), base) : null;
        if (m) {
          store.putMany([
            { col: 'household', rec: m.household },
            ...m.tx.map((rec) => ({ col: 'tx' as const, rec })),
            ...m.account.map((rec) => ({ col: 'account' as const, rec })),
            ...m.valuation.map((rec) => ({ col: 'valuation' as const, rec })),
            ...m.card.map((rec) => ({ col: 'card' as const, rec })),
            ...m.recurring.map((rec) => ({ col: 'recurring' as const, rec })),
            ...m.budget.map((rec) => ({ col: 'budget' as const, rec })),
          ]);
          migrated = true;
        }
      } catch {
        /* 読めない古いデータは無視(元のデータは残る) */
      }
      setLocal({ legacyMigrated: true });
    }
    if (!migrated) store.put('household', base);
  }
  if (!store.raw('plan', 'plan')) store.put('plan', defaultPlan(store.household.members));
  runRecurring();
  void autoBackup();
  void requestPersistence();
  cleanupLegacyCaches();
}

/** 支払日を過ぎた定期支出・収入を明細にする */
export function runRecurring(): number {
  const due = dueRecurring(store.list('recurring'), (id) => store.has('tx', id) || store.has('tx', legacyRecId(id)));
  if (due.length) store.putMany(due.map((rec) => ({ col: 'tx' as const, rec: rec as never })));
  return due.length;
}

function legacyRecId(id: string): string {
  const m = id.match(/^rec_(.+)_(\d{4}-\d{2})$/);
  return m ? `repeat:${m[1]}:${m[2]}` : id;
}

function cleanupLegacyCaches() {
  if (typeof caches === 'undefined') return;
  void caches.keys().then((keys) => keys.filter((k) => /^kakeibokun-v\d+$/.test(k)).forEach((k) => void caches.delete(k)));
}

/* ───────── 読み取り ───────── */

export function useVersion(): number {
  return useSyncExternalStore(store.subscribe, store.getVersion);
}

export function useData(): AppData {
  const v = useVersion();
  return useMemo(
    () => ({
      tx: store.list('tx'),
      account: store.list('account').slice().sort((a, b) => a.sort - b.sort),
      valuation: store.list('valuation'),
      card: store.list('card').slice().sort((a, b) => a.sort - b.sort),
      statement: store.list('statement'),
      budget: store.list('budget'),
      goal: store.list('goal').slice().sort((a, b) => a.sort - b.sort),
      goalTx: store.list('goalTx'),
      settlement: store.list('settlement'),
      recurring: store.list('recurring'),
      event: store.list('event').slice().sort((a, b) => a.start.localeCompare(b.start)),
      household: store.household,
      plan: store.plan,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [v],
  );
}

export function useLocal() {
  return useSyncExternalStore(subscribeLocal, getLocal);
}

export function memberName(h: Household, id: string | undefined): string {
  if (id === 'shared') return '共通';
  return h.members.find((m) => m.id === id)?.name || '—';
}

export function partnerOf(h: Household, me: string): string {
  return h.members.find((m) => m.id !== me)?.id || 'm2';
}

/* ───────── 書き込み ───────── */

export function uid(): string {
  return crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
}

export function save<K extends CollectionName>(col: K, rec: Omit<Collections[K], 'createdAt' | 'updatedAt'> & Partial<Base>): Change {
  return store.put(col, rec as never);
}

export function remove(col: CollectionName, id: string): Change | null {
  return store.remove(col, id);
}

export function undo(changes: (Change | null)[]): void {
  store.revert(changes.filter(Boolean) as Change[]);
}

export function updateHousehold(patch: Partial<Household>): Change {
  return store.put('household', { ...store.household, ...patch });
}

export function updatePlan(patch: Partial<PlanAssumptions>): Change {
  return store.put('plan', { ...store.plan, ...patch });
}

/* ───────── バックアップ ───────── */

export interface BackupFile {
  app: 'kakeibokun';
  format: 2;
  exportedAt: string;
  records: { col: CollectionName; rec: Base }[];
}

export function exportBackup(): BackupFile {
  return { app: 'kakeibokun', format: 2, exportedAt: new Date().toISOString(), records: store.allRaw() };
}

export function isBackup(x: unknown): x is BackupFile {
  return !!x && typeof x === 'object' && (x as BackupFile).app === 'kakeibokun' && Array.isArray((x as BackupFile).records);
}

/** バックアップから復元する。現在のデータは復元前に端末内へ保存しておく */
export async function restoreBackup(b: BackupFile): Promise<void> {
  await snapshot('before-restore');
  const now = Date.now();
  const keep = new Set(b.records.map((r) => `${r.col}:${r.rec.id}`));
  const items = b.records.map(({ col, rec }) => ({ col, rec: { ...rec, updatedAt: now } }));
  // 復元に含まれないレコードは削除として同期先にも伝える
  for (const { col, rec } of store.allRaw()) {
    if (!keep.has(`${col}:${rec.id}`)) items.push({ col, rec: { ...rec, deleted: true, updatedAt: now } });
  }
  await store.replaceAll(items, true);
}

export async function snapshot(id: string): Promise<void> {
  const json = JSON.stringify(exportBackup());
  await putBackup({ id, at: Date.now(), count: store.allRaw().length, json });
}

/** 1日1回、端末内に自動バックアップ(最新10件を保持) */
export async function autoBackup(): Promise<void> {
  const id = today();
  const list = await listBackups().catch(() => []);
  if (list.some((b) => b.id === id)) return;
  if (store.list('tx').length === 0 && store.list('account').length === 0) return;
  await snapshot(id).catch(() => undefined);
}

export { listBackups, kvGet, kvSet };

/* ───────── 画面横断の小物 ───────── */

export function defaultBudgetMonth(): string {
  return thisMonth();
}

export function monthsBack(n: number): string {
  return addMonths(thisMonth(), -n);
}
