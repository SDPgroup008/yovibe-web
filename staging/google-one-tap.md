# Google sign-in setup

On web/PWA, YoVibe requests Google One Tap 10 seconds after app startup, once
the signed-out state is resolved and the public landing page is active. Google
controls the account chooser, wording and position; it may suppress the prompt
based on browser settings or account state. There is no separate YoVibe banner.
The existing Continue with Google OAuth button remains available. Native apps
are unchanged.

## Staging first

1. In Google Cloud Console, configure Google Auth Platform branding and create
   an OAuth client of type **Web application**. Add
   `https://yovibe-stagging.netlify.app` as an authorized JavaScript origin and
   `https://<project-ref>.supabase.co/auth/v1/callback` as an authorized redirect
   URI for Supabase OAuth. Add localhost with its actual port for local tests.
   In testing mode, add the accounts as test users.
2. Enable Google in staging Supabase Auth > Providers. Enter the Web client ID
   and secret there. Never put the secret in an `EXPO_PUBLIC_*` variable. Leave
   nonce verification enabled and ensure the site's redirect URL is allowed.
3. Set `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` in the staging Netlify build context
   to the public Web client ID. It enables the delayed One Tap prompt on web.
   Rebuild and deploy.
4. If not already applied, inspect the existing signup trigger and run
   `202612160001_google_profile_role.sql` in staging. It preserves the
   anonymous-safe trigger behavior and sets new Google users to `regular_user`.

   ```sql
   select pg_get_functiondef('public.handle_new_user()'::regprocedure);
   select tgname, pg_get_triggerdef(oid)
   from pg_trigger
   where tgrelid = 'auth.users'::regclass and not tgisinternal;
   ```

   If your definition differs, preserve its other behavior when applying the
   Google-only role change. Existing profiles are not modified.
5. Test a new and existing Google account, dismissal, sign-out, checkout and
   the regular Google OAuth button. Browser privacy settings may suppress
   One Tap, especially in Safari or installed PWAs.

## Production

Repeat the configuration for production Supabase and register each production
origin (for example `https://yovibe.net`) in Google Cloud. Apply the reviewed
SQL before deploying the corresponding build, set the production Netlify
variable, and rebuild. Separate clients per environment are fine when each
Supabase project uses its matching client ID and secret.
