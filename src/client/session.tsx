// Current session and server flags, shared by every screen.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { HealthResponse, SessionResponse } from '../shared/api.ts';
import { api, ApiError, errorMessage } from './api.ts';

type SessionState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  /**
   * `session` is null when logged out. `session.user` is the owner's own profile and
   * `session.operator` tells whether this session was switched to 운영자 mode in the demo panel.
   */
  | { status: 'ready'; demoMode: boolean; session: SessionResponse | null };

interface SessionValue {
  state: SessionState;
  /** Re-reads /api/health and /api/me (after login, logout, user switch, 운영자 mode switch or reset). */
  refresh(): Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

async function loadSession(): Promise<SessionState> {
  const health = await api<HealthResponse>('GET', '/api/health');
  try {
    const session = await api<SessionResponse>('GET', '/api/me');
    return { status: 'ready', demoMode: health.demoMode, session };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return { status: 'ready', demoMode: health.demoMode, session: null };
    }
    throw error;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' });

  const refresh = useCallback(async () => {
    try {
      setState(await loadSession());
    } catch (error) {
      setState({ status: 'error', message: errorMessage(error) });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return <SessionContext.Provider value={{ state, refresh }}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}
