/**
 * 同期エンジン。サーバーの種類に依存しない部分。
 * - 送信: 未送信のレコードを暗号化して送る(非公開の明細は送らない)
 * - 受信: サーバーの連番(rev)より新しい行を受け取り、復号して取り込む
 * 競合はレコード単位の最終更新優先。サーバー側でも古い更新では上書きしない。
 */
import type { Base, CollectionName } from '../domain/types';
import { COLLECTIONS } from '../domain/types';
import type { Store } from '../store/store';
import { open, seal } from './crypto';

export interface EncRow {
  rid: string; // `${col}:${id}`
  client_ts: number;
  deleted: boolean;
  iv: string;
  ct: string;
  rev?: number;
}

export interface Remote {
  householdId: string;
  push(rows: EncRow[]): Promise<void>;
  pull(sinceRev: number, limit: number): Promise<EncRow[]>;
  subscribe(onChange: () => void): () => void;
}

export type SyncStatus =
  | { state: 'off' }
  | { state: 'idle'; at: number }
  | { state: 'syncing' }
  | { state: 'offline'; pending: number }
  | { state: 'error'; message: string; pending: number };

export interface CursorStore {
  getRev(): Promise<number>;
  setRev(rev: number): Promise<void>;
}

const BATCH = 200;

export class SyncEngine {
  status: SyncStatus = { state: 'idle', at: 0 };
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsub: (() => void) | null = null;
  onStatus: ((s: SyncStatus) => void) | null = null;

  constructor(
    private store: Store,
    private remote: Remote,
    private key: CryptoKey,
    private cursor: CursorStore,
  ) {}

  private aad(rid: string) {
    return `${this.remote.householdId}|${rid}`;
  }

  private set(s: SyncStatus) {
    this.status = s;
    this.onStatus?.(s);
  }

  start(): void {
    this.store.onLocalChange = () => this.schedule(800);
    this.unsub = this.remote.subscribe(() => this.schedule(300));
    void this.syncNow();
  }

  stop(): void {
    this.store.onLocalChange = null;
    this.unsub?.();
    this.unsub = null;
    if (this.timer) clearTimeout(this.timer);
  }

  schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.syncNow(), ms);
  }

  /** 同時に1回だけ走らせる。走っている間に呼ばれたら、終わった後にもう1回 */
  syncNow(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.once();
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async once(): Promise<void> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.set({ state: 'offline', pending: this.store.dirtyCount });
      return;
    }
    this.set({ state: 'syncing' });
    try {
      await this.pullAll();
      await this.pushAll();
      this.set({ state: 'idle', at: Date.now() });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.set({ state: 'error', message, pending: this.store.dirtyCount });
    }
  }

  async pullAll(force = false): Promise<number> {
    let rev = await this.cursor.getRev();
    let total = 0;
    for (;;) {
      const rows = await this.remote.pull(rev, BATCH);
      if (!rows.length) break;
      const items: { col: CollectionName; rec: Base }[] = [];
      for (const r of rows) {
        rev = Math.max(rev, r.rev || 0);
        const i = r.rid.indexOf(':');
        const col = r.rid.slice(0, i) as CollectionName;
        if (!COLLECTIONS.includes(col)) continue;
        // この端末で非公開にした明細は、サーバー側の削除の印で消さない
        const mine = this.store.raw(col, r.rid.slice(i + 1)) as { private?: boolean } | undefined;
        if (mine?.private) continue;
        try {
          const rec = await open<Base>(this.key, { iv: r.iv, ct: r.ct }, this.aad(r.rid));
          if (rec.id !== r.rid.slice(i + 1)) continue; // 改ざんの疑い
          items.push({ col, rec });
        } catch {
          // 復号できない行(鍵の違う端末が書いたもの)は無視する
        }
      }
      total += this.store.applyRemote(items, force);
      await this.cursor.setRev(rev);
      if (rows.length < BATCH) break;
    }
    return total;
  }

  async pushAll(): Promise<number> {
    let sent = 0;
    for (;;) {
      const dirty = this.store.dirtyRecords();
      if (!dirty.length) break;
      const batch = dirty.slice(0, BATCH);
      // 非公開の明細は中身を送らない。共有中に非公開へ変えたときのため、相手の端末から消す「削除の印」だけ送る
      const toSend = batch.map((x) =>
        x.col === 'tx' && (x.rec as { private?: boolean }).private
          ? { col: x.col, rec: { id: x.rec.id, createdAt: x.rec.createdAt, updatedAt: x.rec.updatedAt, by: x.rec.by, deleted: true } as Base }
          : x,
      );
      if (toSend.length) {
        const rows: EncRow[] = [];
        for (const { col, rec } of toSend) {
          const rid = `${col}:${rec.id}`;
          const s = await seal(this.key, rec, this.aad(rid));
          rows.push({ rid, client_ts: rec.updatedAt, deleted: !!rec.deleted, iv: s.iv, ct: s.ct });
        }
        await this.remote.push(rows);
        sent += rows.length;
      }
      this.store.markClean(batch);
      if (dirty.length <= BATCH) break;
    }
    return sent;
  }
}

/** テストと開発用: メモリ上のサーバー(サーバー側の「古い更新では上書きしない」規則も再現) */
export class MemoryRemote implements Remote {
  rows = new Map<string, EncRow>();
  rev = 0;
  private subs = new Set<() => void>();
  constructor(public householdId: string) {}
  async push(rows: EncRow[]) {
    for (const r of rows) {
      const cur = this.rows.get(r.rid);
      if (cur && cur.client_ts > r.client_ts) continue;
      this.rows.set(r.rid, { ...r, rev: ++this.rev });
    }
    this.subs.forEach((f) => f());
  }
  async pull(since: number, limit: number) {
    return [...this.rows.values()].filter((r) => (r.rev || 0) > since).sort((a, b) => a.rev! - b.rev!).slice(0, limit);
  }
  subscribe(f: () => void) {
    this.subs.add(f);
    return () => {
      this.subs.delete(f);
    };
  }
}
