import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { portalI18n, translateAuthError } from './locales/zh-CN.js';

export interface PortalUserProfile {
  id: string;
  username: string;
  nickname: string;
  localPacksDir: string | null;
  localModsDir?: string | null;
  activePacks: Record<string, string>;
}

export interface AuthCredentialsInput {
  username: string;
  password: string;
  nickname?: string;
}

export interface ProfilePatchInput {
  nickname?: string;
  localPacksDir?: string | null;
  localModsDir?: string | null;
}

export interface AuthContextValue {
  user: PortalUserProfile | null;
  loading: boolean;
  authModalOpen: boolean;
  openAuthModal: () => void;
  closeAuthModal: () => void;
  register: (input: AuthCredentialsInput) => Promise<PortalUserProfile>;
  login: (input: Omit<AuthCredentialsInput, 'nickname'>) => Promise<PortalUserProfile>;
  logout: () => Promise<void>;
  updateProfile: (patch: ProfilePatchInput) => Promise<PortalUserProfile>;
  refreshMe: () => Promise<PortalUserProfile | null>;
}

const DEFAULT_AUTH_CONTEXT: AuthContextValue = {
  user: null,
  loading: false,
  authModalOpen: false,
  openAuthModal: () => {},
  closeAuthModal: () => {},
  register: async () => {
    throw new Error(portalI18n.t('authErrNetwork'));
  },
  login: async () => {
    throw new Error(portalI18n.t('authErrNetwork'));
  },
  logout: async () => {},
  updateProfile: async () => {
    throw new Error(portalI18n.t('authErrNetwork'));
  },
  refreshMe: async () => null,
};

const AuthContext = createContext<AuthContextValue>(DEFAULT_AUTH_CONTEXT);

function getFetch(customFetch?: typeof fetch): typeof fetch | null {
  if (customFetch) return customFetch;
  if (typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis);
  }
  return null;
}

async function parseApiError(response: Response): Promise<Error> {
  const raw = await response.text().catch(() => '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { code?: unknown; message?: unknown };
      if (typeof parsed.code === 'string') {
        return new Error(translateAuthError(parsed.code));
      }
      if (typeof parsed.message === 'string' && parsed.message.trim().length > 0) {
        return new Error(translateAuthError('UNKNOWN', parsed.message));
      }
    } catch {
      // Ignore invalid JSON payloads and fall back to HTTP status text.
    }
  }
  return new Error(translateAuthError('HTTP_ERROR', `HTTP ${response.status}`));
}

export interface AuthProviderProps {
  children: React.ReactNode;
  fetchImpl?: typeof fetch;
  onSessionChanged?: () => void;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({
  children,
  fetchImpl,
  onSessionChanged,
}) => {
  const [user, setUser] = useState<PortalUserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);

  const openAuthModal = useCallback(() => setAuthModalOpen(true), []);
  const closeAuthModal = useCallback(() => setAuthModalOpen(false), []);

  const refreshMe = useCallback(async (): Promise<PortalUserProfile | null> => {
    const fetchFn = getFetch(fetchImpl);
    if (!fetchFn) {
      setUser(null);
      setLoading(false);
      return null;
    }
    try {
      const res = await fetchFn('/api/auth/me', {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        setUser(null);
        return null;
      }
      const data = (await res.json()) as { user?: PortalUserProfile | null };
      const nextUser = data.user ?? null;
      setUser(nextUser);
      return nextUser;
    } catch {
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [fetchImpl]);

  useEffect(() => {
    let active = true;
    const fetchFn = getFetch(fetchImpl);
    if (!fetchFn) {
      setLoading(false);
      return undefined;
    }
    void fetchFn('/api/auth/me', { method: 'GET', credentials: 'same-origin' })
      .then(async (res) => {
        if (!active) return;
        if (!res.ok) {
          setUser(null);
          return;
        }
        const data = (await res.json()) as { user?: PortalUserProfile | null };
        if (active) {
          setUser(data.user ?? null);
        }
      })
      .catch(() => {
        if (active) {
          setUser(null);
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [fetchImpl]);

  const register = useCallback(
    async (input: AuthCredentialsInput): Promise<PortalUserProfile> => {
      const fetchFn = getFetch(fetchImpl);
      if (!fetchFn) {
        throw new Error(portalI18n.t('authErrNetwork'));
      }
      const res = await fetchFn('/api/auth/register', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: input.username.trim(),
          password: input.password,
          ...(input.nickname?.trim() ? { nickname: input.nickname.trim() } : {}),
        }),
      });
      if (!res.ok) {
        throw await parseApiError(res);
      }
      const data = (await res.json()) as { user: PortalUserProfile };
      setUser(data.user);
      setAuthModalOpen(false);
      onSessionChanged?.();
      return data.user;
    },
    [fetchImpl, onSessionChanged],
  );

  const login = useCallback(
    async (input: Omit<AuthCredentialsInput, 'nickname'>): Promise<PortalUserProfile> => {
      const fetchFn = getFetch(fetchImpl);
      if (!fetchFn) {
        throw new Error(portalI18n.t('authErrNetwork'));
      }
      const res = await fetchFn('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: input.username.trim(),
          password: input.password,
        }),
      });
      if (!res.ok) {
        throw await parseApiError(res);
      }
      const data = (await res.json()) as { user: PortalUserProfile };
      setUser(data.user);
      setAuthModalOpen(false);
      onSessionChanged?.();
      return data.user;
    },
    [fetchImpl, onSessionChanged],
  );

  const logout = useCallback(async (): Promise<void> => {
    const fetchFn = getFetch(fetchImpl);
    if (fetchFn) {
      await fetchFn('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      }).catch(() => {});
    }
    setUser(null);
    onSessionChanged?.();
  }, [fetchImpl, onSessionChanged]);

  const updateProfile = useCallback(
    async (patch: ProfilePatchInput): Promise<PortalUserProfile> => {
      const fetchFn = getFetch(fetchImpl);
      if (!fetchFn) {
        throw new Error(portalI18n.t('authErrNetwork'));
      }
      const res = await fetchFn('/api/profile', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        throw await parseApiError(res);
      }
      const data = (await res.json()) as { user: PortalUserProfile };
      setUser(data.user);
      return data.user;
    },
    [fetchImpl],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      authModalOpen,
      openAuthModal,
      closeAuthModal,
      register,
      login,
      logout,
      updateProfile,
      refreshMe,
    }),
    [
      user,
      loading,
      authModalOpen,
      openAuthModal,
      closeAuthModal,
      register,
      login,
      logout,
      updateProfile,
      refreshMe,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
