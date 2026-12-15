-- Family Hub — run once per household, in the Supabase SQL editor.
-- Safe to run again: it tidies up after the earlier, looser version.

create table if not exists family_hub_state (
  family_id  text primary key,
  payload    text not null,
  rev        bigint not null default 0,
  updated_by text,
  updated_at timestamptz not null default now()
);

alter table family_hub_state enable row level security;

-- The table is not reachable with a public key. No policies, no privileges:
-- every request has to come through the three functions below, and each of
-- those demands the family id. There is no query that will list ids for you.
drop policy if exists "family hub read"   on family_hub_state;
drop policy if exists "family hub insert" on family_hub_state;
drop policy if exists "family hub update" on family_hub_state;
revoke all on table family_hub_state from anon, authenticated;

-- Poll: the revision marker only, which is what keeps checking cheap.
create or replace function family_hub_meta(fid text)
returns table (rev bigint, updated_at timestamptz, updated_by text)
language sql security definer set search_path = public as $$
  select rev, updated_at, updated_by from family_hub_state where family_id = fid;
$$;

-- Read the family's board.
create or replace function family_hub_get(fid text)
returns table (payload text, rev bigint, updated_at timestamptz, updated_by text)
language sql security definer set search_path = public as $$
  select payload, rev, updated_at, updated_by from family_hub_state where family_id = fid;
$$;

-- Write it back. The database picks the revision, so two devices can't collide.
create or replace function family_hub_put(fid text, body text, newrev bigint, device text)
returns bigint
language plpgsql security definer set search_path = public as $$
declare stored bigint;
begin
  if fid is null or length(fid) < 12 then
    raise exception 'family id is too short to be safe';
  end if;
  -- Once a family signs in with Google, its members are tied to this row, so a
  -- device still on the old family code must not move the board to a new code.
  if body like '{"__movedTo"%' and exists (select 1 from family_hub_members m where m.family_id = fid) then
    raise exception 'this family signs in with Google now, so its code cannot be changed';
  end if;
  insert into family_hub_state as t (family_id, payload, rev, updated_by, updated_at)
  values (fid, body, coalesce(newrev, 1), device, now())
  on conflict (family_id) do update
    set payload    = excluded.payload,
        rev        = greatest(t.rev + 1, excluded.rev),
        updated_by = excluded.updated_by,
        updated_at = now()
  returning t.rev into stored;
  return stored;
end;
$$;

revoke all on function family_hub_meta(text) from public;
revoke all on function family_hub_get(text) from public;
revoke all on function family_hub_put(text, text, bigint, text) from public;
grant execute on function family_hub_meta(text) to anon, authenticated;
grant execute on function family_hub_get(text) to anon, authenticated;
grant execute on function family_hub_put(text, text, bigint, text) to anon, authenticated;

-- Apple Reminders bridge. A Shortcut on a phone can post one item at a time
-- without being handed the whole board: this adds, and only adds. It cannot
-- read anything back, cannot edit and cannot delete, and it quietly ignores
-- anything already on the list, so a Shortcut is safe to run on a schedule.
-- kind 'recipe-link' is the Share sheet Shortcut: it drops a recipe page's
-- address into meals.inbox, where the Recipes tab offers to import it. The
-- page itself is only ever downloaded later, by the recipe-import function,
-- which has its own guard against private and internal addresses.
drop function if exists family_hub_add(text, text, text, text, text, text);
create or replace function family_hub_add(
  fid       text,
  kind      text,
  item_name text,
  list_name text default null,
  note      text default '',
  due       text default '',
  assign_to text default ''
)
returns text
language plpgsql security definer set search_path = public as $$
declare
  doc     jsonb;
  arr     jsonb;
  clean   text;
  lname   text;
  who     text;
  duedate text;
  newid   text;
  lid     text;
  pids    jsonb;
begin
  if fid is null or length(fid) < 12 then
    raise exception 'family id is too short to be safe';
  end if;
  if kind is null or kind not in ('grocery','todo','recipe-link') then
    raise exception 'kind must be grocery, todo or recipe-link';
  end if;

  -- A page address can run long; list items stay short.
  if kind = 'recipe-link' then
    clean := btrim(coalesce(item_name, ''));
    if clean = '' then return 'skipped'; end if;
    if length(clean) > 2000 or clean !~* '^https?://[^[:space:]]+$' then return 'not-a-link'; end if;
  else
    clean := left(btrim(coalesce(item_name, '')), 200);
    if clean = '' then return 'skipped'; end if;
  end if;

  select payload::jsonb into doc from family_hub_state where family_id = fid for update;
  if doc is null then return 'no-family'; end if;

  newid := substr(md5(random()::text || clock_timestamp()::text), 1, 7);

  if kind = 'grocery' then
    if doc->'meals' is null then doc := jsonb_set(doc, '{meals}', '{}'::jsonb); end if;
    arr := coalesce(doc#>'{meals,grocery}', '[]'::jsonb);

    if exists (
      select 1 from jsonb_array_elements(arr) g
       where lower(btrim(g->>'name')) = lower(clean)
         and coalesce((g->>'done')::boolean, false) = false
    ) then return 'already-there'; end if;

    -- No aisle here on purpose: the app sorts unfiled items when it loads them.
    doc := jsonb_set(doc, '{meals,grocery}', arr || jsonb_build_object(
      'id', newid, 'name', clean, 'qty', '',
      'note', left(btrim(coalesce(note, '')), 300),
      'done', false, 'order', jsonb_array_length(arr)
    ));

  elsif kind = 'recipe-link' then
    if doc->'meals' is null then doc := jsonb_set(doc, '{meals}', '{}'::jsonb); end if;
    arr := coalesce(doc#>'{meals,inbox}', '[]'::jsonb);

    -- Already waiting, or already a saved recipe: nothing to do.
    if exists (select 1 from jsonb_array_elements(arr) i where i->>'url' = clean)
       or exists (select 1 from family_hub_meals m
                   where m.family_id = fid and m.source = clean and m.deleted_at is null)
    then return 'already-there'; end if;
    -- The inbox rides in the board, so it stays small.
    if jsonb_array_length(arr) >= 50 then return 'inbox-full'; end if;

    doc := jsonb_set(doc, '{meals,inbox}', arr || jsonb_build_object(
      'id', newid, 'url', clean,
      'title', left(btrim(coalesce(note, '')), 120),
      'addedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    ));

  else
    if doc->'todos' is null then
      doc := jsonb_set(doc, '{todos}', '{"lists":[],"sections":[],"items":[]}'::jsonb);
    end if;
    if doc#>'{todos,lists}' is null then doc := jsonb_set(doc, '{todos,lists}', '[]'::jsonb); end if;

    lname := left(btrim(coalesce(list_name, '')), 60);
    if lname = '' then lname := 'Reminders'; end if;

    select l->>'id' into lid
      from jsonb_array_elements(doc#>'{todos,lists}') l
     where lower(btrim(l->>'name')) = lower(lname)
     limit 1;

    if lid is null then
      lid := 'l' || substr(md5(random()::text || clock_timestamp()::text), 1, 6);
      doc := jsonb_set(doc, '{todos,lists}', (doc#>'{todos,lists}') || jsonb_build_object(
        'id', lid, 'name', lname, 'color', '#8A8F98', 'emoji', '📌'
      ));
    end if;

    -- Whoever the list belongs to. A Reminders list rarely carries the same
    -- name as the person on the board (Katie's list, Mom's column), so the
    -- Shortcut can name them outright; the list name is only the fallback.
    who := left(btrim(coalesce(assign_to, '')), 60);
    if who = '' then who := lname; end if;
    select jsonb_agg(p->>'id') into pids
      from jsonb_array_elements(coalesce(doc->'people', '[]'::jsonb)) p
     where lower(btrim(p->>'name')) = lower(who) or p->>'id' = who;

    duedate := left(btrim(coalesce(due, '')), 10);
    if duedate !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then duedate := ''; end if;

    arr := coalesce(doc#>'{todos,items}', '[]'::jsonb);
    if exists (
      select 1 from jsonb_array_elements(arr) t
       where lower(btrim(t->>'title')) = lower(clean)
         and coalesce((t->>'done')::boolean, false) = false
         and t->>'listId' = lid
    ) then return 'already-there'; end if;

    doc := jsonb_set(doc, '{todos,items}', arr || jsonb_build_object(
      'id', newid, 'listId', lid, 'sectionId', null, 'title', clean,
      'notes', left(btrim(coalesce(note, '')), 500), 'due', duedate,
      'priority', 0, 'flagged', false, 'personIds', coalesce(pids, '[]'::jsonb),
      'points', 0, 'parentId', null, 'attachments', '[]'::jsonb,
      'done', false, 'awardedTo', null, 'order', jsonb_array_length(arr)
    ));
  end if;

  update family_hub_state
     set payload = doc::text, rev = rev + 1,
         updated_by = case when kind = 'recipe-link' then 'share' else 'reminders' end,
         updated_at = now()
   where family_id = fid;
  return 'added';
end;
$$;

revoke all on function family_hub_add(text, text, text, text, text, text, text) from public;
grant execute on function family_hub_add(text, text, text, text, text, text, text) to anon, authenticated;

-- ===== Google sign-in =====
-- Every family member signs in with their own Google account, and only the
-- accounts on the family's list can open its board. Supabase also needs Google
-- turned on: Authentication, then Sign In / Providers, then Google.

-- The family's list: one row per Google email. user_id fills in the first
-- time that person signs in. One family per account, so both are unique.
create table if not exists public.family_hub_members (
  email      text primary key check (email = lower(email) and email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'),
  family_id  text not null references public.family_hub_state(family_id) on delete cascade,
  person_id  text,
  user_id    uuid unique references auth.users(id) on delete set null,
  added_at   timestamptz not null default now()
);
alter table public.family_hub_members enable row level security;
revoke all on table public.family_hub_members from anon, authenticated;

-- Each person's own settings: time format, views, weather, screensaver.
create table if not exists public.family_hub_settings (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  settings   jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.family_hub_settings enable row level security;
revoke all on table public.family_hub_settings from anon, authenticated;

-- Like the board, both tables are reachable only through the functions below.
-- Each works out the caller's family from their sign-in, so there is no
-- family id to pass, guess or leak. search_path is empty and every name is
-- schema-qualified, so a caller cannot slip in an object of their own.

-- Who am I? On first sign-in this claims the invite for the account's email.
-- Only Google sign-ins claim invites; app_metadata is written by Supabase and
-- cannot be edited by the user.
create or replace function public.fh_me()
returns table (family_id text, person_id text, email text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  uid  uuid := auth.uid();
  mail text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if not exists (select 1 from public.family_hub_members m where m.user_id = uid)
     and coalesce(auth.jwt() -> 'app_metadata' ->> 'provider', '') = 'google' and mail <> '' then
    update public.family_hub_members m set user_id = uid where m.email = mail and m.user_id is null;
  end if;
  return query select m.family_id, m.person_id, m.email from public.family_hub_members m where m.user_id = uid;
end;
$$;

-- First sign-in for a family with no list yet: claim the family this device
-- already syncs with (fid), or start a new one from this device's board
-- (fid null). Once a family has a list, only its members can add people.
create or replace function public.fh_setup(fid text, body text)
returns text
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  uid    uuid := auth.uid();
  mail   text := lower(coalesce(auth.jwt() ->> 'email', ''));
  target text;
begin
  if uid is null or mail = '' or coalesce(auth.jwt() -> 'app_metadata' ->> 'provider', '') <> 'google' then
    raise exception 'sign in with Google first' using errcode = '28000';
  end if;
  if exists (select 1 from public.family_hub_members m where m.user_id = uid or m.email = mail) then
    raise exception 'this Google account is already on a family list' using errcode = '23505';
  end if;
  if fid is not null then
    perform 1 from public.family_hub_state s where s.family_id = fid for update;
    if not found then raise exception 'no family has that code' using errcode = 'P0002'; end if;
    if exists (select 1 from public.family_hub_members m where m.family_id = fid) then
      raise exception 'that family already signs in with Google, so ask someone on it to add your email' using errcode = '42501';
    end if;
    target := fid;
  else
    if body is null or btrim(body) = '' then
      raise exception 'there is no board to start the family with' using errcode = '22023';
    end if;
    target := 'family-' || replace(gen_random_uuid()::text, '-', '');
    insert into public.family_hub_state (family_id, payload, rev, updated_by) values (target, body, 1, 'setup');
  end if;
  insert into public.family_hub_members (email, family_id, user_id) values (mail, target, uid);
  return target;
end;
$$;

-- The board, for whoever is signed in. Same shapes as the family-code
-- functions above, minus the family id.
create or replace function public.fh_meta()
returns table (rev bigint, updated_at timestamptz, updated_by text)
language sql stable security definer set search_path = '' as $$
  select s.rev, s.updated_at, s.updated_by
    from public.family_hub_state s
    join public.family_hub_members m on m.family_id = s.family_id
   where m.user_id = auth.uid();
$$;

create or replace function public.fh_get()
returns table (payload text, rev bigint, updated_at timestamptz, updated_by text)
language sql stable security definer set search_path = '' as $$
  select s.payload, s.rev, s.updated_at, s.updated_by
    from public.family_hub_state s
    join public.family_hub_members m on m.family_id = s.family_id
   where m.user_id = auth.uid();
$$;

create or replace function public.fh_put(body text, newrev bigint, device text)
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  fid    text;
  stored bigint;
begin
  select m.family_id into fid from public.family_hub_members m where m.user_id = auth.uid();
  if fid is null then raise exception 'not on a family list' using errcode = '42501'; end if;
  update public.family_hub_state t
     set payload = body, rev = greatest(t.rev + 1, coalesce(newrev, 1)), updated_by = device, updated_at = now()
   where t.family_id = fid
  returning t.rev into stored;
  return stored;
end;
$$;

-- The family's list, for its members only.
create or replace function public.fh_members()
returns table (email text, person_id text, signed_in boolean)
language sql stable security definer set search_path = '' as $$
  select m.email, m.person_id, m.user_id is not null
    from public.family_hub_members m
   where m.family_id = (select me.family_id from public.family_hub_members me where me.user_id = auth.uid())
   order by m.added_at, m.email;
$$;

-- Give a person on the board a Google email, or none to take their access
-- away. Your own row can be relinked to another person but never removed,
-- so nobody can lock themselves out.
create or replace function public.fh_set_member(person text, new_email text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  fid  text;
  mine text;
  mail text := nullif(lower(btrim(coalesce(new_email, ''))), '');
begin
  select m.family_id, m.email into fid, mine from public.family_hub_members m where m.user_id = auth.uid();
  if fid is null then raise exception 'not on a family list' using errcode = '42501'; end if;
  if person is null or btrim(person) = '' then raise exception 'pick a person' using errcode = '22023'; end if;
  if mail is not null and mail !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
    raise exception 'that is not an email address' using errcode = '22023';
  end if;
  delete from public.family_hub_members m
   where m.family_id = fid and m.person_id = person and m.email <> mine and m.email is distinct from mail;
  if mail is null then return; end if;
  if exists (select 1 from public.family_hub_members m where m.email = mail and m.family_id <> fid) then
    raise exception 'that Google account is on another family list' using errcode = '23505';
  end if;
  insert into public.family_hub_members as m (email, family_id, person_id) values (mail, fid, person)
  on conflict (email) do update set person_id = excluded.person_id where m.family_id = excluded.family_id;
end;
$$;

-- Take an account off the list by email, for accounts not linked to anyone
-- on the board. Never your own.
create or replace function public.fh_remove_member(target_email text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  fid    text;
  mine   text;
  target text := lower(btrim(coalesce(target_email, '')));
begin
  select m.family_id, m.email into fid, mine from public.family_hub_members m where m.user_id = auth.uid();
  if fid is null then raise exception 'not on a family list' using errcode = '42501'; end if;
  if target = mine then raise exception 'you cannot remove yourself' using errcode = '42501'; end if;
  delete from public.family_hub_members m where m.family_id = fid and m.email = target;
end;
$$;

-- Your own settings. Members only, and capped at 64 KB.
create or replace function public.fh_get_settings()
returns jsonb
language sql stable security definer set search_path = '' as $$
  select s.settings from public.family_hub_settings s where s.user_id = auth.uid();
$$;

create or replace function public.fh_put_settings(body jsonb)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.family_hub_members m where m.user_id = auth.uid()) then
    raise exception 'not on a family list' using errcode = '42501';
  end if;
  if body is null or jsonb_typeof(body) <> 'object' or pg_column_size(body) > 65536 then
    raise exception 'settings must be a small JSON object' using errcode = '22023';
  end if;
  insert into public.family_hub_settings as s (user_id, settings, updated_at) values (auth.uid(), body, now())
  on conflict (user_id) do update set settings = excluded.settings, updated_at = now();
end;
$$;

-- The two functions below replace fh_meta/fh_put for devices running the
-- change-tracking build. They are NEW names rather than changes to the old
-- ones so that a phone still showing the previous version of the page keeps
-- working until it is reloaded.

-- Same job as fh_meta, plus the server's own clock. Devices use that clock to
-- stamp their edits, so a tablet whose date is a day out cannot win or lose
-- every disagreement purely because of its clock. Returns NULL when this
-- person is on no family list, or the family has no board yet -- the same two
-- "nothing here" cases fh_meta signalled by returning no rows.
create or replace function public.fh_meta_v2()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  fid text;
  r   record;
begin
  select m.family_id into fid from public.family_hub_members m where m.user_id = auth.uid();
  if fid is null then return null; end if;
  select s.rev, s.updated_at, s.updated_by into r
    from public.family_hub_state s where s.family_id = fid;
  if not found then return null; end if;
  return jsonb_build_object('rev', r.rev, 'updated_at', r.updated_at,
                            'updated_by', r.updated_by, 'server_now', now());
end;
$$;

-- Writes the board, but only if nobody else has written since the copy this
-- device was holding. The baserev argument is the revision the device last
-- agreed with; if the stored revision has moved on, the write is REFUSED and
-- the device is told so, rather than overwriting work it never saw. It then
-- merges the newer copy with its own and tries again.
--
-- The for-update clause locks the row for the rest of the transaction.
-- Without it two devices could both read the same revision, both pass the
-- check, and the second write would still erase the first -- the exact bug
-- this function exists to close, moved from seconds wide to milliseconds.
create or replace function public.fh_put_v2(body text, baserev bigint, device text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  fid    text;
  cur    bigint;
  stored bigint;
begin
  select m.family_id into fid from public.family_hub_members m where m.user_id = auth.uid();
  if fid is null then raise exception 'not on a family list' using errcode = '42501'; end if;

  select s.rev into cur from public.family_hub_state s
   where s.family_id = fid for update;

  -- No board yet: this device seeds it. The on-conflict-do-nothing clause covers
  -- two devices seeding at the same instant; the loser is told to merge instead.
  if cur is null then
    insert into public.family_hub_state (family_id, payload, rev, updated_by, updated_at)
    values (fid, body, 1, device, now())
    on conflict (family_id) do nothing;
    if found then
      return jsonb_build_object('rev', 1, 'conflict', false, 'server_now', now());
    end if;
    select s.rev into cur from public.family_hub_state s where s.family_id = fid;
    return jsonb_build_object('rev', cur, 'conflict', true, 'server_now', now());
  end if;

  if baserev is null or cur <> baserev then
    return jsonb_build_object('rev', cur, 'conflict', true, 'server_now', now());
  end if;

  update public.family_hub_state t
     set payload = body, rev = t.rev + 1, updated_by = device, updated_at = now()
   where t.family_id = fid
  returning t.rev into stored;
  return jsonb_build_object('rev', stored, 'conflict', false, 'server_now', now());
end;
$$;

-- ---------------------------------------------------------------------------
-- The daily log. The board holds only the CURRENT state plus a short activity
-- feed, so it cannot answer "what happened on the 4th" a month later. This
-- table keeps one row per change, for good, so usage can be studied later.
--
-- A browser cannot write files to a disk on its own, so the per-day file is
-- produced on demand from these rows rather than written as the day goes on.
--
-- entry_key makes the insert idempotent. A phone that saves successfully but
-- loses its connection before the log call lands will retry, and retrying must
-- not double-count anything.
create table if not exists family_hub_log (
  id         bigint generated always as identity primary key,
  family_id  text not null,
  entry_key  text not null,
  day        date not null,
  at         timestamptz not null,
  by_email   text,
  by_name    text,
  device     text,
  path       text not null,
  op         text not null,
  item_id    text,
  item_name  text,
  n          integer not null default 1,
  detail     jsonb,
  unique (family_id, entry_key)
);
create index if not exists family_hub_log_day_idx on family_hub_log (family_id, day);
-- Sealed off the same way as every other table here: the privilege is taken
-- away outright, AND row level security is switched on with no policies, so a
-- direct read is refused rather than quietly returning nothing. Supabase grants
-- new tables to anon and authenticated by default, which is what makes the
-- revoke necessary. Only the security definer functions below get in.
alter table family_hub_log enable row level security;
revoke all on table family_hub_log from anon, authenticated;

-- Writes a batch of changes. The email is taken from the family list rather
-- than from the caller, so a device cannot log a change as somebody else.
create or replace function public.fh_log(entries jsonb)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  fid     text;
  mail    text;
  written integer;
begin
  select m.family_id, m.email into fid, mail
    from public.family_hub_members m where m.user_id = auth.uid();
  if fid is null then raise exception 'not on a family list' using errcode = '42501'; end if;
  if entries is null or jsonb_typeof(entries) <> 'array' then
    raise exception 'the log needs an array of entries';
  end if;
  if jsonb_array_length(entries) > 500 then
    raise exception 'too many log entries in one call';
  end if;

  insert into public.family_hub_log
    (family_id, entry_key, day, at, by_email, by_name, device, path, op, item_id, item_name, n, detail)
  select fid,
         e->>'k',
         (e->>'day')::date,
         (e->>'at')::timestamptz,
         mail,
         left(coalesce(e->>'by_name', ''), 80),
         left(coalesce(e->>'device', ''), 80),
         left(e->>'path', 80),
         left(e->>'op', 16),
         left(coalesce(e->>'item_id', ''), 120),
         left(coalesce(e->>'item_name', ''), 200),
         coalesce((e->>'n')::integer, 1),
         e->'detail'
    from jsonb_array_elements(entries) e
   where e->>'k' is not null and e->>'path' is not null
     and e->>'op' is not null and e->>'day' is not null and e->>'at' is not null
  on conflict (family_id, entry_key) do nothing;
  get diagnostics written = row_count;
  return written;
end;
$$;

-- One day of the log, for this person's family only. This is what the per-day
-- file is built from.
create or replace function public.fh_log_day(d date)
returns table (at timestamptz, by_email text, by_name text, device text,
               path text, op text, item_id text, item_name text, n integer, detail jsonb)
language sql security definer set search_path = '' as $$
  select l.at, l.by_email, l.by_name, l.device, l.path, l.op,
         l.item_id, l.item_name, l.n, l.detail
    from public.family_hub_log l
    join public.family_hub_members m on m.family_id = l.family_id
   where m.user_id = auth.uid() and l.day = d
   order by l.at;
$$;

-- Which days have anything in them, newest first, so the app can offer a list
-- to download instead of making someone guess a date.
create or replace function public.fh_log_days()
returns table (day date, entries bigint)
language sql security definer set search_path = '' as $$
  select l.day, count(*)
    from public.family_hub_log l
    join public.family_hub_members m on m.family_id = l.family_id
   where m.user_id = auth.uid()
   group by l.day
   order by l.day desc
   limit 400;
$$;

-- ---------------------------------------------------------------------------
-- Sealing the day. A browser cannot be relied on to be awake at midnight, so
-- a scheduled job inside Postgres takes the snapshot instead. Each family is
-- sealed at 12:30am in ITS OWN timezone, and what it seals is the day that has
-- just ENDED. Half past midnight rather than just before it: a snapshot taken
-- at 11:59pm can never contain that day's last minute, and a little clearance
-- past midnight also absorbs a late-arriving write from a phone that was
-- offline. The job runs every hour at minute 30 and only acts on a family
-- whose local hour is 0, so daylight saving needs no maintenance here.
-- See LOG_SCHEDULE_SQL for the schedule.
alter table family_hub_state add column if not exists tz text;

create table if not exists family_hub_log_sealed (
  family_id text not null,
  day       date not null,
  sealed_at timestamptz not null default now(),
  entries   integer not null,
  doc       jsonb not null,
  primary key (family_id, day)
);
alter table family_hub_log_sealed enable row level security;
revoke all on table family_hub_log_sealed from anon, authenticated;

-- Seals one family's one day. Writing it again is harmless: if the day has
-- already been sealed with the same number of rows, nothing has changed and the
-- function does nothing.
create or replace function public.fh_seal_one(fid text, d date)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  cnt integer;
  doc jsonb;
begin
  select count(*) into cnt from public.family_hub_log l
   where l.family_id = fid and l.day = d;
  if cnt = 0 then return 0; end if;
  if exists (select 1 from public.family_hub_log_sealed z
              where z.family_id = fid and z.day = d and z.entries = cnt) then
    return 0;
  end if;
  select jsonb_agg(to_jsonb(x) order by x.at) into doc from (
    select l.at, l.by_email, l.by_name, l.device, l.path, l.op,
           l.item_id, l.item_name, l.n, l.detail
      from public.family_hub_log l
     where l.family_id = fid and l.day = d
  ) x;
  insert into public.family_hub_log_sealed (family_id, day, sealed_at, entries, doc)
  values (fid, d, now(), cnt, coalesce(doc, '[]'::jsonb))
  on conflict (family_id, day) do update
    set sealed_at = now(), entries = excluded.entries, doc = excluded.doc;
  return 1;
end;
$$;

-- What the scheduled job calls. Not granted to anybody: it runs as the
-- database owner from the schedule, never from a device.
create or replace function public.fh_seal_days()
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  fam      record;
  localnow timestamp;
  today    date;
  n        integer := 0;
begin
  for fam in select s.family_id, coalesce(s.tz, 'America/Chicago') as tz
               from public.family_hub_state s loop
    begin
      localnow := now() at time zone fam.tz;
    exception when others then
      -- One family with a mistyped timezone must not stop every other family
      -- from being sealed.
      localnow := now() at time zone 'America/Chicago';
    end;
    if extract(hour from localnow) <> 0 then continue; end if;
    today := localnow::date;
    -- The day that just ended, sealed whole.
    n := n + public.fh_seal_one(fam.family_id, today - 1);
    -- And the one before it, refreshed. That costs nothing when nothing has
    -- changed, and it means a night the job did not run is not a lost day.
    n := n + public.fh_seal_one(fam.family_id, today - 2);
  end loop;
  return n;
end;
$$;

-- The sealed snapshot of one day, for this person's family. The app prefers
-- this over the live rows, and falls back to the live rows for today, which has
-- not been sealed yet.
create or replace function public.fh_sealed_day(d date)
returns jsonb
language sql security definer set search_path = '' as $$
  select jsonb_build_object('day', z.day, 'sealed_at', z.sealed_at,
                            'count', z.entries, 'entries', z.doc)
    from public.family_hub_log_sealed z
    join public.family_hub_members m on m.family_id = z.family_id
   where m.user_id = auth.uid() and z.day = d;
$$;

-- Which timezone the nightly seal runs on for this family.
create or replace function public.fh_set_tz(zone text)
returns text
language plpgsql security definer set search_path = '' as $$
declare fid text;
begin
  select m.family_id into fid from public.family_hub_members m where m.user_id = auth.uid();
  if fid is null then raise exception 'not on a family list' using errcode = '42501'; end if;
  -- Refuse anything Postgres does not recognise, rather than storing a typo
  -- that would quietly seal the day at the wrong hour for ever.
  begin
    perform now() at time zone zone;
  exception when others then
    raise exception 'that is not a timezone Postgres knows';
  end;
  update public.family_hub_state set tz = zone where family_id = fid;
  return zone;
end;
$$;

create or replace function public.fh_get_tz()
returns text
language sql security definer set search_path = '' as $$
  select coalesce(s.tz, 'America/Chicago')
    from public.family_hub_state s
    join public.family_hub_members m on m.family_id = s.family_id
   where m.user_id = auth.uid();
$$;

-- Signed-in members only. Supabase grants new functions to anon by default,
-- so that grant is taken back explicitly.
revoke all on function public.fh_me() from public, anon;
revoke all on function public.fh_setup(text, text) from public, anon;
revoke all on function public.fh_meta() from public, anon;
revoke all on function public.fh_meta_v2() from public, anon;
revoke all on function public.fh_log(jsonb) from public, anon;
revoke all on function public.fh_sealed_day(date) from public, anon;
revoke all on function public.fh_set_tz(text) from public, anon;
revoke all on function public.fh_get_tz() from public, anon;
-- The sealing functions run from the schedule as the database owner. No
-- device ever calls them, so no device is allowed to.
revoke all on function public.fh_seal_one(text, date) from public, anon, authenticated;
revoke all on function public.fh_seal_days() from public, anon, authenticated;
revoke all on function public.fh_log_day(date) from public, anon;
revoke all on function public.fh_log_days() from public, anon;
revoke all on function public.fh_put_v2(text, bigint, text) from public, anon;
revoke all on function public.fh_get() from public, anon;
revoke all on function public.fh_put(text, bigint, text) from public, anon;
revoke all on function public.fh_members() from public, anon;
revoke all on function public.fh_set_member(text, text) from public, anon;
revoke all on function public.fh_remove_member(text) from public, anon;
revoke all on function public.fh_get_settings() from public, anon;
revoke all on function public.fh_put_settings(jsonb) from public, anon;
grant execute on function public.fh_me() to authenticated;
grant execute on function public.fh_setup(text, text) to authenticated;
grant execute on function public.fh_meta() to authenticated;
grant execute on function public.fh_meta_v2() to authenticated;
grant execute on function public.fh_log(jsonb) to authenticated;
grant execute on function public.fh_sealed_day(date) to authenticated;
grant execute on function public.fh_set_tz(text) to authenticated;
grant execute on function public.fh_get_tz() to authenticated;
grant execute on function public.fh_log_day(date) to authenticated;
grant execute on function public.fh_log_days() to authenticated;
grant execute on function public.fh_put_v2(text, bigint, text) to authenticated;
grant execute on function public.fh_get() to authenticated;
grant execute on function public.fh_put(text, bigint, text) to authenticated;
grant execute on function public.fh_members() to authenticated;
grant execute on function public.fh_set_member(text, text) to authenticated;
grant execute on function public.fh_remove_member(text) to authenticated;
grant execute on function public.fh_get_settings() to authenticated;
grant execute on function public.fh_put_settings(jsonb) to authenticated;

-- ===== Recipes (the Meals table) and recipe photos =====
-- Recipes live in family_hub_meals, one row each, instead of inside the
-- board. Each recipe's ingredients are rows of family_hub_meal_ingredients,
-- one per ingredient, with amount, measurement, ingredient and notes as
-- separate columns; measurement must be a code in family_hub_measurements
-- (the recipe form's Measurement dropdown). The board is
-- one document that every device downloads on every change; recipes with
-- photos made it heavy and capped the family at a few dozen photos. The
-- weekly plan, pantry and grocery list stay on the board.
--
-- Photos have their own table, so loading the recipe list never downloads a
-- photo. A photo never changes once stored (a replaced photo gets a new id),
-- which is what lets every device cache photos without them going stale.
--
-- Like the board, both tables are reachable only through the functions below:
--   fh_meals(op, args, device)               signed-in (Google) members
--   family_hub_meals(fid, op, args, device)  the older family code
-- Both hand the actual work to fh_internal_meals, which nobody can call
-- directly. One door per sign-in style, not one per action, so locking down
-- the family code later is one line.

create table if not exists public.family_hub_photos (
  family_id  text not null references public.family_hub_state(family_id) on delete cascade,
  id         text not null check (id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  data       text not null check (length(data) <= 700000 and data ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$'),
  created_at timestamptz not null default now(),
  primary key (family_id, id)
);
alter table public.family_hub_photos enable row level security;
revoke all on table public.family_hub_photos from anon, authenticated;

-- A deleted recipe keeps its row, emptied, with deleted_at set: that is how
-- the other devices learn it is gone. Old ones are cleared out by 'prune'.
-- A live recipe must have a name, and a photo_id must point at a stored
-- photo of the same family; the table refuses anything else.
create table if not exists public.family_hub_meals (
  family_id    text not null references public.family_hub_state(family_id) on delete cascade,
  id           text not null check (id ~ '^[A-Za-z0-9_-]{1,40}$'),
  name         text not null default '' check (length(name) <= 120),
  instructions text not null default '' check (length(instructions) <= 20000),
  memory       text check (length(memory) <= 1000),
  source       text check (length(source) <= 2000),
  photo_id     text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   text not null default '',
  deleted_at   timestamptz,
  primary key (family_id, id),
  foreign key (family_id, photo_id) references public.family_hub_photos (family_id, id) on delete set null (photo_id),
  check (deleted_at is not null or length(btrim(name)) > 0)
);
alter table public.family_hub_meals enable row level security;
revoke all on table public.family_hub_meals from anon, authenticated;
create index if not exists family_hub_meals_updated_idx on public.family_hub_meals (family_id, updated_at);
create index if not exists family_hub_meals_photo_idx on public.family_hub_meals (family_id, photo_id) where photo_id is not null;

-- The Measurement dropdown: every code the recipe form offers, following the
-- kitchen conversion charts Mark supplied (tsp and tbsp are teaspoon and
-- tablespoon). The app has the same list (RECIPE_MEASUREMENTS in index.html);
-- both are written from one list, so add a measurement in both places. Re-running this updates labels
-- and order. In the Supabase table editor, the measurement column of
-- family_hub_meal_ingredients offers these as its choices.
create table if not exists public.family_hub_measurements (
  code  text primary key check (length(code) between 1 and 20),
  label text not null,
  kind  text not null,
  sort  integer not null
);
alter table public.family_hub_measurements enable row level security;
revoke all on table public.family_hub_measurements from anon, authenticated;
-- Teaspoon and tablespoon were ts and Ts for a day; they are tsp and tbsp.
-- Renaming the code in place carries every saved ingredient with it
-- (on update cascade). Does nothing once renamed, or on a new database.
update public.family_hub_measurements set code = 'tsp'
 where code = 'ts' and not exists (select 1 from public.family_hub_measurements where code = 'tsp');
update public.family_hub_measurements set code = 'tbsp'
 where code = 'Ts' and not exists (select 1 from public.family_hub_measurements where code = 'tbsp');
insert into public.family_hub_measurements (code, label, kind, sort) values
  ('mL', 'mL (milliliter)', 'Metric', 1),
  ('cL', 'cL (centiliter)', 'Metric', 2),
  ('dL', 'dL (deciliter)', 'Metric', 3),
  ('L', 'L (liter)', 'Metric', 4),
  ('mg', 'mg (milligram)', 'Metric', 5),
  ('g', 'g (gram)', 'Metric', 6),
  ('kg', 'kg (kilogram)', 'Metric', 7),
  ('tsp', 'tsp (teaspoon)', 'US / imperial', 8),
  ('tbsp', 'tbsp (tablespoon)', 'US / imperial', 9),
  ('dsp', 'dsp (dessertspoon)', 'US / imperial', 10),
  ('cup', 'cup (C)', 'US / imperial', 11),
  ('fl oz', 'fl oz (fluid ounce)', 'US / imperial', 12),
  ('oz', 'oz (ounce)', 'US / imperial', 13),
  ('lb', 'lb (pound)', 'US / imperial', 14),
  ('pt', 'pt (pint)', 'US / imperial', 15),
  ('qt', 'qt (quart)', 'US / imperial', 16),
  ('gal', 'gal (gallon)', 'US / imperial', 17),
  ('pinch', 'pinch (1/16 tsp)', 'Small amounts', 18),
  ('dash', 'dash (1/8 tsp)', 'Small amounts', 19),
  ('drop', 'drop', 'Small amounts', 20),
  ('shake', 'shake (salt or pepper shaker)', 'Small amounts', 21),
  ('spin', 'spin (salt or pepper grinder)', 'Small amounts', 22),
  ('to taste', 'to taste', 'Small amounts', 23),
  ('clove', 'clove', 'Kitchen counts', 24),
  ('slice', 'slice', 'Kitchen counts', 25),
  ('piece', 'piece', 'Kitchen counts', 26),
  ('stick', 'stick', 'Kitchen counts', 27),
  ('knob', 'knob', 'Kitchen counts', 28),
  ('rasher', 'rasher', 'Kitchen counts', 29),
  ('fillet', 'fillet', 'Kitchen counts', 30),
  ('handful', 'handful', 'Kitchen counts', 31),
  ('bunch', 'bunch', 'Kitchen counts', 32),
  ('head', 'head', 'Kitchen counts', 33),
  ('sprig', 'sprig', 'Kitchen counts', 34),
  ('stalk', 'stalk', 'Kitchen counts', 35),
  ('ear', 'ear', 'Kitchen counts', 36),
  ('mug', 'mug', 'Kitchen counts', 37),
  ('glass', 'glass', 'Kitchen counts', 38),
  ('can', 'can', 'Packages', 39),
  ('tin', 'tin', 'Packages', 40),
  ('jar', 'jar', 'Packages', 41),
  ('bottle', 'bottle', 'Packages', 42),
  ('carton', 'carton', 'Packages', 43),
  ('package', 'package', 'Packages', 44),
  ('packet', 'packet', 'Packages', 45),
  ('sachet', 'sachet', 'Packages', 46),
  ('bag', 'bag', 'Packages', 47),
  ('box', 'box', 'Packages', 48),
  ('container', 'container', 'Packages', 49),
  ('envelope', 'envelope', 'Packages', 50),
  ('punnet', 'punnet', 'Packages', 51),
  ('cm', 'cm (centimeter)', 'Length', 52),
  ('mm', 'mm (millimeter)', 'Length', 53),
  ('inch', 'inch', 'Length', 54)
on conflict (code) do update set label = excluded.label, kind = excluded.kind, sort = excluded.sort;

-- What the Amount column may hold: nothing, or numbers only -- 2, 1.5, 1,5,
-- 1/2, 1 1/2, a fraction sign (½), 1½, and ranges of those (2-3). The app
-- writes amounts in exactly this form (cleanAmount in index.html).
create or replace function public.fh_amount_ok(v text)
returns boolean
language sql immutable set search_path = '' as $$
  select v = '' or v ~ '^([0-9]+ [0-9]+/[0-9]+|[0-9]+/[0-9]+|[0-9]+([.,][0-9]+)?|[½⅓⅔¼¾⅕⅛⅜⅝⅞])( ?[½⅓⅔¼¾⅕⅛⅜⅝⅞])?(-([0-9]+ [0-9]+/[0-9]+|[0-9]+/[0-9]+|[0-9]+([.,][0-9]+)?|[½⅓⅔¼¾⅕⅛⅜⅝⅞])( ?[½⅓⅔¼¾⅕⅛⅜⅝⅞])?)?$'
$$;
revoke all on function public.fh_amount_ok(text) from public, anon, authenticated;

-- One row per ingredient. position keeps the recipe's order; notes holds
-- anything else worth knowing ("400g", "heaped", "extra virgin"). Deleting a
-- recipe row deletes its ingredients.
create table if not exists public.family_hub_meal_ingredients (
  family_id   text not null,
  recipe_id   text not null,
  position    smallint not null check (position between 1 and 80),
  amount      text not null default '' check (length(amount) <= 30 and public.fh_amount_ok(amount)),
  measurement text references public.family_hub_measurements (code) on update cascade,
  ingredient  text not null check (length(btrim(ingredient)) between 1 and 200),
  notes       text not null default '' check (length(notes) <= 200),
  primary key (family_id, recipe_id, position),
  foreign key (family_id, recipe_id) references public.family_hub_meals (family_id, id) on delete cascade
);
alter table public.family_hub_meal_ingredients enable row level security;
revoke all on table public.family_hub_meal_ingredients from anon, authenticated;

-- A database set up by an earlier version of this SQL kept each recipe's
-- ingredients in one jsonb column of family_hub_meals. Move them into
-- family_hub_meal_ingredients, then drop that column. Anything that doesn't
-- fit its new column goes to notes. Runs once: the column is gone afterwards.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'family_hub_meals' and column_name = 'ingredients') then
    insert into public.family_hub_meal_ingredients (family_id, recipe_id, position, amount, measurement, ingredient, notes)
    select x.family_id, x.id, x.n::smallint,
           case when x.amt_ok then x.amt else '' end,
           case when x.meas_ok then x.meas end,
           left(x.item, 200),
           left(concat_ws(' ',
                  case when x.amt_ok then null else nullif(x.amt, '') end,
                  case when x.meas_ok then null else nullif(x.meas, '') end,
                  nullif(x.note, '')), 200)
      from (select m.family_id, m.id, e.n,
                   btrim(e.v->>'item') as item,
                   btrim(coalesce(e.v->>'note', '')) as note,
                   left(btrim(coalesce(e.v->>'amount', '')), 30) as amt,
                   public.fh_amount_ok(left(btrim(coalesce(e.v->>'amount', '')), 30)) as amt_ok,
                   btrim(coalesce(e.v->>'unit', '')) as meas,
                   exists (select 1 from public.family_hub_measurements c where c.code = btrim(coalesce(e.v->>'unit', ''))) as meas_ok
              from public.family_hub_meals m
              cross join lateral jsonb_array_elements(m.ingredients) with ordinality e(v, n)
             where m.deleted_at is null and jsonb_typeof(e.v) = 'object'
               and btrim(coalesce(e.v->>'item', '')) <> '' and e.n <= 80) x
    on conflict do nothing;
    alter table public.family_hub_meals drop column ingredients;
  end if;
end $$;

-- Every recipe and photo action, for one family that the caller has already
-- proven they belong to. Actions:
--   since       {since}        recipes changed since then (all when empty), deleted ones included
--   save        {recipe}       add or replace one recipe
--   delete      {id}           mark one recipe deleted
--   photo_put   {id, data}     store one photo (a JPEG data URL)
--   photos_get  {ids}          up to 12 photos
--   prune       {}             drop unused photos and long-deleted recipes
create or replace function public.fh_internal_meals(fam text, op text, args jsonb, device text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a      jsonb := coalesce(args, '{}'::jsonb);
  r      jsonb;
  ing    jsonb;
  amt    text;
  meas   text;
  itm    text;
  extra  text;
  pos    integer := 0;
  rid    text;
  rname  text;
  src    text;
  pid    text;
  pdata  text;
  since  timestamptz;
  stamp  timestamptz;
  n      integer;
  m      integer;
begin
  if fam is null then raise exception 'not on a family list' using errcode = '42501'; end if;

  if op = 'since' then
    -- Five minutes of overlap: a save that started before the last check but
    -- finished after it still gets picked up. Re-sending a row is harmless.
    since := nullif(a->>'since', '')::timestamptz;
    return jsonb_build_object('now', now(), 'rows', coalesce((
      select jsonb_agg(case when x.deleted_at is not null
               then jsonb_build_object('id', x.id, 'deleted', true)
               else jsonb_build_object('id', x.id, 'name', x.name,
                      'ingredients', coalesce((
                        select jsonb_agg(jsonb_build_object('amount', i.amount, 'unit', coalesce(i.measurement, ''),
                                                            'item', i.ingredient, 'note', i.notes) order by i.position)
                          from public.family_hub_meal_ingredients i
                         where i.family_id = x.family_id and i.recipe_id = x.id), '[]'::jsonb),
                      'instructions', x.instructions, 'memory', x.memory, 'source', x.source,
                      'photoId', x.photo_id)
             end order by x.created_at, x.id)
        from (select * from public.family_hub_meals t
               where t.family_id = fam
                 and (since is null or t.updated_at > since - interval '5 minutes')
               order by t.created_at, t.id
               limit 3000) x
    ), '[]'::jsonb));

  elsif op = 'save' then
    r := a->'recipe';
    if r is null or jsonb_typeof(r) <> 'object' then raise exception 'the recipe is missing' using errcode = '22023'; end if;
    rid := r->>'id';
    if rid is null or rid !~ '^[A-Za-z0-9_-]{1,40}$' then raise exception 'that recipe id is not valid' using errcode = '22023'; end if;
    rname := left(btrim(coalesce(r->>'name', '')), 120);
    if rname = '' then raise exception 'give the recipe a name' using errcode = '22023'; end if;
    src := btrim(coalesce(r->>'source', ''));
    if length(src) > 2000 or src !~* '^https?://[^[:space:]]+$' then src := null; end if;
    pid := nullif(r->>'photoId', '');
    if pid is not null and not exists (select 1 from public.family_hub_photos p where p.family_id = fam and p.id = pid) then
      raise exception 'that recipe photo has not been uploaded yet' using errcode = '23503';
    end if;
    if not exists (select 1 from public.family_hub_meals t where t.family_id = fam and t.id = rid and t.deleted_at is null)
       and (select count(*) from public.family_hub_meals t where t.family_id = fam and t.deleted_at is null) >= 2000 then
      raise exception 'this family already has 2000 recipes, the most it can keep' using errcode = '54000';
    end if;
    insert into public.family_hub_meals as t
      (family_id, id, name, instructions, memory, source, photo_id, updated_by)
    values (fam, rid, rname, left(btrim(coalesce(r->>'instructions', '')), 20000),
            nullif(left(btrim(coalesce(r->>'memory', '')), 1000), ''), src, pid, left(coalesce(device, ''), 60))
    on conflict (family_id, id) do update
      set name = excluded.name,
          instructions = excluded.instructions, memory = excluded.memory,
          source = excluded.source, photo_id = excluded.photo_id,
          deleted_at = null, updated_at = now(), updated_by = excluded.updated_by
    returning t.updated_at into stamp;

    -- Ingredients: replaced as a whole, in the order sent, at most 80; rows
    -- without an ingredient are dropped. The app sends amount as numbers only
    -- and unit as a dropdown code; anything else that arrives goes to the
    -- front of notes rather than being refused or lost.
    -- Same transaction as the recipe row: both change, or neither does.
    delete from public.family_hub_meal_ingredients i where i.family_id = fam and i.recipe_id = rid;
    if jsonb_typeof(r->'ingredients') = 'array' then
      for ing in select e.value from jsonb_array_elements(r->'ingredients') e limit 80 loop
        continue when jsonb_typeof(ing) <> 'object' or btrim(coalesce(ing->>'item', '')) = '';
        itm  := left(btrim(ing->>'item'), 200);
        amt  := left(btrim(coalesce(ing->>'amount', '')), 30);
        meas := nullif(btrim(coalesce(ing->>'unit', '')), '');
        if meas is not null and not exists (select 1 from public.family_hub_measurements c where c.code = meas) then
          extra := meas; meas := null;
        else
          extra := null;
        end if;
        if not public.fh_amount_ok(amt) then extra := concat_ws(' ', amt, extra); amt := ''; end if;
        pos := pos + 1;
        insert into public.family_hub_meal_ingredients (family_id, recipe_id, position, amount, measurement, ingredient, notes)
        values (fam, rid, pos, amt, meas, itm,
                left(concat_ws(', ', nullif(extra, ''), nullif(btrim(coalesce(ing->>'note', '')), '')), 200));
      end loop;
    end if;
    return jsonb_build_object('updated_at', stamp);

  elsif op = 'delete' then
    rid := a->>'id';
    if rid is null or rid !~ '^[A-Za-z0-9_-]{1,40}$' then raise exception 'that recipe id is not valid' using errcode = '22023'; end if;
    -- Emptied, not removed: the row stays only to tell other devices.
    update public.family_hub_meals t
       set deleted_at = now(), updated_at = now(), updated_by = left(coalesce(device, ''), 60),
           name = '', instructions = '', memory = null, source = null, photo_id = null
     where t.family_id = fam and t.id = rid and t.deleted_at is null;
    n := case when found then 1 else 0 end;
    delete from public.family_hub_meal_ingredients i where i.family_id = fam and i.recipe_id = rid;
    return jsonb_build_object('deleted', n = 1);

  elsif op = 'photo_put' then
    pid := a->>'id';
    pdata := a->>'data';
    if pid is null or pid !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'that photo id is not valid' using errcode = '22023';
    end if;
    if pdata is null or length(pdata) > 700000 or pdata !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' then
      raise exception 'the photo must be a JPEG under 500 KB' using errcode = '22023';
    end if;
    -- Same id, same photo: a retry after a dropped connection is not an error.
    if exists (select 1 from public.family_hub_photos p where p.family_id = fam and p.id = pid) then
      return jsonb_build_object('stored', 'already-there');
    end if;
    if (select count(*) from public.family_hub_photos p where p.family_id = fam) >= 3000 then
      raise exception 'this family already has 3000 recipe photos, the most it can keep' using errcode = '54000';
    end if;
    insert into public.family_hub_photos (family_id, id, data) values (fam, pid, pdata)
      on conflict (family_id, id) do nothing;
    return jsonb_build_object('stored', 'added');

  elsif op = 'photos_get' then
    if jsonb_typeof(a->'ids') <> 'array' then raise exception 'ids must be a list' using errcode = '22023'; end if;
    return jsonb_build_object('photos', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'data', p.data))
        from public.family_hub_photos p
       where p.family_id = fam
         and p.id in (select e.value from jsonb_array_elements_text(a->'ids') e limit 12)
    ), '[]'::jsonb));

  elsif op = 'prune' then
    -- A photo is kept for 30 days even when no recipe points at it yet: a
    -- device may have uploaded it and not saved the recipe (offline, closed).
    delete from public.family_hub_photos p
     where p.family_id = fam
       and p.created_at < now() - interval '30 days'
       and not exists (select 1 from public.family_hub_meals t where t.family_id = fam and t.photo_id = p.id);
    get diagnostics n = row_count;
    delete from public.family_hub_meals t
     where t.family_id = fam and t.deleted_at < now() - interval '180 days';
    get diagnostics m = row_count;
    return jsonb_build_object('photos', n, 'recipes', m);
  end if;

  raise exception 'unknown recipe action' using errcode = '22023';
end;
$$;

-- Signed-in members: the family comes from the sign-in, never from the caller.
create or replace function public.fh_meals(op text, args jsonb default '{}'::jsonb, device text default '')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare fam text;
begin
  select m.family_id into fam from public.family_hub_members m where m.user_id = auth.uid();
  return public.fh_internal_meals(fam, op, args, device);
end;
$$;

-- Family-code devices: the code must name a family that exists.
create or replace function public.family_hub_meals(fid text, op text, args jsonb default '{}'::jsonb, device text default '')
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if fid is null or length(fid) < 12
     or not exists (select 1 from public.family_hub_state s where s.family_id = fid) then
    raise exception 'family id is not valid' using errcode = '42501';
  end if;
  return public.fh_internal_meals(fid, op, args, device);
end;
$$;

revoke all on function public.fh_internal_meals(text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.fh_meals(text, jsonb, text) from public, anon;
revoke all on function public.family_hub_meals(text, text, jsonb, text) from public;
grant execute on function public.fh_meals(text, jsonb, text) to authenticated;
grant execute on function public.family_hub_meals(text, text, jsonb, text) to anon, authenticated;