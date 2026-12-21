-- One team can manage the existing scanner owner’s library. No QR rows move.
create schema qr_studio_private;
revoke all on schema qr_studio_private from public, anon, authenticated;

create table qr_studio_private.team_library (
  singleton boolean primary key default true check (singleton),
  owner_id uuid not null references auth.users(id) on delete restrict
);
alter table qr_studio_private.team_library enable row level security;
revoke all on qr_studio_private.team_library from public, anon, authenticated;

-- Bootstrap the existing deployment only. Empty installations retain personal RLS.
insert into qr_studio_private.team_library (owner_id)
select u.id from auth.users u
where lower(u.email) = 'ashwin@mastra.ai' and u.email_confirmed_at is not null
  and exists (select 1 from public.qr_studio_codes c where c.owner_id = u.id)
  and exists (
    select 1 from auth.identities i where i.user_id = u.id and i.provider = 'google'
      and lower(i.identity_data->>'email') = lower(u.email)
      and i.identity_data->'email_verified' = 'true'::jsonb
  );

-- RLS needs to consult the server-managed Google identity. No caller arguments,
-- profile metadata, public RPC, or client grants on Auth tables are needed.
create function qr_studio_private.library_owner()
returns uuid language sql stable security definer set search_path = ''
as $$
  select case
    when auth.uid() is null then null
    when team.owner_id is null then auth.uid()
    when exists (
      select 1 from auth.users u join auth.identities i on i.user_id = u.id
      where u.id = auth.uid() and u.email_confirmed_at is not null
        and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
        and not u.is_anonymous
        and lower(u.email) ~ '^[a-z0-9._%+-]+@mastra[.]ai$'
        and i.provider = 'google' and lower(i.identity_data->>'email') = lower(u.email)
        and i.identity_data->'email_verified' = 'true'::jsonb
    ) then team.owner_id
    else null
  end
  from (select (select owner_id from qr_studio_private.team_library) as owner_id) team;
$$;
revoke all on function qr_studio_private.library_owner() from public, anon, authenticated;
grant execute on function qr_studio_private.library_owner() to authenticated;

-- Replace each original self-only condition. No second permissive policy can
-- be combined with the first to transfer ownership or create unscannable codes.
alter policy "Owners read their codes" on public.qr_studio_codes
  using (owner_id = (select qr_studio_private.library_owner()));
alter policy "Owners create their codes" on public.qr_studio_codes
  with check (owner_id = (select qr_studio_private.library_owner()));
alter policy "Owners update their codes" on public.qr_studio_codes
  using (owner_id = (select qr_studio_private.library_owner()))
  with check (owner_id = (select qr_studio_private.library_owner()));
alter policy "Owners read their scans" on public.qr_studio_scans
  using (exists (select 1 from public.qr_studio_codes c where c.id = code_id));

-- Preserve printed links and their history even for direct Data API clients.
revoke update, delete, truncate, references, trigger on public.qr_studio_codes from public, anon, authenticated;
grant update (name, destination, event, book, placement, status, expires_at, design, utm, updated_at, archived_at)
  on public.qr_studio_codes to authenticated;
revoke insert, update, delete, truncate, references, trigger on public.qr_studio_scans from public, anon, authenticated;
