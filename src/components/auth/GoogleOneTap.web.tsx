import React, { useEffect, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useRouter } from '../../utils/URLRouter';
import {
  createGoogleNonce, hasAttemptedGoogleOneTap, isGoogleOneTapLanding, loadGoogleIdentity,
  markGoogleOneTapAttempted, type GoogleIdentity,
} from '../../utils/googleOneTap';

// Keep the existing deployment opt-in. OAuth credentials stay in Supabase.
const clientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim();

const overlayStyle: CSSProperties = {
  position: 'fixed', top: 'max(10px, env(safe-area-inset-top))', left: '50%',
  transform: 'translateX(-50%)', zIndex: 10000, boxSizing: 'border-box',
  width: 'min(360px, calc(100vw - 24px))', padding: '18px 20px 14px',
  borderRadius: 16, border: '1px solid #41454d', background: '#1b1d21',
  boxShadow: '0 8px 28px rgba(0, 0, 0, .35)', color: '#fff',
  fontFamily: 'system-ui, -apple-system, sans-serif',
};
const closeStyle: CSSProperties = {
  position: 'absolute', top: 5, right: 5, width: 36, height: 36, border: 0,
  background: 'transparent', color: '#c8cbd1', fontSize: 23, cursor: 'pointer',
};
const continueStyle: CSSProperties = {
  width: '100%', minHeight: 42, border: 0, borderRadius: 24, background: '#0b57d0',
  color: '#fff', fontSize: 16, fontWeight: 600, cursor: 'pointer',
};

/** A site-owned overlay; Google's own account chooser is positioned by Google. */
function MobileGoogleSignInOverlay() {
  const { user, hasSession, loading, signInWithGoogle } = useAuth();
  const { currentPath } = useRouter();
  const [visible, setVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const landing = !!clientId && typeof window !== 'undefined' && window.self === window.top
    && isGoogleOneTapLanding(currentPath, window.location.search, window.location.hash);

  useEffect(() => {
    if (!landing || user || hasSession) { setVisible(false); return; }
    if (!loading && !hasAttemptedGoogleOneTap()) {
      markGoogleOneTapAttempted();
      setVisible(true);
    }
  }, [landing, user, hasSession, loading]);

  useEffect(() => {
    if (!visible || submitting) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setVisible(false); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, submitting]);

  const handleContinue = async () => {
    if (submitting) return;
    setSubmitting(true);
    setFailed(false);
    try {
      await signInWithGoogle();
    } catch {
      setFailed(true);
    } finally {
      setSubmitting(false);
    }
  };

  if (!visible || !landing || user || hasSession || typeof document === 'undefined') return null;
  return createPortal(
    <section role="dialog" aria-label="Sign in with Google" style={overlayStyle}>
      <button type="button" aria-label="Close Google sign-in" style={closeStyle} disabled={submitting} onClick={() => setVisible(false)}>×</button>
      <div style={{ fontSize: 17, fontWeight: 600, paddingRight: 28, marginBottom: 14 }}>
        Sign in to YoVibe with Google
      </div>
      <button type="button" style={{ ...continueStyle, opacity: submitting ? 0.7 : 1 }} disabled={submitting} onClick={() => void handleContinue()}>
        {submitting ? 'Continuing…' : 'Continue'}
      </button>
      {failed && <p role="alert" style={{ color: '#ffb4ab', fontSize: 13, margin: '8px 0 0' }}>Could not start Google sign-in. Please try again.</p>}
      <p style={{ color: '#b9bdc5', fontSize: 11, lineHeight: 1.4, margin: '10px 0 0' }}>
        By continuing, you agree to the <a href="/terms" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>Terms</a> and <a href="/privacy" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>Privacy Policy</a>.
      </p>
    </section>,
    document.body,
  );
}

/** Keep Google's One Tap on desktop; its placement is controlled by Google. */
function DesktopGoogleOneTap() {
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
    void Promise.all([loadGoogleIdentity(), createGoogleNonce(window.crypto)])
      .then(([google, nonce]) => {
        if (!active || hasAttemptedGoogleOneTap()) return;
        identity = google;
        markGoogleOneTapAttempted();
        google.initialize({
          client_id: clientId, nonce: nonce.hashed, auto_select: false, context: 'signin', itp_support: true,
          callback: ({ credential }) => {
            if (!active || received || !credential) return;
            received = true;
            void signInWithGoogleIdToken(credential, nonce.raw).catch(() => { /* Use the regular sign-in page to retry. */ });
          },
        });
        google.prompt();
      })
      .catch(() => { /* The existing OAuth button remains available. */ });
    return () => {
      active = false;
      try { identity?.cancel(); } catch { /* Optional SDK cleanup. */ }
    };
  }, [eligible, signInWithGoogleIdToken]);
  return null;
}

function isCompactScreen() {
  return typeof window !== 'undefined' && (window.innerWidth <= 1024 || !!window.matchMedia?.('(pointer: coarse)').matches);
}

export default function GoogleOneTap() {
  const [compact, setCompact] = useState(isCompactScreen);
  useEffect(() => {
    const onResize = () => setCompact(isCompactScreen());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return compact ? <MobileGoogleSignInOverlay /> : <DesktopGoogleOneTap />;
}
