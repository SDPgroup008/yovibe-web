"use client";

import type React from "react";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import { supabase } from "../config/supabase";
import SupabaseService from "../services/SupabaseService";
import AnalyticsService from "../services/AnalyticsService";
import type { User } from "../models/User";
import { AppState, Platform, Dimensions } from "react-native";
import { suppressGoogleOneTapAfterSignOut } from "../utils/googleOneTap";

// Responsive context enhancements
const { width: screenWidth } = Dimensions.get('window');
const isSmallDevice = screenWidth < 380;
const isTablet = screenWidth >= 768;

export type RedirectIntent = {
  routeName: string;
  params?: Record<string, unknown>;
};

interface AuthContextType {
  user: User | null;
  hasSession: boolean;
  /** legacy name kept for existing consumers */
  isLoading: boolean;
  /** new/alternate name some consumers expect */
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (
    email: string,
    password: string,
    userType: "regular_user" | "club_owner" | "admin"
  ) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signInWithGoogleIdToken: (credential: string, nonce: string) => Promise<void>;
  signOut: () => Promise<void>;
  updateProfile: (data: { displayName?: string; photoURL?: string }) => Promise<void>;
  setRedirectIntent: (intent: RedirectIntent) => void;
  consumeRedirectIntent: () => RedirectIntent | null;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};

interface AuthProviderProps {
  children: ReactNode;
}

const REDIRECT_INTENT_KEY = "yovibe_redirect_intent_v1";
// Allow normal mobile and concurrent-page latency without falsely degrading an
// authenticated user into guest state. Supabase requests can legitimately take
// more than 1.5 seconds during a cold start or a bounded load test.
const AUTH_PROFILE_TIMEOUT_MS = 8000;

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const userRef = useRef<User | null>(null);
  const [operationLoading, setIsLoading] = useState(false);
  const [resolvingProfile, setResolvingProfile] = useState(true);
  const [hasSession, setHasSession] = useState(false);
  const isLoading = operationLoading || resolvingProfile;

  // Keep userRef in sync with state
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  // Track analytics session
  const sessionIdRef = useRef<string | null>(null);
  const analyticsIdentityRef = useRef<string | null>(null);

  const withTimeout = async <T,>(promise: Promise<T>, timeoutMs: number, errorMessage: string): Promise<T> => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error(errorMessage)), timeoutMs);
        }),
      ]);
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }
  };

  useEffect(() => {
    let mounted = true;
    let activeUid: string | null | undefined;
    let pendingUid: string | null = null;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' && Platform.OS === 'web') suppressGoogleOneTapAfterSignOut();
      const uid = session?.user.id ?? null;
      setHasSession(!!uid);
      if (uid === activeUid && (uid === null || pendingUid === uid || userRef.current?.uid === uid)) return;
      activeUid = uid;
      const version = ++generation;
      if (timer) { clearTimeout(timer); timer = null; }
      pendingUid = null;
      if (!session?.user) {
        userRef.current = null;
        setUser(null);
        setResolvingProfile(false);
        return;
      }
      if (userRef.current?.uid === uid) { setResolvingProfile(false); return; }
      const authUser = session.user;
      userRef.current = null;
      setUser(null);
      setResolvingProfile(true);
      pendingUid = uid;
      // Supabase can hold its auth lock during this callback. Defer all requests.
      timer = setTimeout(() => {
        timer = null;
        if (!mounted || generation !== version) return;
        void withTimeout(SupabaseService.ensureUserProfile(authUser), AUTH_PROFILE_TIMEOUT_MS,
          `Auth profile resolution timed out after ${AUTH_PROFILE_TIMEOUT_MS}ms`)
          .then((profile) => {
            if (mounted && generation === version) { userRef.current = profile; setUser(profile); }
          })
          .catch(() => {
            if (mounted && generation === version) {
              console.error('AuthContext: Failed to ensure user profile');
              userRef.current = null;
              setUser(null);
            }
          })
          .finally(() => {
            if (mounted && generation === version) { pendingUid = null; setResolvingProfile(false); }
          });
      }, 0);
    });
    return () => {
      mounted = false;
      generation++;
      if (timer) clearTimeout(timer);
      subscription?.unsubscribe();
    };
  }, []);

  // Start only after the initial auth state is resolved. This prevents the
  // historical guest-then-account duplicate created during application boot.
  useEffect(() => {
    if (isLoading) return;
    let cancelled = false;
    const platform = Platform.OS === 'web' ? 'web' : 'mobile';
    const synchronize = async () => {
      try {
        if (!sessionIdRef.current) {
          sessionIdRef.current = await AnalyticsService.startSession(user?.id || null, platform);
        } else if (user?.id && !analyticsIdentityRef.current) {
          sessionIdRef.current = await AnalyticsService.promoteSession(sessionIdRef.current);
        }
        if (!cancelled) analyticsIdentityRef.current = user?.id || null;
      } catch {
        // Analytics is best-effort and must never block authentication.
      }
    };
    synchronize();
    return () => { cancelled = true; };
  }, [isLoading, user?.id]);

  useEffect(() => {
    const platform = Platform.OS === 'web' ? 'web' : 'mobile';
    let lastTouch = 0;
    const touch = () => {
      if (!sessionIdRef.current || Date.now() - lastTouch < 60000) return;
      lastTouch = Date.now();
      AnalyticsService.touchSession(sessionIdRef.current, platform)
        .then((sessionId) => { sessionIdRef.current = sessionId; })
        .catch(() => undefined);
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const events = ['pointerdown', 'keydown', 'scroll', 'focus'];
      events.forEach((name) => window.addEventListener(name, touch, { passive: true }));
      const onVisibility = () => { if (document.visibilityState === 'visible') touch(); };
      document.addEventListener('visibilitychange', onVisibility);
      return () => { events.forEach((name) => window.removeEventListener(name, touch)); document.removeEventListener('visibilitychange', onVisibility); };
    }
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') touch(); });
    return () => subscription.remove();
  }, []);

  useEffect(() => () => {
    if (sessionIdRef.current) AnalyticsService.endSession(sessionIdRef.current).catch(() => undefined);
  }, []);

  const signIn = async (email: string, password: string) => {
    setIsLoading(true);
    /* console.log("AuthContext: Starting sign in for:", email); */
    try {
      await SupabaseService.signIn(email, password);
      /* console.log("AuthContext: Sign in successful"); */
      // onAuthStateChange will populate user - wait a moment for the listener to fire
      /* console.log("AuthContext: Waiting for onAuthStateChange to fire..."); */
    } catch (error) {
      console.error("AuthContext: Sign in failed:", error);
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  const signUp = async (
    email: string,
    password: string,
    userType: "regular_user" | "club_owner" | "admin"
  ) => {
    if (!userType) {
      throw new Error("User type is required. Please select a user type during signup.")
    }
    setIsLoading(true);
    try {
      await SupabaseService.signUp(email, password, userType);
    } catch (error) {
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  const signInWithGoogle = async () => {
    setIsLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        },
      });
      if (error) throw error;
    } catch (error) {
      console.error("AuthContext: Google sign-in failed:", error);
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  const signInWithGoogleIdToken = useCallback(async (credential: string, nonce: string) => {
    if (!credential || !nonce) throw new Error('Google credential is missing');
    const { data, error } = await supabase.auth.signInWithIdToken({
      provider: 'google', token: credential, nonce,
    });
    if (error) throw error;
    if (!data.session) throw new Error('Google sign-in did not return a session');
  }, []);

  /**
   * signOut
   *
   * - Performs sign out via SupabaseService.
   * - Clears local user state here so the app can render the unauthenticated main screen.
   * - Does NOT perform any navigation; navigation decisions should be handled by the caller.
   */
  const signOut = async () => {
    if (Platform.OS === 'web') suppressGoogleOneTapAfterSignOut();
    setIsLoading(true);
    try {
      // console.log("AuthContext: Signing out...");
      if (sessionIdRef.current) {
        await AnalyticsService.endSession(sessionIdRef.current);
        sessionIdRef.current = null;
      }
      AnalyticsService.rotateGuestVisitorId();
      analyticsIdentityRef.current = null;
      await SupabaseService.signOut();
      // Clear local user state explicitly so UI can immediately reflect unauthenticated state.
      setUser(null);
      // console.log("AuthContext: Signed out successfully and local user cleared");
    } catch (error) {
      // console.error("AuthContext: Sign out error:", error);
      // Ensure local state is cleared even if signOut failed at the service level
      setUser(null);
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  const updateProfile = async (data: { displayName?: string; photoURL?: string }) => {
    if (!user) throw new Error("No user logged in");
    await SupabaseService.updateUserProfile(user.id, data);
    setUser({ ...user, ...data });
  };

  // --- Soft-auth redirect intent helpers ---
  const setRedirectIntent = (intent: RedirectIntent) => {
    try {
      sessionStorage.setItem(REDIRECT_INTENT_KEY, JSON.stringify(intent));
      // console.log("AuthContext: Redirect intent saved", intent);
    } catch (err) {
      // console.warn("AuthContext: Failed to save redirect intent", err);
    }
  };

  const consumeRedirectIntent = (): RedirectIntent | null => {
    try {
      const raw = sessionStorage.getItem(REDIRECT_INTENT_KEY);
      if (!raw) return null;
      sessionStorage.removeItem(REDIRECT_INTENT_KEY);
      const parsed = JSON.parse(raw) as RedirectIntent;
      // console.log("AuthContext: Redirect intent consumed", parsed);
      return parsed;
    } catch (err) {
      // console.warn("AuthContext: Failed to consume redirect intent", err);
      return null;
    }
  };

  const value: AuthContextType = {
    user,
    hasSession,
    isLoading,
    // Provide the alternate property name expected elsewhere
    loading: isLoading,
    signIn,
    signUp,
    signInWithGoogle,
    signInWithGoogleIdToken,
    signOut,
    updateProfile,
    setRedirectIntent,
    consumeRedirectIntent,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
