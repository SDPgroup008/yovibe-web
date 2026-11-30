-- Read-only postflight for platform-pricing-additive.sql.
select commission_percent, service_fee_enabled, uganda_service_fee_mode, service_fee_percent, updated_at
from public.platform_pricing_settings where id = 'default';

select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and ((table_name = 'tickets' and column_name in ('customer_service_fee','customer_total_paid','commission_percent'))
    or (table_name = 'ticket_installment_plans' and column_name in ('customer_service_fee_total','commission_percent')))
order by table_name, ordinal_position;

select c.relname as table_name, c.relrowsecurity as rls_enabled,
  has_table_privilege('anon', c.oid, 'select') as anon_can_read,
  has_table_privilege('authenticated', c.oid, 'update') as authenticated_can_update,
  has_table_privilege('service_role', c.oid, 'select') as service_can_read
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('platform_pricing_settings','platform_pricing_settings_audit')
order by c.relname;
