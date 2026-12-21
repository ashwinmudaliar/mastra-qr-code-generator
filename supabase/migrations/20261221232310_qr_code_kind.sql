-- ASH-1085. A code's reporting category is independent of its event or placement label.
alter table public.qr_studio_codes
  add column code_kind text not null default 'event'
  constraint qr_studio_codes_kind_check check (code_kind in ('event', 'permanent_book_cover')),
  add column legacy_printed_url text not null default ''
  check (char_length(legacy_printed_url) <= 4096 and (legacy_printed_url = '' or legacy_printed_url ~ '^https://'));

-- Backfill explicit book-cover metadata already recorded in the library. This matches
-- the permanent title-specific covers and preserves each existing code identity.
update public.qr_studio_codes
set code_kind = 'permanent_book_cover'
where placement = 'Back of book'
  and utm->>'source' = 'book'
  and book in ('Principles of Building AI Agents', 'Patterns for Building AI Agents', 'Agents in Production');

-- The shared library migration restricts authenticated column-level updates.
grant update (code_kind, legacy_printed_url) on public.qr_studio_codes to authenticated;
