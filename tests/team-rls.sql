-- Run as an administrator. Only the transaction sees this fictional library.
begin;
with fixtures(n, email) as (values
  (1, 'qr-test-owner@mastra.ai'), (2, 'qr-test-member@mastra.ai'),
  (3, 'qr-test-outside@mastra.ai.invalid'), (4, 'qr-test-unverified@mastra.ai'),
  (5, 'qr-test-mismatch@mastra.ai'), (6, 'qr-test-metadata@mastra.ai'),
  (7, 'qr-test-unconfirmed@mastra.ai'), (8, 'qr-test-subdomain@sub.mastra.ai'),
  (9, 'qr-test-provider@mastra.ai')
), users_created as (
  insert into auth.users (id, aud, role, email, email_confirmed_at, is_anonymous,
                          raw_app_meta_data, raw_user_meta_data)
  select ('50000000-0000-4000-8000-00000000000' || n)::uuid, 'authenticated', 'authenticated',
         email, case when n <> 7 then now() end, false, '{"provider":"google"}',
         jsonb_build_object('email', email, 'email_verified', true, 'provider', 'google')
  from fixtures returning id, email
)
insert into auth.identities (user_id, provider_id, provider, identity_data)
select u.id, u.id::text, case when n = 9 then 'github' else 'google' end,
       jsonb_build_object('sub', u.id, 'email_verified', n <> 4,
         'email', case when n = 5 then 'qr-test-different@mastra.ai' else u.email end)
from users_created u join fixtures f on f.email = u.email where n <> 6;

insert into qr_studio_private.team_library(owner_id) values ('50000000-0000-4000-8000-000000000001')
on conflict (singleton) do update set owner_id = excluded.owner_id;

insert into public.qr_studio_workspaces (id, name) values ('50000000-0000-4000-8000-000000000010', 'Team RLS private');
insert into public.qr_studio_codes (id, owner_id, private_workspace_id, slug, name, destination) values
  ('50000000-0000-4000-8000-000000000013', '50000000-0000-4000-8000-000000000003', null, 'teamrls00003', 'Other', 'https://example.invalid'),
  ('50000000-0000-4000-8000-000000000014', null, '50000000-0000-4000-8000-000000000010', 'teamrls00004', 'Private', 'https://example.invalid');

set local role authenticated;
set local request.jwt.claims = '{"sub":"50000000-0000-4000-8000-000000000001","role":"authenticated"}';
insert into public.qr_studio_codes (id, owner_id, slug, name, destination)
values ('50000000-0000-4000-8000-000000000011', auth.uid(), 'teamrls00001', 'Owner code', 'https://example.invalid');
reset role;
insert into public.qr_studio_scans(code_id) values
  ('50000000-0000-4000-8000-000000000011'), ('50000000-0000-4000-8000-000000000013'), ('50000000-0000-4000-8000-000000000014');

set local role authenticated;
set local request.jwt.claims = '{"sub":"50000000-0000-4000-8000-000000000002","role":"authenticated"}';
do $$
declare
  library constant uuid := '50000000-0000-4000-8000-000000000001';
  original constant uuid := '50000000-0000-4000-8000-000000000011';
begin
  if (select count(*) from public.qr_studio_codes) <> 1 or
     (select count(*) from public.qr_studio_scans) <> 1 then raise exception 'Member scope incorrect'; end if;
  insert into public.qr_studio_codes (id, owner_id, slug, name, destination)
  values ('50000000-0000-4000-8000-000000000012', library, 'teamrls00002', 'Member code', 'https://example.invalid');
  update public.qr_studio_codes set destination = 'https://example.invalid/edited' where id = original;
  if not found then raise exception 'Member edit denied'; end if;
  update public.qr_studio_codes set code_kind = 'permanent_book_cover', legacy_printed_url = 'https://qr.example.invalid/printed' where id = original;
  if not found then raise exception 'Member cover metadata edit denied'; end if;
  begin
    update public.qr_studio_codes set code_kind = 'invalid' where id = original;
    raise exception 'Invalid code type accepted';
  exception when check_violation then null; end;
  update public.qr_studio_codes set archived_at = now(), status = 'paused' where id = original;
  if not found or not exists (select from public.qr_studio_scans where code_id = original)
    then raise exception 'Member archive or scan history failed'; end if;
  update public.qr_studio_codes set archived_at = null where id = original and archived_at is not null;
  if not found then raise exception 'Member restore denied'; end if;

  update public.qr_studio_codes set name = 'Forbidden', code_kind = 'permanent_book_cover'
    where id in ('50000000-0000-4000-8000-000000000013', '50000000-0000-4000-8000-000000000014');
  if found then raise exception 'Member edited an unrelated code'; end if;
  begin
    insert into public.qr_studio_codes (owner_id, slug, name, destination)
    values (auth.uid(), 'teamrls00005', 'Personal', 'https://example.invalid');
    raise exception 'Member created a personal code outside the scan scope';
  exception when insufficient_privilege then null; end;
  begin
    update public.qr_studio_codes set owner_id = auth.uid() where id = original;
    raise exception 'Member reassigned the shared code';
  exception when insufficient_privilege then null; end;
  begin
    update public.qr_studio_codes set slug = 'teamrls00006' where id = original;
    raise exception 'Member changed a printed slug';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.qr_studio_codes where id = original;
    raise exception 'Member retained DELETE privilege';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.qr_studio_scans(code_id) values (original);
    raise exception 'Member inserted a scan';
  exception when insufficient_privilege then null; end;
end $$;

set local request.jwt.claims = '{"sub":"50000000-0000-4000-8000-000000000001","role":"authenticated"}';
do $$
begin
  if (select count(*) from public.qr_studio_codes) <> 2 or
     not exists (select from public.qr_studio_codes c join public.qr_studio_scans s on c.id = s.code_id
       where c.slug = 'teamrls00001' and c.status = 'paused' and c.archived_at is null
       and c.destination = 'https://example.invalid/edited')
    then raise exception 'Owner did not see member changes or scan history'; end if;
  update public.qr_studio_codes set name = 'Owner edit' where id = '50000000-0000-4000-8000-000000000012';
  if not found then raise exception 'Owner cannot edit member code'; end if;

  for n in 3..9 loop
    perform set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'sub', '50000000-0000-4000-8000-00000000000' || n)::text, true);
    if exists (select from public.qr_studio_codes) or exists (select from public.qr_studio_scans)
      then raise exception 'Invalid identity % could read codes or scans', n; end if;
    begin
      insert into public.qr_studio_codes (owner_id, slug, name, destination)
      values ('50000000-0000-4000-8000-000000000001', 'teamrls00007', 'Forbidden', 'https://example.invalid');
      raise exception 'Invalid identity % created a shared code', n;
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
reset role;
set local role anon;
do $$
begin
  if has_table_privilege('public.qr_studio_codes', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') or
     has_table_privilege('public.qr_studio_scans', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
    then raise exception 'Anonymous database access is enabled'; end if;
end $$;
reset role;
rollback;
select 'Shared QR Studio RLS checks passed and fixtures rolled back' as result;
