-- Run after verifying the existing handle_new_user trigger definition.
-- Google identities always start as regular users. Existing profiles and roles
-- are untouched; other signup providers retain the existing trigger behavior.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if coalesce(new.is_anonymous, false) then
    return new;
  end if;

  insert into public.users
    (uid, email, user_type, display_name, photo_url, created_at, last_login_at, is_deleted)
  values (
    new.id::text,
    coalesce(new.email, ''),
    case when new.raw_app_meta_data->>'provider' = 'google' then 'regular_user'
         else coalesce(new.raw_user_meta_data->>'user_type', 'regular_user') end,
    coalesce(new.raw_user_meta_data->>'display_name',
             new.raw_user_meta_data->>'name',
             coalesce(split_part(new.email, '@', 1), 'User')),
    coalesce(new.raw_user_meta_data->>'avatar_url',
             new.raw_user_meta_data->>'photo_url'),
    new.created_at,
    now(),
    false
  )
  on conflict (uid) do nothing;
  return new;
end;
$function$;
