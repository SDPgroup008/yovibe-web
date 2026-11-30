-- Run in the Supabase SQL editor for staging first, then production after
-- staging checkout, payout, and refund verification.
begin;

create table if not exists public.platform_pricing_settings (
  id text primary key check (id = 'default'),
  commission_percent smallint not null default 10 check (commission_percent between 8 and 15),
  service_fee_enabled boolean not null default false,
  uganda_service_fee_mode text not null default 'percentage'
    check (uganda_service_fee_mode in ('percentage', 'tiered')),
  service_fee_percent numeric(5,2) not null default 4 check (service_fee_percent = 4),
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

insert into public.platform_pricing_settings (id, commission_percent, service_fee_enabled, uganda_service_fee_mode, service_fee_percent)
values ('default', 10, false, 'percentage', 4)
on conflict (id) do nothing;

create table if not exists public.platform_pricing_settings_audit (
  id uuid primary key default gen_random_uuid(),
  changed_by uuid not null references auth.users(id),
  previous_settings jsonb not null,
  next_settings jsonb not null,
  changed_at timestamptz not null default now()
);

alter table public.platform_pricing_settings enable row level security;
alter table public.platform_pricing_settings_audit enable row level security;
revoke all on public.platform_pricing_settings from public, anon, authenticated;
revoke all on public.platform_pricing_settings_audit from public, anon, authenticated;
grant select, insert, update on public.platform_pricing_settings to service_role;
grant select, insert on public.platform_pricing_settings_audit to service_role;

alter table public.tickets
  add column if not exists customer_service_fee numeric not null default 0,
  add column if not exists customer_total_paid numeric,
  add column if not exists commission_percent smallint check (commission_percent between 8 and 15);
update public.tickets set customer_total_paid = total_amount where customer_total_paid is null;
-- Historical rows retain their recorded economics; no completed sale is
-- repriced to the new default merely because this column is being added.
update public.tickets
set commission_percent = case
  when total_amount > 0 and round((app_commission / total_amount) * 100) between 8 and 15
    then round((app_commission / total_amount) * 100)::smallint
  else 10
end
where commission_percent is null;
alter table public.tickets alter column customer_total_paid set not null;
alter table public.tickets alter column commission_percent set default 10;
alter table public.tickets alter column commission_percent set not null;

alter table public.ticket_installment_plans
  add column if not exists customer_service_fee_total numeric not null default 0,
  add column if not exists commission_percent smallint check (commission_percent between 8 and 15);
-- All pre-rollout installment plans used the former 15% platform rate.
update public.ticket_installment_plans set commission_percent = 15 where commission_percent is null;
alter table public.ticket_installment_plans alter column commission_percent set default 10;
alter table public.ticket_installment_plans alter column commission_percent set not null;

-- Ticket issuance goes through this security-definer RPC rather than a direct
-- table insert. Keep the existing inventory locking behaviour and additionally
-- persist immutable buyer-charge and commission snapshots from each server row.
create or replace function public.create_tickets_batch(p_event_slug text, p_rows jsonb, p_hold_ids uuid[], p_session_id text, p_installment_plan_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_fee text; v_sold integer; v_max numeric; v_batch_count integer;
  v_table_number integer; v_table_group text; v_conflict boolean; v_ids text[];
  v_row jsonb; v_idx integer; v_resource_type text; v_resource_number integer; v_hold_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext(p_event_slug));
  for v_row, v_idx in select r, ordinality::integer from jsonb_array_elements(p_rows) with ordinality x(r) loop
    v_resource_type := case when (v_row->>'table_number') is not null then 'table' else 'seat' end;
    v_resource_number := case when v_resource_type = 'table' then (v_row->>'table_number')::integer else (v_row->>'seat_number')::integer end;
    if v_resource_number is null then continue; end if;
    v_hold_id := case when p_hold_ids is null or array_length(p_hold_ids, 1) < v_idx then null else p_hold_ids[v_idx] end;
    if exists (select 1 from public.ticket_inventory_holds h where h.event_slug = p_event_slug and h.fee_type = v_row->>'entry_fee_type'
      and h.resource_type = v_resource_type and h.resource_number = v_resource_number and h.status = 'active' and not (
        h.id = v_hold_id and ((h.hold_kind = 'checkout' and p_session_id is not null and h.session_id = p_session_id)
          or (h.hold_kind = 'installment' and p_installment_plan_id is not null and h.installment_plan_id = p_installment_plan_id))
        or (h.hold_kind = 'installment' and p_installment_plan_id is not null and h.installment_plan_id = p_installment_plan_id)
      )) then raise exception 'HOLD_TAKEN'; end if;
    if exists (select 1 from public.tickets t where t.event_slug = p_event_slug and t.entry_fee_type = v_row->>'entry_fee_type'
      and t.status in ('active','used','pending') and ((v_resource_type = 'seat' and case when t.seat_number ~ '^[0-9]+$' then t.seat_number::integer end = v_resource_number and t.table_number is null)
        or (v_resource_type = 'table' and t.table_number = v_resource_number))) then
      if v_resource_type = 'table' then raise exception 'TABLE_TAKEN'; else raise exception 'SEAT_TAKEN'; end if;
    end if;
  end loop;
  for v_table_group, v_table_number in select distinct (r->>'table_group_id'), (r->>'table_number')::integer from jsonb_array_elements(p_rows) r where (r->>'table_number') is not null loop
    select exists (select 1 from public.tickets t where t.event_slug = p_event_slug and t.table_number = v_table_number and t.table_group_id is distinct from v_table_group and t.status in ('active','used','pending')) into v_conflict;
    if v_conflict then raise exception 'TABLE_TAKEN'; end if;
  end loop;
  for v_fee in select distinct (r->>'entry_fee_type') from jsonb_array_elements(p_rows) r loop
    select (f.value->>'maxTickets')::numeric into v_max from public.events e cross join lateral jsonb_array_elements(coalesce(e.entry_fees, '[]'::jsonb)) f where e.slug = p_event_slug and f.value->>'name' = v_fee;
    if v_max is not null then
      select count(*) into v_sold from public.tickets where event_slug = p_event_slug and entry_fee_type = v_fee and status in ('active','used','pending');
      select count(*) into v_batch_count from jsonb_array_elements(p_rows) r where r->>'entry_fee_type' = v_fee;
      if v_sold + v_batch_count > v_max then raise exception 'SOLD_OUT'; end if;
    end if;
  end loop;
  insert into public.tickets (
    id,event_id,event_slug,event_name,venue_name,buyer_id,buyer_name,buyer_email,delivery_email,ticket_ref,buyer_phone,quantity,total_amount,
    table_total_amount,table_size,seat_number,table_number,table_group_id,base_price,late_fee,venue_revenue,app_commission,customer_service_fee,customer_total_paid,commission_percent,purchase_date,
    purchase_deadline,event_start_time,qr_code,qr_code_data_url,buyer_photo_url,photo_upload_token,photo_upload_token_expires_at,status,validation_history,entry_fee_type,is_late_purchase,is_scanned,expires_at,
    payout_eligible,payout_status,payment_id,payment_status,payment_reference,pesapal_transaction_id,pesapal_confirmation_code,pawapay_deposit_id,gateway_fee,payment_method,payment_provider,payment_number,payment_name,
    qr_signature,reentry_pass,refunded_amount,refund_status,created_at
  ) select
    r->>'id',r->>'event_id',r->>'event_slug',r->>'event_name',r->>'venue_name',r->>'buyer_id',r->>'buyer_name',r->>'buyer_email',r->>'delivery_email',r->>'ticket_ref',r->>'buyer_phone',(r->>'quantity')::integer,(r->>'total_amount')::double precision,
    (r->>'table_total_amount')::double precision,(r->>'table_size')::integer,r->>'seat_number',(r->>'table_number')::integer,r->>'table_group_id',(r->>'base_price')::double precision,(r->>'late_fee')::double precision,(r->>'venue_revenue')::double precision,(r->>'app_commission')::double precision,
    coalesce((r->>'customer_service_fee')::numeric,0),coalesce((r->>'customer_total_paid')::numeric,(r->>'total_amount')::numeric),coalesce((r->>'commission_percent')::smallint,10),(r->>'purchase_date')::timestamptz,
    (r->>'purchase_deadline')::timestamptz,(r->>'event_start_time')::timestamptz,r->>'qr_code',r->>'qr_code_data_url',r->>'buyer_photo_url',r->>'photo_upload_token',(r->>'photo_upload_token_expires_at')::timestamptz,r->>'status',coalesce(r->'validation_history','[]'::jsonb),r->>'entry_fee_type',coalesce((r->>'is_late_purchase')::boolean,false),coalesce((r->>'is_scanned')::boolean,false),
    (r->>'expires_at')::timestamptz,coalesce((r->>'payout_eligible')::boolean,false),r->>'payout_status',r->>'payment_id',r->>'payment_status',r->>'payment_reference',r->>'pesapal_transaction_id',r->>'pesapal_confirmation_code',r->>'pawapay_deposit_id',(r->>'gateway_fee')::numeric,r->>'payment_method',r->>'payment_provider',r->>'payment_number',r->>'payment_name',
    r->>'qr_signature',coalesce(r->'reentry_pass','null'::jsonb),coalesce((r->>'refunded_amount')::numeric,0),coalesce(r->>'refund_status','none'),now()
  from jsonb_array_elements(p_rows) r;
  select coalesce(array_agg(r->>'id'),'{}'::text[]) into v_ids from jsonb_array_elements(p_rows) r;
  if p_hold_ids is not null then update public.ticket_inventory_holds set status = 'consumed', updated_at = now() where id = any(p_hold_ids) and status = 'active'; end if;
  if p_session_id is not null then delete from public.seat_holds where session_id = p_session_id and event_slug = p_event_slug; end if;
  if p_installment_plan_id is not null then update public.ticket_installment_plans set reservation_status = 'converted', reservation_expires_at = null, updated_at = now() where id = p_installment_plan_id; end if;
  return to_jsonb(v_ids);
end;
$$;

commit;
