begin;
create table public.event_platform_pricing (
  event_slug text primary key references public.events(slug),
  commission_percent smallint not null check (commission_percent between 8 and 15),
  service_fee_enabled boolean not null,
  uganda_service_fee_mode text not null check (uganda_service_fee_mode in ('percentage','tiered')),
  service_fee_percent numeric not null default 4 check (service_fee_percent = 4),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now()
);
create table public.event_platform_pricing_audit (
  id bigint generated always as identity primary key,
  event_slug text not null references public.events(slug),
  changed_by uuid not null references auth.users(id),
  previous_settings jsonb, next_settings jsonb, changed_at timestamptz not null default now()
);
alter table public.event_platform_pricing enable row level security;
alter table public.event_platform_pricing_audit enable row level security;
revoke all on public.event_platform_pricing, public.event_platform_pricing_audit from public, anon, authenticated;
grant select on public.event_platform_pricing, public.event_platform_pricing_audit to service_role;
create function public.set_event_platform_pricing(p_slug text, p_settings jsonb, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare previous jsonb;
begin
  perform pg_advisory_xact_lock(hashtext(p_slug));
  select to_jsonb(s) into previous from public.event_platform_pricing s where event_slug = p_slug;
  if p_settings is null then
    delete from public.event_platform_pricing where event_slug = p_slug;
  else
    insert into public.event_platform_pricing(event_slug,commission_percent,service_fee_enabled,uganda_service_fee_mode,service_fee_percent,updated_by)
    values (p_slug,(p_settings->>'commissionPercent')::smallint,(p_settings->>'serviceFeeEnabled')::boolean,p_settings->>'ugandaServiceFeeMode',4,p_actor)
    on conflict (event_slug) do update set commission_percent=excluded.commission_percent, service_fee_enabled=excluded.service_fee_enabled,
      uganda_service_fee_mode=excluded.uganda_service_fee_mode, service_fee_percent=4, updated_by=p_actor, updated_at=now();
  end if;
  insert into public.event_platform_pricing_audit(event_slug,changed_by,previous_settings,next_settings) values(p_slug,p_actor,previous,p_settings);
end $$;
revoke all on function public.set_event_platform_pricing(text,jsonb,uuid) from public, anon, authenticated;
grant execute on function public.set_event_platform_pricing(text,jsonb,uuid) to service_role;
commit;
