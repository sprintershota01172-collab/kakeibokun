/**
 * 端末内のデータストア。すべての変更はここを通り、
 * 1) メモリに即時反映 → 2) IndexedDB に保存 → 3) 同期エンジンへ通知 の順に進む。
 */
import type { Base, CollectionName, Collections, Household, PlanAssumptions } from '../domain/types';
import { COLLECTIONS } from '../domain/types';
import type { Row } from './db';

export interface Persistence {
  readAll(): Promise<Row[]>;
  writeRows(rows: Row[]): Promise<void>;
  clearRecords(): Promise<void>;
}

type Maps = { [K in CollectionName]: Map<string, Collections[K]> };
type Lists = { [K in CollectionName]: Collections[K][] };

export type Change = { col: CollectionName; before: Base | undefined; after: Base };

export class Store {
  private maps: Maps;
  private dirty = new Set<string>();
  private pending = new Map<string, Row>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private lists: Partial<Lists> = {};
  version = 0;
  me = 'm1';
  /** 同期エンジンが変更を知るためのフック */
  onLocalChange: (() => void) | null = null;
  onSaveError: ((e: unknown) => void) | null = null;

  constructor(private persist: Persistence) {
    this.maps = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()])) as unknown as Maps;
  }

  async load(): Promise<void> {
    const rows = await this.persist.readAll();
    for (const r of rows) {
      const col = r.col as CollectionName;
      if (!this.maps[col]) continue;
      (this.maps[col] as Map<string, Base>).set(r.id, r.data as Base);
      if (r.dirty) this.dirty.add(r.key);
    }
    this.bump();
  }

  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => {
      this.listeners.delete(f);
    };
  };

  getVersion = () => this.version;

  private bump() {
    this.version++;
    this.lists = {};
    this.listeners.forEach((f) => f());
  }

  /** 削除済みを除いた一覧(同じ版の間は同じ配列を返す) */
  list<K extends CollectionName>(col: K): Collections[K][] {
    const hit = this.lists[col];
    if (hit) return hit as Collections[K][];
    const arr = [...this.maps[col].values()].filter((r) => !r.deleted) as Collections[K][];
    (this.lists as Record<string, unknown>)[col] = arr;
    return arr;
  }

  get<K extends CollectionName>(col: K, id: string): Collections[K] | undefined {
    const r = this.maps[col].get(id);
    return r && !r.deleted ? r : undefined;
  }

  /** 削除済みも含めて存在するか */
  has(col: CollectionName, id: string): boolean {
    return this.maps[col].has(id);
  }

  raw<K extends CollectionName>(col: K, id: string): Collections[K] | undefined {
    return this.maps[col].get(id);
  }

  allRaw(): { col: CollectionName; rec: Base }[] {
    const out: { col: CollectionName; rec: Base }[] = [];
    for (const col of COLLECTIONS) for (const rec of this.maps[col].values()) out.push({ col, rec });
    return out;
  }

  get household(): Household {
    return this.maps.household.get('household')!;
  }

  get plan(): PlanAssumptions {
    return this.maps.plan.get('plan')!;
  }

  /**
   * 作成・更新。updatedAt は必ず前の値より大きくする(時計が戻っても同期で負けないように)。
   * 戻り値の changes は「元に戻す」に使う。
   */
  put<K extends CollectionName>(col: K, rec: Omit<Collections[K], 'createdAt' | 'updatedAt'> & Partial<Base>): Change {
    const map = this.maps[col] as Map<string, Base>;
    const before = map.get(rec.id);
    const now = Date.now();
    const updatedAt = Math.max(now, (before?.updatedAt || 0) + 1);
    const after = { ...rec, createdAt: before?.createdAt || rec.createdAt || now, updatedAt, by: this.me } as Base;
    map.set(after.id, after);
    this.markDirty(col, after);
    this.bump();
    this.onLocalChange?.();
    return { col, before, after };
  }

  putMany(items: { col: CollectionName; rec: Base | (Omit<Base, 'createdAt' | 'updatedAt'> & Record<string, unknown>) }[]): Change[] {
    const changes: Change[] = [];
    const now = Date.now();
    for (const { col, rec } of items) {
      const map = this.maps[col] as Map<string, Base>;
      const before = map.get(rec.id);
      const after = { ...rec, createdAt: before?.createdAt || (rec as Base).createdAt || now, updatedAt: Math.max(now, (before?.updatedAt || 0) + 1), by: this.me } as Base;
      map.set(after.id, after);
      this.markDirty(col, after);
      changes.push({ col, before, after });
    }
    if (items.length) {
      this.bump();
      this.onLocalChange?.();
    }
    return changes;
  }

  remove(col: CollectionName, id: string): Change | null {
    const cur = this.maps[col].get(id) as Base | undefined;
    if (!cur || cur.deleted) return null;
    return this.put(col, { ...(cur as Collections[typeof col]), deleted: true } as never);
  }

  /** 変更を取り消す(前の状態を新しい更新として書く。同期先にも伝わる) */
  revert(changes: Change[]): void {
    const items = changes
      .slice()
      .reverse()
      .map(({ col, before, after }) => ({ col, rec: before ? { ...before } : { ...after, deleted: true } }));
    this.putMany(items as never);
  }

  private markDirty(col: CollectionName, rec: Base) {
    const key = `${col}:${rec.id}`;
    this.dirty.add(key);
    this.pending.set(key, { key, col, id: rec.id, data: rec, dirty: 1 });
    this.scheduleFlush();
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => void this.flush(), 0);
  }

  async flush(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.pending.size) return;
    const rows = [...this.pending.values()];
    this.pending.clear();
    try {
      await this.persist.writeRows(rows);
    } catch (e) {
      for (const r of rows) if (!this.pending.has(r.key)) this.pending.set(r.key, r);
      this.onSaveError?.(e);
    }
  }

  /* ───── 同期用 ───── */

  dirtyRecords(): { col: CollectionName; rec: Base }[] {
    const out: { col: CollectionName; rec: Base }[] = [];
    for (const key of this.dirty) {
      const i = key.indexOf(':');
      const col = key.slice(0, i) as CollectionName;
      const rec = this.maps[col]?.get(key.slice(i + 1)) as Base | undefined;
      if (rec) out.push({ col, rec });
    }
    return out;
  }

  /** 送信済みにする。送信中に再び変更されたものは未送信のまま残す */
  markClean(sent: { col: CollectionName; rec: Base }[]): void {
    const rows: Row[] = [];
    for (const { col, rec } of sent) {
      const key = `${col}:${rec.id}`;
      const cur = this.maps[col].get(rec.id) as Base | undefined;
      if (cur && cur.updatedAt === rec.updatedAt) {
        this.dirty.delete(key);
        if (!this.pending.has(key)) rows.push({ key, col, id: rec.id, data: cur, dirty: 0 });
      }
    }
    void this.persist.writeRows(rows).catch((e) => this.onSaveError?.(e));
  }

  /**
   * 相手の端末からの変更を取り込む。新しいほうが勝つ。同時刻なら by の文字列順で決める(両端末で同じ結果)。
   * force=true は参加直後など、相手の内容で必ず上書きしたいとき。
   */
  applyRemote(items: { col: CollectionName; rec: Base }[], force = false): number {
    const rows: Row[] = [];
    let applied = 0;
    for (const { col, rec } of items) {
      const map = this.maps[col] as Map<string, Base> | undefined;
      if (!map) continue;
      const cur = map.get(rec.id);
      const newer = !cur || rec.updatedAt > cur.updatedAt || (rec.updatedAt === cur.updatedAt && (rec.by || '') > (cur.by || ''));
      if (!force && !newer) continue;
      map.set(rec.id, rec);
      const key = `${col}:${rec.id}`;
      this.dirty.delete(key);
      this.pending.delete(key);
      rows.push({ key, col, id: rec.id, data: rec, dirty: 0 });
      applied++;
    }
    if (applied) {
      void this.persist.writeRows(rows).catch((e) => this.onSaveError?.(e));
      this.bump();
    }
    return applied;
  }

  async replaceAll(items: { col: CollectionName; rec: Base }[], markDirty: boolean): Promise<void> {
    await this.flush();
    await this.persist.clearRecords();
    for (const col of COLLECTIONS) this.maps[col].clear();
    this.dirty.clear();
    const rows: Row[] = [];
    for (const { col, rec } of items) {
      if (!this.maps[col]) continue;
      (this.maps[col] as Map<string, Base>).set(rec.id, rec);
      const key = `${col}:${rec.id}`;
      if (markDirty) this.dirty.add(key);
      rows.push({ key, col, id: rec.id, data: rec, dirty: markDirty ? 1 : 0 });
    }
    await this.persist.writeRows(rows);
    this.bump();
    if (markDirty) this.onLocalChange?.();
  }

  get dirtyCount(): number {
    return this.dirty.size;
  }
}
