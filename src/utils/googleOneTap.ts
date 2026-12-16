// Google owns the account picker; only its signed credential is sent to Supabase.
export interface GoogleIdentity {
  initialize: (options: {
    client_id: string;
    callback: (response: { credential?: string }) => void;
    nonce: string;
    auto_select: boolean;
    context: 'signin';
    itp_support: boolean;
  }) => void;
  prompt: () => void;
  cancel: () => void;
  disableAutoSelect: () => void;
}

const SESSION_KEY = 'yovibe_google_signin_prompt_seen_v2';
let attemptedInMemory = false;
let sdkPromise: Promise<GoogleIdentity> | null = null;

export function getGoogleIdentity(): GoogleIdentity | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { google?: { accounts?: { id?: GoogleIdentity } } }).google?.accounts?.id;
}

export function hasAttemptedGoogleOneTap(): boolean {
  if (attemptedInMemory) return true;
  try {
    return typeof window !== 'undefined' && window.sessionStorage.getItem(SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

export function markGoogleOneTapAttempted(): void {
  attemptedInMemory = true;
  try {
    if (typeof window !== 'undefined') window.sessionStorage.setItem(SESSION_KEY, '1');
  } catch { /* Storage can be unavailable in private browsing. */ }
}

export function suppressGoogleOneTapAfterSignOut(): void {
  markGoogleOneTapAttempted();
  try { getGoogleIdentity()?.disableAutoSelect(); } catch { /* Optional SDK cleanup. */ }
}

export function isGoogleOneTapLanding(path: string, search: string, hash: string): boolean {
  if (path !== '/' && path !== '/events') return false;
  const authKeys = ['code', 'error', 'error_code', 'error_description', 'access_token', 'refresh_token', 'token_hash', 'returnTo'];
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  return !authKeys.some((key) => query.has(key) || fragment.has(key));
}

export async function createGoogleNonce(cryptoProvider: Crypto): Promise<{ raw: string; hashed: string }> {
  if (!cryptoProvider?.getRandomValues || !cryptoProvider.subtle) throw new Error('Secure browser crypto is unavailable');
  const bytes = cryptoProvider.getRandomValues(new Uint8Array(32));
  const raw = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const digest = await cryptoProvider.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  const hashed = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { raw, hashed };
}

export function loadGoogleIdentity(): Promise<GoogleIdentity> {
  const existing = getGoogleIdentity();
  if (existing) return Promise.resolve(existing);
  if (sdkPromise) return sdkPromise;
  if (typeof document === 'undefined') return Promise.reject(new Error('Browser unavailable'));

  const loading = new Promise<GoogleIdentity>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    const timeout = window.setTimeout(() => fail(), 12000);
    const fail = () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error('Google sign-in is unavailable'));
    };
    script.onerror = fail;
    script.onload = () => {
      const identity = getGoogleIdentity();
      if (!identity) { fail(); return; }
      window.clearTimeout(timeout);
      resolve(identity);
    };
    document.head.appendChild(script);
  });
  sdkPromise = loading.catch((error) => { sdkPromise = null; throw error; });
  return sdkPromise;
}
