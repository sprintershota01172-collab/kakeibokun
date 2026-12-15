/**
 * 夫婦の同期の設定と状態。画面から使う窓口。
 */
import { useSyncExternalStore } from 'react';
import { kvGet, kvSet } from '../store/db';
import { getLocal, setLocal } from '../store/local';
import { snapshot, store } from '../store/app';
import { b64url, importKey, randomBytes, unb64url } from './crypto';
import { SyncEngine, type SyncStatus } from './engine';
import * as sb from './supabase';

let engine: SyncEngine | null = null;
let status: SyncStatus = { state: 'off' };
const subs = new Set<() => void>();

function setStatus(s: SyncStatus) {
  status = s;
  subs.forEach((f) => f());
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => status,
  );
}

const KEY_KV = 'sync:key';
const REV_KV = 'sync:rev';
const TOKEN_KV = 'sync:invite';

export interface InvitePayload {
  u: string; // Supabase URL
  a: string; // 公開キー(anon key)
  h: string; // 世帯ID
  t: string; // 参加用トークン
  k: string; // 世帯の暗号鍵
}

export function encodeInvite(p: InvitePayload): string {
  return 'KB1.' + b64url(new TextEncoder().encode(JSON.stringify(p)));
}

export function decodeInvite(code: string): InvitePayload {
  const c = code.trim().replace(/\s+/g, '');
  if (!c.startsWith('KB1.')) throw new Error('招待コードの形式が正しくありません');
  try {
    const p = JSON.parse(new TextDecoder().decode(unb64url(c.slice(4)))) as InvitePayload;
    if (!p.u || !p.a || !p.h || !p.t || !p.k) throw new Error();
    return p;
  } catch {
    throw new Error('招待コードが読み取れません。全体をコピーしたか確認してください');
  }
}

async function client() {
  const cfg = getLocal().sync;
  if (!cfg) throw new Error('同期が設定されていません');
  return sb.getClient(cfg.url, cfg.anonKey);
}

/** 起動時: 設定済みなら同期を始める */
export async function startSyncIfConfigured(): Promise<void> {
  const cfg = getLocal().sync;
  if (!cfg?.householdId) {
    setStatus({ state: 'off' });
    return;
  }
  const raw = await kvGet<string>(KEY_KV);
  if (!raw) {
    setStatus({ state: 'error', message: 'この端末に暗号鍵がありません。招待コードで参加し直してください', pending: store.dirtyCount });
    return;
  }
  try {
    const c = await client();
    const user = await sb.currentUser(c);
    if (!user) {
      setStatus({ state: 'error', message: 'ログインが必要です', pending: store.dirtyCount });
      return;
    }
    await run(c, cfg.householdId, raw);
  } catch (e) {
    setStatus({ state: 'error', message: e instanceof Error ? e.message : String(e), pending: store.dirtyCount });
  }
}

async function run(c: Awaited<ReturnType<typeof client>>, householdId: string, rawKey: string) {
  engine?.stop();
  const key = await importKey(unb64url(rawKey));
  engine = new SyncEngine(store, sb.supabaseRemote(c, householdId), key, {
    getRev: async () => (await kvGet<number>(REV_KV)) || 0,
    setRev: (rev) => kvSet(REV_KV, rev),
  });
  engine.onStatus = setStatus;
  engine.start();
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => engine?.schedule(200));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') engine?.schedule(200);
    });
  }
}

export function syncNow(): void {
  void engine?.syncNow();
}

export async function saveServer(url: string, anonKey: string): Promise<void> {
  const u = url.trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(u) && !/^https:\/\//.test(u)) throw new Error('URLは https:// から始めてください');
  if (anonKey.trim().length < 20) throw new Error('公開キー(anon key)を確認してください');
  setLocal({ sync: { ...getLocal().sync, url: u, anonKey: anonKey.trim() } });
}

export async function authenticate(email: string, password: string, mode: 'signin' | 'signup'): Promise<{ needsConfirm: boolean }> {
  const c = await client();
  if (mode === 'signup') {
    const r = await sb.signUp(c, email, password);
    setLocal({ sync: { ...getLocal().sync!, email } });
    return r;
  }
  await sb.signIn(c, email, password);
  setLocal({ sync: { ...getLocal().sync!, email } });
  return { needsConfirm: false };
}

export async function currentUser() {
  if (!getLocal().sync) return null;
  try {
    return await sb.currentUser(await client());
  } catch {
    return null;
  }
}

/** 世帯を作り、この端末のデータを暗号化して送る。戻り値は招待コード */
export async function createHousehold(): Promise<string> {
  const c = await client();
  const token = b64url(randomBytes(24));
  const key = b64url(randomBytes(32));
  const id = await sb.createHousehold(c, token);
  await kvSet(KEY_KV, key);
  await kvSet(TOKEN_KV, token);
  await kvSet(REV_KV, 0);
  setLocal({ sync: { ...getLocal().sync!, householdId: id }, me: store.household.members[0].id });
  // 既存のデータをすべて送信対象にする
  await store.replaceAll(store.allRaw(), true);
  await run(c, id, key);
  return inviteCode();
}

export async function inviteCode(): Promise<string> {
  const cfg = getLocal().sync;
  const key = await kvGet<string>(KEY_KV);
  const token = await kvGet<string>(TOKEN_KV);
  if (!cfg?.householdId || !key || !token) throw new Error('招待コードを作れません。世帯の作成者の端末で開いてください');
  return encodeInvite({ u: cfg.url, a: cfg.anonKey, h: cfg.householdId, t: token, k: key });
}

/** 招待コードを作り直す(古いコードでは参加できなくなる) */
export async function rotateInvite(): Promise<string> {
  const cfg = getLocal().sync;
  if (!cfg?.householdId) throw new Error('同期が設定されていません');
  const token = b64url(randomBytes(24));
  await sb.rotateInvite(await client(), cfg.householdId, token);
  await kvSet(TOKEN_KV, token);
  return inviteCode();
}

/** 招待コードのサーバー情報を設定する(参加の1段目) */
export function prepareJoin(code: string): InvitePayload {
  const p = decodeInvite(code);
  setLocal({ sync: { ...getLocal().sync, url: p.u, anonKey: p.a } });
  return p;
}

/**
 * 参加する(2段目、ログイン後)。この端末のデータは端末内にバックアップしてから、
 * 相手の家計で置き換える。
 */
export async function joinHousehold(code: string): Promise<void> {
  const p = decodeInvite(code);
  const c = await client();
  await sb.joinHousehold(c, p.h, p.t);
  await snapshot('before-join');
  await kvSet(KEY_KV, p.k);
  await kvSet(TOKEN_KV, p.t);
  await kvSet(REV_KV, 0);
  const partner = store.household.members[1]?.id || 'm2';
  setLocal({ sync: { ...getLocal().sync!, householdId: p.h }, me: partner });
  store.me = partner;
  await store.replaceAll([], false);
  const key = await importKey(unb64url(p.k));
  const tmp = new SyncEngine(store, sb.supabaseRemote(c, p.h), key, {
    getRev: async () => (await kvGet<number>(REV_KV)) || 0,
    setRev: (rev) => kvSet(REV_KV, rev),
  });
  const n = await tmp.pullAll(true);
  if (!n) throw new Error('相手のデータを受け取れませんでした。相手の端末で同期が終わっているか確認してください');
  await run(c, p.h, p.k);
}

/** この端末の同期をやめる(データは端末に残る) */
export async function leaveSync(): Promise<void> {
  engine?.stop();
  engine = null;
  try {
    await sb.signOut(await client());
  } catch {
    /* オフラインでも続ける */
  }
  await kvSet(KEY_KV, undefined);
  await kvSet(TOKEN_KV, undefined);
  await kvSet(REV_KV, undefined);
  setLocal({ sync: undefined });
  setStatus({ state: 'off' });
}
