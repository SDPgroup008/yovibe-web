-- Run after verifying staging preflight; existing sessions stay unchanged.
begin;
alter table public.analytics_sessions add column if not exists city text;
comment on column public.analytics_sessions.city is 'Approximate IP-detected city; NULL means unknown. No IP address is stored.';
commit;
