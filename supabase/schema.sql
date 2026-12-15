-- カケイボくん 同期用スキーマ(Supabase の SQL Editor で一度だけ実行する)
-- サーバーには暗号文しか保存されない。復号の鍵は夫婦の端末にだけある。

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  invite_hash text not null,
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'partner')),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);

create sequence if not exists public.records_rev;

create table if not exists public.records (
  household_id uuid not null references public.households(id) on delete cascade,
  rid text not null,
  client_ts bigint not null,
  deleted boolean not null default false,
  iv text not null,
  ct text not null,
  author uuid not null default auth.uid(),
  rev bigint not null default nextval('public.records_rev'),
  primary key (household_id, rid)
);
create index if not exists records_rev_idx on public.records (household_id, rev);

-- 古い更新で新しい内容を上書きしない。書き込みごとに連番を進める
create or replace function public.records_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and old.client_ts > new.client_ts then
    return null;
  end if;
  new.rev := nextval('public.records_rev');
  new.author := auth.uid();
  return new;
end $$;

drop trigger if exists records_guard on public.records;
create trigger records_guard before insert or update on public.records
for each row execute function public.records_guard();

create or replace function public.is_member(h uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where household_id = h and user_id = auth.uid());
$$;

alter table public.households enable row level security;
alter table public.members enable row level security;
alter table public.records enable row level security;

drop policy if exists households_read on public.households;
create policy households_read on public.households for select using (public.is_member(id));

drop policy if exists members_read on public.members;
create policy members_read on public.members for select using (public.is_member(household_id));

drop policy if exists records_read on public.records;
create policy records_read on public.records for select using (public.is_member(household_id));
drop policy if exists records_insert on public.records;
create policy records_insert on public.records for insert with check (public.is_member(household_id));
drop policy if exists records_update on public.records;
create policy records_update on public.records for update using (public.is_member(household_id)) with check (public.is_member(household_id));
-- 削除は行わない(削除フラグ付きの暗号文として同期する)

-- 世帯を作る。招待トークンはハッシュだけを保存する
create or replace function public.create_household(p_invite_token text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare h uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into public.households (invite_hash, created_by)
    values (encode(extensions.digest(p_invite_token, 'sha256'), 'hex'), auth.uid())
    returning id into h;
  insert into public.members (household_id, user_id, role) values (h, auth.uid(), 'owner');
  return h;
end $$;

-- 招待コードで参加する(2人まで)
create or replace function public.join_household(p_household uuid, p_invite_token text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare ok boolean; n int;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select invite_hash = encode(extensions.digest(p_invite_token, 'sha256'), 'hex') into ok
    from public.households where id = p_household;
  if not coalesce(ok, false) then raise exception 'invalid invite'; end if;
  if exists (select 1 from public.members where household_id = p_household and user_id = auth.uid()) then
    return true;
  end if;
  select count(*) into n from public.members where household_id = p_household;
  if n >= 2 then raise exception 'household is full'; end if;
  insert into public.members (household_id, user_id, role) values (p_household, auth.uid(), 'partner');
  return true;
end $$;

-- 招待トークンを作り直す(コードが漏れたとき)
create or replace function public.rotate_invite(p_household uuid, p_invite_token text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_member(p_household) then raise exception 'forbidden'; end if;
  update public.households set invite_hash = encode(extensions.digest(p_invite_token, 'sha256'), 'hex') where id = p_household;
  return true;
end $$;

revoke all on function public.create_household(text) from public, anon;
revoke all on function public.join_household(uuid, text) from public, anon;
revoke all on function public.rotate_invite(uuid, text) from public, anon;
grant execute on function public.create_household(text) to authenticated;
grant execute on function public.join_household(uuid, text) to authenticated;
grant execute on function public.rotate_invite(uuid, text) to authenticated;

-- 相手の変更を即時に受け取る(Realtime)
do $$ begin
  alter publication supabase_realtime add table public.records;
exception when duplicate_object then null; end $$;
