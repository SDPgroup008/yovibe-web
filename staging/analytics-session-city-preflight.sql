-- Read-only staging inspection before the additive city migration.
select to_regclass('public.analytics_sessions') as sessions_table,
       to_regclass('public.analytics_visitor_profiles') as profiles_table,
       to_regprocedure('public.record_analytics_session(text,text,uuid,text,text)') as session_function;
select column_name, data_type, is_nullable from information_schema.columns
where table_schema = 'public' and table_name = 'analytics_sessions'
  and column_name in ('id', 'start_time', 'canonical_visitor_key', 'country_code', 'city')
order by ordinal_position;
