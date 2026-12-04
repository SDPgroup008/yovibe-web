-- Guard changed fields in venue and event records, including nested JSON.
-- Legacy inline images in unchanged fields do not block unrelated updates.
create or replace function public.reject_embedded_event_venue_images()
returns trigger
language plpgsql
as $$
declare
  item record;
begin
  for item in select key, value from jsonb_each(to_jsonb(new)) loop
    if (tg_op = 'INSERT' or item.value is distinct from (to_jsonb(old) -> item.key))
       and item.value::text ~* 'data:image/' then
      raise exception 'Images must be uploaded to object storage before saving %', item.key;
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists reject_embedded_venue_images on public.venues;
create trigger reject_embedded_venue_images
before insert or update on public.venues
for each row execute function public.reject_embedded_event_venue_images();

drop trigger if exists reject_embedded_event_images on public.events;
create trigger reject_embedded_event_images
before insert or update on public.events
for each row execute function public.reject_embedded_event_venue_images();
