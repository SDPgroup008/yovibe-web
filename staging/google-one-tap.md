# Google One Tap setup

The web/PWA landing page uses Google Identity Services. Google controls whether
the account prompt is shown and which accounts it offers. The existing Continue
with Google button remains available if the browser suppresses the prompt.
Native apps are unchanged. No Google client secret belongs in the web bundle.

## Staging first

1. In Google Cloud Console, configure the OAuth consent screen/Google Auth
   Platform branding and create an OAuth client of type **Web application**.
   Add the exact staging origin `https://yovibe-stagging.netlify.app` under
   Authorized JavaScript origins. Add localhost with its actual port only for
   local development. For the existing redirect flow, add the staging Supabase
   callback `https://<project-ref>.supabase.co/auth/v1/callback` as an authorized
   redirect URI. If the app is in testing mode, add the accounts as test users.
2. Enable Google in staging Supabase Auth > Providers and configure the same
   Web client ID and its client secret there. Keep the client secret in
   Supabase, not in `EXPO_PUBLIC_*` or source control. Leave nonce verification
   enabled. Ensure signups are allowed and the existing OAuth redirect URL is
   allowed by the project's Auth URL configuration.
3. Inspect the existing signup trigger in the SQL editor before applying the
   migration:

   ```sql
   select pg_get_functiondef('public.handle_new_user()'::regprocedure);
   select tgname, pg_get_triggerdef(oid)
   from pg_trigger
   where tgrelid = 'auth.users'::regclass and not tgisinternal;
   ```

   `202612160001_google_profile_role.sql` replaces `handle_new_user()` based on
   the existing anonymous-user-safe definition. If your definition differs,
   preserve its other behavior when applying the Google-only role change.
   Run the SQL in staging before enabling the new build. It does not change
   existing users' roles.
4. In Netlify staging environment variables, set
   `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` to the Web client ID (ending in
   `.apps.googleusercontent.com`) for the build context. This ID is public.
   Rebuild and deploy; Expo embeds it at build time.
5. Test a new Google account, an existing account, sign-out, dismissal,
   checkout navigation and the regular Google OAuth button. Check that new
   Google profiles have `user_type = 'regular_user'` and existing roles remain
   unchanged. Test in a supported browser over HTTPS; browser privacy settings
   may suppress One Tap.

## Production

Repeat the configuration for the production Supabase project and add each
production origin (for example `https://yovibe.net` and, if used,
`https://www.yovibe.net`) to the Google client. Apply the reviewed SQL to
production before deploying the corresponding build. Set the production
Netlify variable and rebuild. Separate Google clients per environment are fine
provided each Supabase project uses the matching client ID and secret.

If One Tap does not appear, check the build variable, exact authorized origin,
consent-screen publishing/test-user status, browser privacy settings and any
Content Security Policy blocking Google Identity Services. Use Continue with
Google as the fallback; the site cannot read a browser's Gmail account directly.
