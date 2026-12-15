/**
 * 端末側の暗号化。サーバーには暗号文だけを送る(エンドツーエンド暗号化)。
 * AES-GCM 256bit。各レコードの暗号文は世帯IDとレコードIDに結び付ける(付加データ)。
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64url(s: string): Uint8Array<ArrayBuffer> {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  return unb64(p + '='.repeat((4 - (p.length % 4)) % 4));
}

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const u = new Uint8Array(n);
  crypto.getRandomValues(u);
  return u;
}

export async function importKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export interface Sealed {
  iv: string;
  ct: string;
}

export async function seal(key: CryptoKey, data: unknown, aad: string): Promise<Sealed> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, enc.encode(JSON.stringify(data)));
  return { iv: b64(iv), ct: b64(ct) };
}

export async function open<T>(key: CryptoKey, s: Sealed, aad: string): Promise<T> {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv), additionalData: enc.encode(aad) }, key, unb64(s.ct));
  return JSON.parse(dec.decode(pt)) as T;
}

/** パスワードから鍵を作る(バックアップの暗号化、アプリロック) */
export async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations = 310_000): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function hashSecret(secret: string, salt: Uint8Array<ArrayBuffer>, iterations = 310_000): Promise<string> {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, 256);
  return b64(bits);
}

/** パスワード付きで暗号化した文字列(バックアップファイル用) */
export async function encryptWithPassword(password: string, text: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt);
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(text));
  return JSON.stringify({ app: 'kakeibokun', enc: 'AES-GCM/PBKDF2-SHA256', iterations: 310_000, salt: b64(salt), iv: b64(iv), ct: b64(ct) });
}

export async function decryptWithPassword(password: string, payload: { salt: string; iv: string; ct: string; iterations?: number }): Promise<string> {
  const key = await deriveKey(password, unb64(payload.salt), payload.iterations || 310_000);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(payload.iv) }, key, unb64(payload.ct));
  return dec.decode(pt);
}
