import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getSessionUser, GUEST_KEY, guestToken, onSessionChange, refreshSession, SessionUser, Trial,
} from '../api/client';
import { authApi, guestApi } from '../api/endpoints';

export type Role = 'anonymous' | 'guest' | 'user' | 'admin';

interface AuthState {
  /** false until the startup refresh (cookie) has finished. */
  ready: boolean;
  user: SessionUser | null;
  role: Role;
  /** A paused trial is not used until `continueGuest`, so signing out never turns into Guest (ch.82). */
  trial: Trial;
  /** Why the startup check got no answer (not a sign-out: the cookie may still be valid). */
  checkError: unknown;
  /** Repeat the startup check. */
  checkSession: () => Promise<void>;
  /** The account that replaced this tab's account (signed in from another tab). */
  switchedTo: string | null;
  dismissSwitch: () => void;
  /** Changes when the pages must start again without the previous account's data. */
  pageKey: number;
  login: (email: string, password: string) => ReturnType<typeof authApi.login>;
  logout: () => Promise<void>;
  startGuest: () => Promise<void>;
  /** Go back to the trial that a sign-in on this browser paused. */
  continueGuest: () => void;
  endGuest: () => Promise<void>;
  /** Forget a guest token the server rejected (expired trial). */
  dropGuest: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<SessionUser | null>(getSessionUser());
  const [ready, setReady] = useState(false);
  const [trial, setTrial] = useState(guestToken.trial);

  const [checkError, setCheckError] = useState<unknown>(null);
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  const [pageKey, setPageKey] = useState(0);
  const shown = useRef(getSessionUser());
  /** The startup check has ended (with or without an answer). */
  const started = useRef(false);

  useEffect(() => onSessionChange((next, viaRefresh) => {
    const previous = shown.current;
    shown.current = next;
    setUser(next);
    setTrial(guestToken.trial());
    setCheckError(null);
    if (previous?.email === next?.email) return;
    setSwitchedTo(viaRefresh && previous && next ? next.email : null);
    // Signing in during the startup check replaces nobody: public pages may already be loading.
    if (!previous && !started.current) return;
    // Nothing of the previous account (or Guest) may stay: neither the cache nor form fields.
    queryClient.clear();
    // Signing in here keeps the sign-in page, which still has a message to show.
    if (viaRefresh || !next) setPageKey((key) => key + 1);
  }), [queryClient]);

  // Another tab started, ended, paused or continued the trial.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      setTrial(guestToken.trial());
      if (getSessionUser() || (event.key !== null && event.key !== GUEST_KEY)) return;
      queryClient.clear();
      setPageKey((key) => key + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [queryClient]);

  const checkSession = useCallback(async () => {
    try {
      await refreshSession();
      setCheckError(null);
    } catch (error) {
      setCheckError(error);
    } finally {
      started.current = true;
    }
  }, []);

  const dismissSwitch = useCallback(() => setSwitchedTo(null), []);

  useEffect(() => {
    // Reload or new tab: the access token is gone, the HttpOnly cookie is not.
    // refreshSession() is single-flight, so StrictMode's double effect is safe.
    let alive = true;
    void checkSession().finally(() => {
      if (alive) setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [checkSession]);

  const login = useCallback(
    async (email: string, password: string) => {
      const tokens = await authApi.login(email, password);
      queryClient.clear();
      return tokens;
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    await authApi.logout();
    queryClient.clear();
  }, [queryClient]);

  const startGuest = useCallback(async () => {
    const replaced = guestToken.get() !== null;
    await guestApi.start();
    setTrial(guestToken.trial());
    queryClient.clear();
    if (replaced) setPageKey((key) => key + 1); // the open page belongs to the old session
  }, [queryClient]);

  const continueGuest = useCallback(() => {
    guestToken.resume();
    setTrial(guestToken.trial());
    queryClient.clear();
  }, [queryClient]);

  const endGuest = useCallback(async () => {
    try {
      await guestApi.end();
    } catch (error) {
      // For example guest_expired: let the banner show the options that are left.
      void queryClient.invalidateQueries({ queryKey: ['guest-session'] });
      throw error;
    }
    setTrial(guestToken.trial());
    queryClient.clear();
  }, [queryClient]);

  const dropGuest = useCallback(() => {
    guestToken.clear();
    setTrial(guestToken.trial());
    queryClient.clear();
  }, [queryClient]);

  const role: Role = user ? (user.role === 'admin' ? 'admin' : 'user') : trial === 'active' ? 'guest' : 'anonymous';

  const value = useMemo<AuthState>(
    () => ({
      ready, user, role, trial, checkError, checkSession, switchedTo, dismissSwitch, pageKey,
      login, logout, startGuest, continueGuest, endGuest, dropGuest,
    }),
    [ready, user, role, trial, checkError, checkSession, switchedTo, dismissSwitch, pageKey,
      login, logout, startGuest, continueGuest, endGuest, dropGuest],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
