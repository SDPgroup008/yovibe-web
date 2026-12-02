-- Run in staging after inspecting analytics_sessions; repeatable and additive.
begin;
alter table public.analytics_sessions add column if not exists country_code text;
comment on column public.analytics_sessions.country_code is 'Approximate IP-detected country; NULL means unknown. No IP address is stored.';
commit;
