import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import type { BusinessContext, PermissionCode, Profile } from '@/types/domain';

interface AuthState {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  businesses: BusinessContext[];
  activeBusiness: BusinessContext | null;
  loading: boolean;
  error: string | null;
  isOnline: boolean;
  setActiveBusinessId: (businessId: string) => void;
  hasPermission: (permission: PermissionCode) => boolean;
  hasAnyPermission: (permissions: PermissionCode[]) => boolean;
  refreshContext: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);
const ACTIVE_BIZ_KEY = 'noma.active_business_id';

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [businesses, setBusinesses] = useState<BusinessContext[]>([]);
  const [activeBusinessId, setActiveBusinessIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(ACTIVE_BIZ_KEY);
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const loadUserContext = useCallback(async (currentSession: Session | null) => {
    if (!currentSession?.user) {
      setProfile(null);
      setBusinesses([]);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const [{ data: profileData, error: profileErr }, { data: bizData, error: bizErr }] =
        await Promise.all([
          supabase
            .from('profiles')
            .select('id, dni, display_name, phone, is_active')
            .eq('id', currentSession.user.id)
            .maybeSingle(),
          supabase.rpc('get_my_businesses'),
        ]);

      if (profileErr) throw profileErr;
      if (bizErr) throw bizErr;

      const list = (bizData ?? []) as BusinessContext[];
      setProfile(profileData as Profile | null);
      setBusinesses(list);

      setActiveBusinessIdState((prev) => {
        if (prev && list.some((b) => b.business_id === prev)) return prev;
        const firstId = list[0]?.business_id ?? null;
        if (firstId) {
          try {
            localStorage.setItem(ACTIVE_BIZ_KEY, firstId);
          } catch {
            // ignore storage errors
          }
        }
        return firstId;
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'No se pudo cargar la sesión del negocio.';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      void loadUserContext(data.session);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      void loadUserContext(nextSession);
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [loadUserContext]);

  const setActiveBusinessId = useCallback((businessId: string) => {
    setActiveBusinessIdState(businessId);
    try {
      localStorage.setItem(ACTIVE_BIZ_KEY, businessId);
    } catch {
      // ignore storage errors
    }
  }, []);

  const activeBusiness = useMemo(() => {
    if (!businesses.length) return null;
    return businesses.find((b) => b.business_id === activeBusinessId) ?? businesses[0];
  }, [businesses, activeBusinessId]);

  const permissionSet = useMemo(() => {
    return new Set<PermissionCode>(activeBusiness?.permission_codes ?? []);
  }, [activeBusiness]);

  const hasPermission = useCallback(
    (permission: PermissionCode) => permissionSet.has(permission),
    [permissionSet]
  );

  const hasAnyPermission = useCallback(
    (permissions: PermissionCode[]) => permissions.some((p) => permissionSet.has(p)),
    [permissionSet]
  );

  const refreshContext = useCallback(async () => {
    await loadUserContext(session);
  }, [loadUserContext, session]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    setProfile(null);
    setBusinesses([]);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      session,
      user: session?.user ?? null,
      profile,
      businesses,
      activeBusiness,
      loading,
      error,
      isOnline,
      setActiveBusinessId,
      hasPermission,
      hasAnyPermission,
      refreshContext,
      signOut,
    }),
    [
      session,
      profile,
      businesses,
      activeBusiness,
      loading,
      error,
      isOnline,
      setActiveBusinessId,
      hasPermission,
      hasAnyPermission,
      refreshContext,
      signOut,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
}
