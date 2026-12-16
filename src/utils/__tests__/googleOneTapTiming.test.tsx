import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockAuth = {
  user: null, hasSession: false, loading: false,
  signInWithGoogleIdToken: jest.fn(async (_token: string, _nonce: string) => {}),
};
const mockGoogle = { initialize: jest.fn(), prompt: jest.fn(), cancel: jest.fn() };
let mockSeen = false;
let mockPath = '/';
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => mockAuth }));
jest.mock('../URLRouter', () => ({ useRouter: () => ({ currentPath: mockPath }) }));
jest.mock('../googleOneTap', () => ({
  hasAttemptedGoogleOneTap: () => mockSeen,
  markGoogleOneTapAttempted: () => { mockSeen = true; },
  isGoogleOneTapLanding: (path: string) => path === '/' || path === '/events',
  loadGoogleIdentity: async () => mockGoogle,
  createGoogleNonce: async () => ({ raw: 'raw', hashed: 'hashed' }),
}));

let OneTap: typeof import('../../components/auth/GoogleOneTap.web').default;
let createRoot: typeof import('react-dom/client').createRoot;
let root: Root;
let dom: any;
const start = 1_800_000_000_000;
const originalClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
const globals = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MouseEvent'] as const;
const descriptors = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));

beforeAll(() => {
  // React's async act() uses immediate tasks to flush; leave those real.
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask'] });
  jest.setSystemTime(start);
  const { JSDOM } = require('jsdom');
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://yovibe.net/' });
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID = 'test-client';
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = require('react-dom/client').createRoot;
  OneTap = require('../../components/auth/GoogleOneTap.web').default;
});
beforeEach(() => {
  jest.setSystemTime(start);
  mockSeen = false;
  mockPath = '/';
  mockAuth.loading = false;
  jest.clearAllMocks();
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  jest.clearAllTimers();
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
  jest.useRealTimers();
});

async function advance(ms: number) {
  act(() => { jest.advanceTimersByTime(ms); });
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function render() {
  act(() => { root.render(<OneTap />); });
}

describe('Google One Tap timing', () => {
  it.each([390, 1440])('requests the Google prompt after 10 seconds at width %i', async (width) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    render();
    await advance(9999);
    expect(mockGoogle.prompt).not.toHaveBeenCalled();
    await advance(1);
    expect(mockGoogle.prompt).toHaveBeenCalledTimes(1);
    expect(mockGoogle.initialize).toHaveBeenCalledWith(expect.objectContaining({
      client_id: 'test-client', nonce: 'hashed', auto_select: false,
    }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('counts from startup even if auth resolves later', async () => {
    mockAuth.loading = true;
    render();
    await advance(7000);
    mockAuth.loading = false;
    render();
    await advance(2999);
    expect(mockGoogle.prompt).not.toHaveBeenCalled();
    await advance(1);
    expect(mockGoogle.prompt).toHaveBeenCalledTimes(1);
  });

  it('cancels the pending prompt on protected routes', async () => {
    render();
    await advance(5000);
    mockPath = '/checkout';
    render();
    await advance(10000);
    expect(mockGoogle.prompt).not.toHaveBeenCalled();
  });

  it('does not prompt again when already attempted', async () => {
    mockSeen = true;
    await act(async () => { root.render(<OneTap />); });
    await advance(10000);
    expect(mockGoogle.prompt).not.toHaveBeenCalled();
  });
});
