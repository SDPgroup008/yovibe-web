-- Read-only preflight for platform-pricing-additive.sql.
-- Run this in the target Supabase SQL editor before the additive migration.
with tables as (
  select unnest(array['events','tickets','ticket_installment_plans','country_payment_attempts']) as table_name
)
select table_name, to_regclass('public.' || table_name) as relation_exists,
  coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.' || table_name)), false) as rls_enabled
from tables order by table_name;

select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name in ('tickets','ticket_installment_plans','country_payment_attempts')
  and column_name in ('total_amount','customer_service_fee','customer_total_paid','commission_percent','customer_service_fee_total','checkout','amount','currency')
order by table_name, ordinal_position;

select p.proname as function_name, pg_get_function_identity_arguments(p.oid) as signature
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'create_tickets_batch';

select count(*) as historic_tickets,
  count(*) filter (where coalesce(total_amount, 0) < 0) as negative_ticket_totals
from public.tickets;
