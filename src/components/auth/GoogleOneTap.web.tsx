import React, { useEffect, useState, type CSSProperties } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useRouter } from '../../utils/URLRouter';
import {
  createGoogleNonce, hasAttemptedGoogleOneTap, isGoogleOneTapLanding,
  loadGoogleIdentity, markGoogleOneTapAttempted, type GoogleIdentity,
} from '../../utils/googleOneTap';

const clientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim();
type PreparedPrompt = { identity: GoogleIdentity; rawNonce: string; hashedNonce: string };

const noticeStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap',
  gap: '6px 14px', padding: '9px 14px', background: '#182532', color: '#fff',
  fontSize: 13, lineHeight: 1.4, textAlign: 'center', flexShrink: 0,
};
const linkStyle: CSSProperties = { color: '#8deaff', textDecoration: 'underline' };
const buttonStyle: CSSProperties = {
  color: '#8deaff', background: 'transparent', border: '1px solid #547182',
  borderRadius: 6, padding: '4px 9px', cursor: 'pointer', font: 'inherit',
};

/** Google renders the account chooser. This notice stays outside its UI. */
export default function GoogleOneTap() {
  const { user, hasSession, loading, signInWithGoogleIdToken } = useAuth();
  const { currentPath, navigate } = useRouter();
  const [prepared, setPrepared] = useState<PreparedPrompt | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const eligible = !!clientId && !loading && !user && !hasSession && !dismissed && typeof window !== 'undefined'
    && window.self === window.top
    && isGoogleOneTapLanding(currentPath, window.location.search, window.location.hash);

  useEffect(() => {
    if (!eligible || !clientId) { setPrepared(null); return; }
    if (hasAttemptedGoogleOneTap()) return;
    let cancelled = false;
    Promise.all([loadGoogleIdentity(), createGoogleNonce(window.crypto)])
      .then(([identity, nonce]) => {
        if (!cancelled) setPrepared({ identity, rawNonce: nonce.raw, hashedNonce: nonce.hashed });
      })
      .catch(() => { /* The existing Google OAuth button remains available. */ });
    return () => { cancelled = true; };
  }, [eligible]);

  // The notice is committed before asking Google to display its prompt.
  useEffect(() => {
    if (!eligible || !prepared || !clientId || hasAttemptedGoogleOneTap()) return;
    let active = true;
    let received = false;
    markGoogleOneTapAttempted();
    try {
      prepared.identity.initialize({
        client_id: clientId,
        nonce: prepared.hashedNonce,
        auto_select: false,
        context: 'signin',
        itp_support: true,
        callback: ({ credential }) => {
          if (!active || received) return;
          received = true;
          if (!credential) { setFailed(true); return; }
          setSubmitting(true);
          void signInWithGoogleIdToken(credential, prepared.rawNonce)
            .catch(() => { setFailed(true); })
            .finally(() => { setSubmitting(false); });
        },
      });
      prepared.identity.prompt();
    } catch {
      setFailed(true);
    }
    return () => {
      active = false;
      try { prepared.identity.cancel(); } catch { /* SDK may already be closed. */ }
    };
  }, [eligible, prepared, signInWithGoogleIdToken]);

  if (!eligible || !prepared) return null;
  return (
    <div role="region" aria-label="Google sign-in notice" style={noticeStyle}>
      <span>
        {submitting ? 'Signing in with Google…' : failed ? 'Google sign-in was unsuccessful. Use the sign-in options to try again.' : <>
          Continue with Google to sign in or create a YoVibe account. By continuing, you agree to the{' '}
          <a href="/terms" target="_blank" rel="noopener noreferrer" style={linkStyle}>Terms of Service</a> and{' '}
          <a href="/privacy" target="_blank" rel="noopener noreferrer" style={linkStyle}>Privacy Policy</a>.
        </>}
      </span>
      <button type="button" style={buttonStyle} disabled={submitting} onClick={() => { setDismissed(true); navigate('/login'); }}>
        Sign-in options
      </button>
      <button type="button" style={buttonStyle} disabled={submitting} aria-label="Dismiss Google sign-in notice" onClick={() => setDismissed(true)}>
        Dismiss
      </button>
    </div>
  );
}
