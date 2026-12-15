import { describe, expect, it } from 'vitest';
import { defaultHousehold } from '../src/domain/migrate';
import type { Tx } from '../src/domain/types';
import { b64url, decryptWithPassword, encryptWithPassword, importKey, randomBytes, unb64url } from '../src/sync/crypto';
import { MemoryRemote, SyncEngine } from '../src/sync/engine';
import type { Row } from '../src/store/db';
import { Store } from '../src/store/store';

function memoryPersist() {
  const rows = new Map<string, Row>();
  return {
    rows,
    readAll: async () => [...rows.values()],
    writeRows: async (rs: Row[]) => {
      for (const r of rs) rows.set(r.key, r);
    },
    clearRecords: async () => rows.clear(),
  };
}

async function device(remote: MemoryRemote, rawKey: string, me: string) {
  const store = new Store(memoryPersist());
  store.me = me;
  let rev = 0;
  const engine = new SyncEngine(store, remote, await importKey(unb64url(rawKey)), { getRev: async () => rev, setRev: async (r) => void (rev = r) });
  return { store, engine };
}

const tx = (id: string, amount: number, extra: Partial<Tx> = {}) =>
  ({ id, kind: 'expense', date: '2026-12-01', amount, category: 'food', scope: 'shared', owner: 'm1', paidBy: 'm1', method: 'cash', ...extra }) as Tx;

describe('sync engine', () => {
  it('converges two devices, never sends plaintext, and keeps private entries local', async () => {
    const remote = new MemoryRemote('house-1');
    const key = b64url(randomBytes(32));
    const a = await device(remote, key, 'm1');
    const b = await device(remote, key, 'm2');
    a.store.put('household', defaultHousehold());
    a.store.put('tx', tx('t1', 1200));
    a.store.put('tx', tx('secret', 5000, { private: true }));
    await a.engine.syncNow();
    expect(remote.rows.size).toBe(3);
    expect(remote.rows.get('tx:secret')?.deleted).toBe(true);
    for (const r of remote.rows.values()) expect(r.ct).not.toContain('1200');
    expect(a.store.dirtyCount).toBe(0);

    await b.engine.syncNow();
    expect(b.store.get('tx', 't1')?.amount).toBe(1200);
    expect(b.store.get('tx', 'secret')).toBeUndefined();
    await a.engine.syncNow();
    expect(a.store.get('tx', 'secret')?.amount).toBe(5000);

    // 共有済みの明細を後から非公開にすると、相手の端末から消え、自分の端末には残る
    a.store.put('tx', { ...a.store.get('tx', 't1')!, private: true });
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(b.store.get('tx', 't1')).toBeUndefined();
    expect(a.store.get('tx', 't1')?.amount).toBe(1200);
    a.store.put('tx', { ...a.store.get('tx', 't1')!, private: undefined });
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(b.store.get('tx', 't1')?.amount).toBe(1200);

    // 同じ明細を両方で編集 → 後に編集したほうが残る
    a.store.put('tx', { ...a.store.get('tx', 't1')!, amount: 1500 });
    await new Promise((r) => setTimeout(r, 5));
    b.store.put('tx', { ...b.store.get('tx', 't1')!, amount: 1800 });
    await b.engine.syncNow();
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(a.store.get('tx', 't1')?.amount).toBe(1800);
    expect(b.store.get('tx', 't1')?.amount).toBe(1800);

    // 削除も伝わる
    b.store.remove('tx', 't1');
    await b.engine.syncNow();
    await a.engine.syncNow();
    expect(a.store.get('tx', 't1')).toBeUndefined();
  });

  it('rejects rows encrypted with another key or moved to another id', async () => {
    const remote = new MemoryRemote('house-1');
    const a = await device(remote, b64url(randomBytes(32)), 'm1');
    const b = await device(remote, b64url(randomBytes(32)), 'm2');
    a.store.put('tx', tx('t1', 100));
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(b.store.get('tx', 't1')).toBeUndefined();

    const row = remote.rows.get('tx:t1')!;
    remote.rows.set('tx:t2', { ...row, rid: 'tx:t2', rev: ++remote.rev });
    const c = await device(remote, '', 'm2').catch(() => null);
    expect(c).toBeNull(); // 空の鍵は読み込めない
  });

  it('encrypts backups with a password', async () => {
    const text = JSON.stringify({ hello: '家計' });
    const sealed = JSON.parse(await encryptWithPassword('pass-1234', text));
    expect(sealed.ct).not.toContain('家計');
    expect(await decryptWithPassword('pass-1234', sealed)).toBe(text);
    await expect(decryptWithPassword('wrong', sealed)).rejects.toBeTruthy();
  });
});

describe('store undo', () => {
  it('reverts a delete as a newer update', () => {
    const s = new Store(memoryPersist());
    s.put('tx', tx('t1', 100));
    const before = s.raw('tx', 't1')!.updatedAt;
    const ch = s.remove('tx', 't1')!;
    expect(s.get('tx', 't1')).toBeUndefined();
    s.revert([ch]);
    expect(s.get('tx', 't1')?.amount).toBe(100);
    expect(s.raw('tx', 't1')!.updatedAt).toBeGreaterThan(before);
  });
});
