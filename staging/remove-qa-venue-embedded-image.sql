-- Run only against YoVibe staging. Does not delete the venue or R2 objects.
update public.venues
set background_image_url = null
where slug = 'yovibe-qa-certification-venue'
  and background_image_url ~* '^\s*data:image/';
