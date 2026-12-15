/**
 * Supabase との接続。ライブラリは同期を使うときだけ読み込む(起動を軽くするため)。
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { EncRow, Remote } from './engine';

let clientCache: { url: string; client: SupabaseClient } | null = null;

export async function getClient(url: string, anonKey: string): Promise<SupabaseClient> {
  if (clientCache && clientCache.url === url) return clientCache.client;
  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'kb2-auth', detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 5 } },
  });
  clientCache = { url, client };
  return client;
}

export async function signIn(c: SupabaseClient, email: string, password: string): Promise<void> {
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(translate(error.message));
}

export async function signUp(c: SupabaseClient, email: string, password: string): Promise<{ needsConfirm: boolean }> {
  const { data, error } = await c.auth.signUp({ email, password });
  if (error) throw new Error(translate(error.message));
  return { needsConfirm: !data.session };
}

export async function signOut(c: SupabaseClient): Promise<void> {
  await c.auth.signOut();
}

export async function currentUser(c: SupabaseClient): Promise<{ id: string; email?: string } | null> {
  const { data } = await c.auth.getSession();
  const u = data.session?.user;
  return u ? { id: u.id, email: u.email } : null;
}

export async function createHousehold(c: SupabaseClient, inviteToken: string): Promise<string> {
  const { data, error } = await c.rpc('create_household', { p_invite_token: inviteToken });
  if (error) throw new Error(translate(error.message));
  return data as string;
}

export async function joinHousehold(c: SupabaseClient, householdId: string, inviteToken: string): Promise<void> {
  const { error } = await c.rpc('join_household', { p_household: householdId, p_invite_token: inviteToken });
  if (error) throw new Error(translate(error.message));
}

export async function rotateInvite(c: SupabaseClient, householdId: string, inviteToken: string): Promise<void> {
  const { error } = await c.rpc('rotate_invite', { p_household: householdId, p_invite_token: inviteToken });
  if (error) throw new Error(translate(error.message));
}

export async function memberCount(c: SupabaseClient, householdId: string): Promise<number> {
  const { count, error } = await c.from('members').select('user_id', { count: 'exact', head: true }).eq('household_id', householdId);
  if (error) throw new Error(translate(error.message));
  return count || 0;
}

export function supabaseRemote(c: SupabaseClient, householdId: string): Remote {
  return {
    householdId,
    async push(rows: EncRow[]) {
      const { error } = await c.from('records').upsert(
        rows.map((r) => ({ household_id: householdId, rid: r.rid, client_ts: r.client_ts, deleted: r.deleted, iv: r.iv, ct: r.ct })),
        { onConflict: 'household_id,rid' },
      );
      if (error) throw new Error(translate(error.message));
    },
    async pull(since: number, limit: number) {
      const { data, error } = await c
        .from('records')
        .select('rid,client_ts,deleted,iv,ct,rev')
        .eq('household_id', householdId)
        .gt('rev', since)
        .order('rev', { ascending: true })
        .limit(limit);
      if (error) throw new Error(translate(error.message));
      return (data || []) as EncRow[];
    },
    subscribe(onChange: () => void) {
      const ch = c
        .channel('records-' + householdId)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'records', filter: `household_id=eq.${householdId}` }, () => onChange())
        .subscribe();
      return () => {
        void c.removeChannel(ch);
      };
    },
  };
}

function translate(msg: string): string {
  if (/Invalid login credentials/i.test(msg)) return 'メールアドレスかパスワードが違います';
  if (/Email not confirmed/i.test(msg)) return 'メールアドレスの確認が済んでいません。届いたメールのリンクを開いてください';
  if (/already registered/i.test(msg)) return 'このメールアドレスは登録済みです。ログインしてください';
  if (/Password should be/i.test(msg)) return 'パスワードは8文字以上にしてください';
  if (/invalid invite/i.test(msg)) return '招待コードが正しくありません';
  if (/household is full/i.test(msg)) return 'この家計にはすでに2人が参加しています';
  if (/Failed to fetch|NetworkError/i.test(msg)) return 'サーバーに接続できません';
  return msg;
}
