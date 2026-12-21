-- ASH-1085: distinguish visits that can carry a signed live Books reference
-- from all other QR visits. Existing scans and legacy scanner inserts retain
-- false. Ownership and service-only scan write permissions remain in force.
alter table public.qr_studio_scans
  add column books_attribution_eligible boolean not null default false;
