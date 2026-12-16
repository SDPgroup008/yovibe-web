import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockAuth = {
  user: null, hasSession: false, loading: false,
  signInWithGoogle: jest.fn(async () => {}),
  signInWithGoogleIdToken: jest.fn(async (_token: string, _nonce: string) => {}),
};
const mockGoogle = { initialize: jest.fn(), prompt: jest.fn(), cancel: jest.fn() };
let mockSeen = false;
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => mockAuth }));
jest.mock('../URLRouter', () => ({ useRouter: () => ({ currentPath: '/' }) }));
jest.mock('../googleOneTap', () => ({
  hasAttemptedGoogleOneTap: () => mockSeen,
  markGoogleOneTapAttempted: () => { mockSeen = true; },
  isGoogleOneTapLanding: (path: string) => path === '/',
  loadGoogleIdentity: async () => mockGoogle,
  createGoogleNonce: async () => ({ raw: 'raw', hashed: 'hashed' }),
}));

let Overlay: typeof import('../../components/auth/GoogleOneTap.web').default;
let createRoot: typeof import('react-dom/client').createRoot;
let root: Root;
const originalClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
const globals = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MouseEvent'] as const;
const descriptors = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
let dom: any;

beforeAll(() => {
  const { JSDOM } = require('jsdom');
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://yovibe.net/' });
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID = 'test-client';
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = require('react-dom/client').createRoot;
  Overlay = require('../../components/auth/GoogleOneTap.web').default;
});
beforeEach(() => {
  mockSeen = false;
  jest.clearAllMocks();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});
afterAll(() => {
  if (originalClientId === undefined) delete process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
  else process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID = originalClientId;
  dom.window.close();
  globals.forEach((key, index) => {
    const descriptor = descriptors[index];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  });
  delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
});

describe('Google sign-in presentation', () => {
  it('overlays mobile content and starts the existing OAuth flow on Continue', async () => {
    await act(async () => { root.render(<Overlay />); });
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.style.position).toBe('fixed');
    expect(dialog.textContent).toContain('Sign in to YoVibe with Google');
    expect(dialog.textContent).not.toContain('Sign-in options');
    expect(mockGoogle.prompt).not.toHaveBeenCalled();
    await act(async () => { (Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Continue') as HTMLButtonElement).click(); });
    expect(mockAuth.signInWithGoogle).toHaveBeenCalledTimes(1);
  });

  it('closes the mobile overlay without opening Google', async () => {
    await act(async () => { root.render(<Overlay />); });
    act(() => (document.querySelector('[aria-label="Close Google sign-in"]') as HTMLButtonElement).click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mockAuth.signInWithGoogle).not.toHaveBeenCalled();
  });

  it('retains desktop One Tap without a page banner', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    await act(async () => { root.render(<Overlay />); });
    expect(mockGoogle.prompt).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
