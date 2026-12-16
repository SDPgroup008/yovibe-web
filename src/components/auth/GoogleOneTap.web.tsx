import { useEffect, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useRouter } from '../../utils/URLRouter';
import {
  createGoogleNonce, hasAttemptedGoogleOneTap, isGoogleOneTapLanding, loadGoogleIdentity,
  markGoogleOneTapAttempted, type GoogleIdentity,
} from '../../utils/googleOneTap';

const clientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim();
const PROMPT_DELAY_MS = 10_000;

/** Google renders the account chooser and decides its wording and position. */
export default function GoogleOneTap() {
  // The app shell mounts this after its initial loading screen.
  const appStartedAt = useRef(Date.now()).current;
  const { user, hasSession, loading, signInWithGoogleIdToken } = useAuth();
  const { currentPath } = useRouter();
  const eligible = !!clientId && !loading && !user && !hasSession && typeof window !== 'undefined'
    && window.self === window.top
    && isGoogleOneTapLanding(currentPath, window.location.search, window.location.hash);

  useEffect(() => {
    if (!eligible || !clientId || hasAttemptedGoogleOneTap()) return;
    let active = true;
    let identity: GoogleIdentity | undefined;
    let received = false;
    // Warm up the SDK while waiting, so the delay does not include its download.
    const ready = Promise.all([loadGoogleIdentity(), createGoogleNonce(window.crypto)]).catch(() => null);
    const remaining = Math.max(0, Math.min(PROMPT_DELAY_MS, PROMPT_DELAY_MS - (Date.now() - appStartedAt)));
    const timer = window.setTimeout(() => {
      void ready.then((result) => {
        if (!active || !result || hasAttemptedGoogleOneTap()) return;
        const [google, nonce] = result;
        identity = google;
        markGoogleOneTapAttempted();
        try {
          google.initialize({
            client_id: clientId, nonce: nonce.hashed, auto_select: false, context: 'signin', itp_support: true,
            callback: ({ credential }) => {
              if (!active || received || !credential) return;
              received = true;
              void signInWithGoogleIdToken(credential, nonce.raw).catch(() => { /* The OAuth button remains available. */ });
            },
          });
          google.prompt();
        } catch { /* The existing Google sign-in button remains available. */ }
      });
    }, remaining);
    return () => {
      active = false;
      window.clearTimeout(timer);
      try { identity?.cancel(); } catch { /* Optional SDK cleanup. */ }
    };
  }, [appStartedAt, eligible, signInWithGoogleIdToken]);
  return null;
}
