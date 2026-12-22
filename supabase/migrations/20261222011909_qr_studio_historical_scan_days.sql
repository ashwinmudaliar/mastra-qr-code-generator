-- Imported external reports are daily counts, independent of native visits.
-- Keep the provider's date and dimension distributions without synthesizing
-- visit IDs, scan times, cross-dimension records, or conversion eligibility.
create table public.qr_studio_historical_scan_days (
  code_id uuid not null references public.qr_studio_codes(id) on delete cascade,
  source text not null check (source = 'qr_code_generator_pro'),
  source_ref text not null check (char_length(source_ref) between 1 and 256),
  source_date date not null,
  scan_count integer not null check (scan_count > 0),
  unique_scan_count integer check (unique_scan_count between 0 and scan_count),
  country_counts jsonb not null default '[]'::jsonb check (jsonb_typeof(country_counts) = 'array'),
  city_counts jsonb not null default '[]'::jsonb check (jsonb_typeof(city_counts) = 'array'),
  operating_system_counts jsonb not null default '[]'::jsonb check (jsonb_typeof(operating_system_counts) = 'array'),
  imported_at timestamptz not null default now(),
  primary key (code_id, source, source_ref, source_date)
);

create index qr_studio_historical_scan_days_code_date_idx
  on public.qr_studio_historical_scan_days (code_id, source_date);

alter table public.qr_studio_historical_scan_days enable row level security;
revoke all on public.qr_studio_historical_scan_days from public, anon, authenticated, service_role;
grant select on public.qr_studio_historical_scan_days to authenticated;
grant select, insert, update on public.qr_studio_historical_scan_days to service_role;
create policy "Owners read historical scan days" on public.qr_studio_historical_scan_days
  for select to authenticated using (exists (select 1 from public.qr_studio_codes c where c.id = code_id));
