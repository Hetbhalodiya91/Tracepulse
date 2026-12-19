import { create } from 'zustand';
import type { AuthenticatedUser, AuthResponse } from '../types/api';

interface AuthState {
  token: string | null;
  user: AuthenticatedUser | null;
  organizationName: string | null;
  setAuth: (auth: AuthResponse) => void;
  logout: () => void;
}

const STORAGE_KEY = 'tracepulse_auth';

function loadInitialState(): Pick<AuthState, 'token' | 'user' | 'organizationName'> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { token: null, user: null, organizationName: null };
    const parsed = JSON.parse(raw) as AuthResponse;
    return {
      token: parsed.token ?? null,
      user: parsed.user ?? null,
      organizationName: parsed.organizationName ?? null,
    };
  } catch {
    return { token: null, user: null, organizationName: null };
  }
}

const initial = loadInitialState();

export const useAuthStore = create<AuthState>((set) => ({
  token: initial.token,
  user: initial.user,
  organizationName: initial.organizationName,
  setAuth: (auth) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
    set({
      token: auth.token,
      user: auth.user,
      organizationName: auth.organizationName,
    });
  },
  logout: () => {
    localStorage.removeItem(STORAGE_KEY);
    set({ token: null, user: null, organizationName: null });
  },
}));
