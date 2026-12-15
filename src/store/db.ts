/** IndexedDB の薄いラッパー。端末内の保存先 */

const DB_NAME = 'kakeibokun';
const DB_VERSION = 1;

export interface Row {
  key: string; // `${col}:${id}`
  col: string;
  id: string;
  data: unknown;
  /** 未送信の変更があるか(1/0) */
  dirty: number;
}

let dbp: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('records')) db.createObjectStore('records', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('backups')) db.createObjectStore('backups', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('データベースが他のタブで使用中です'));
  });
  return dbp;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('保存が中断されました'));
  });
}

export async function readAll(): Promise<Row[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction('records').objectStore('records').getAll();
    req.onsuccess = () => resolve(req.result as Row[]);
    req.onerror = () => reject(req.error);
  });
}

export async function writeRows(rows: Row[]): Promise<void> {
  if (!rows.length) return;
  const db = await openDB();
  const tx = db.transaction('records', 'readwrite');
  const st = tx.objectStore('records');
  for (const r of rows) st.put(r);
  await done(tx);
}

export async function clearRecords(): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('records', 'readwrite');
  tx.objectStore('records').clear();
  await done(tx);
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction('kv').objectStore('kv').get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readwrite');
  if (value === undefined) tx.objectStore('kv').delete(key);
  else tx.objectStore('kv').put(value, key);
  await done(tx);
}

export interface BackupEntry {
  id: string; // 'YYYY-MM-DD' または 'before-...'
  at: number;
  count: number;
  json: string;
}

export async function listBackups(): Promise<BackupEntry[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction('backups').objectStore('backups').getAll();
    req.onsuccess = () => resolve((req.result as BackupEntry[]).sort((a, b) => b.at - a.at));
    req.onerror = () => reject(req.error);
  });
}

export async function putBackup(b: BackupEntry, keep = 10): Promise<void> {
  const db = await openDB();
  const all = await listBackups();
  const tx = db.transaction('backups', 'readwrite');
  const st = tx.objectStore('backups');
  st.put(b);
  const rest = all.filter((x) => x.id !== b.id);
  for (const old of rest.slice(keep - 1)) st.delete(old.id);
  await done(tx);
}

/** ブラウザに保存領域を消さないよう依頼する(iPhoneのホーム画面追加時に有効) */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (navigator.storage?.persisted && (await navigator.storage.persisted())) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
