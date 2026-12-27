import { create } from 'zustand';
import type { AuthenticatedUser, AuthResponse } from '../types/api';

interface AuthState {
  sessionId: string | null;
  expiresAt: number;
  user: AuthenticatedUser | null;
  organizationName: string | null;
  setAuth: (auth: AuthResponse) => void;
  logout: () => void;
}

const STORAGE_KEY = 'tracepulse_auth';

function loadInitialState(): Pick<AuthState, 'expiresAt' | 'sessionId' | 'user' | 'organizationName'> {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return { expiresAt: 0, sessionId: null, user: null, organizationName: null };
    const parsed = JSON.parse(raw) as AuthResponse;
    return {
      expiresAt: parsed.expiresAt,
      sessionId: parsed.sessionId ?? null,
      user: parsed.user ?? null,
      organizationName: parsed.organizationName ?? null,
    };
  } catch {
    return { expiresAt: 0, sessionId: null, user: null, organizationName: null };
  }
}

// Discard persistent credentials from earlier releases.
try { localStorage.removeItem(STORAGE_KEY); } catch { /* Storage may be blocked. */ }
try { if (sessionStorage.getItem(STORAGE_KEY)?.includes('"token"')) sessionStorage.removeItem(STORAGE_KEY); } catch { /* Storage blocked */ }
const initial = loadInitialState();

export const useAuthStore = create<AuthState>((set) => ({
  expiresAt: initial.expiresAt,
  sessionId: initial.sessionId,
  user: initial.user,
  organizationName: initial.organizationName,
  setAuth: (auth) => {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(auth)); } catch { /* Keep an in-memory session. */ }
    set({
      expiresAt: auth.expiresAt,
      sessionId: auth.sessionId,
      user: auth.user,
      organizationName: auth.organizationName,
    });
  },
  logout: () => {
    try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* Still clear memory. */ }
    set({ expiresAt: 0, sessionId: null, user: null, organizationName: null });
  },
}));
