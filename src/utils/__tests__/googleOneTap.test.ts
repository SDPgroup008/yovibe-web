import { createHash, webcrypto } from 'node:crypto';
import { describe, expect, it, jest } from '@jest/globals';
import {
  createGoogleNonce, hasAttemptedGoogleOneTap, isGoogleOneTapLanding,
  loadGoogleIdentity, markGoogleOneTapAttempted, suppressGoogleOneTapAfterSignOut,
} from '../googleOneTap';

describe('Google One Tap', () => {
  it('only prompts on public landing pages, never OAuth callbacks or checkout', () => {
    expect(isGoogleOneTapLanding('/', '', '')).toBe(true);
    expect(isGoogleOneTapLanding('/events', '?city=Kampala', '')).toBe(true);
    for (const path of ['/login', '/signup', '/checkout', '/events/test', '/payment-callback']) {
      expect(isGoogleOneTapLanding(path, '', '')).toBe(false);
    }
    for (const [search, hash] of [['?code=abc', ''], ['', '#access_token=abc'], ['?returnTo=checkout', '']]) {
      expect(isGoogleOneTapLanding('/', search, hash)).toBe(false);
    }
  });

  it('generates a fresh nonce and the SHA-256 hex digest expected by Supabase', async () => {
    const first = await createGoogleNonce(webcrypto as unknown as Crypto);
    const second = await createGoogleNonce(webcrypto as unknown as Crypto);
    expect(first.raw).toMatch(/^[a-f0-9]{64}$/);
    expect(first.hashed).toBe(createHash('sha256').update(first.raw).digest('hex'));
    expect(second.raw).not.toBe(first.raw);
    await expect(createGoogleNonce({} as Crypto)).rejects.toThrow('Secure browser crypto');
  });

  it('retries SDK loading after an error and suppresses prompts after sign-out', async () => {
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const storage = new Map<string, string>();
    const disableAutoSelect = jest.fn();
    const fakeWindow = {
      setTimeout, clearTimeout,
      sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
      google: undefined as any,
    };
    const scripts: any[] = [];
    const fakeDocument = {
      createElement: () => ({ remove: jest.fn() }),
      head: { appendChild: (script: unknown) => scripts.push(script) },
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: fakeDocument });
    try {
      const failed = loadGoogleIdentity();
      scripts[0].onerror();
      await expect(failed).rejects.toThrow('Google sign-in is unavailable');
      const retry = loadGoogleIdentity();
      fakeWindow.google = { accounts: { id: { disableAutoSelect } } };
      scripts[1].onload();
      await expect(retry).resolves.toBe(fakeWindow.google.accounts.id);
      expect(hasAttemptedGoogleOneTap()).toBe(false);
      suppressGoogleOneTapAfterSignOut();
      expect(hasAttemptedGoogleOneTap()).toBe(true);
      expect(storage.size).toBe(1);
      expect(disableAutoSelect).toHaveBeenCalledTimes(1);
      markGoogleOneTapAttempted();
    } finally {
      if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
      else Reflect.deleteProperty(globalThis, 'window');
      if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
      else Reflect.deleteProperty(globalThis, 'document');
    }
  });
});
