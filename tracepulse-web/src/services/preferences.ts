import { useAuthStore } from '../stores/authStore';
import { request } from './api';

const writes = new Map<string, Promise<void>>();
let values: Record<string, string> = {};
let owner = '';

function prefix() {
  const user = useAuthStore.getState().user;
  return user ? 'tp:' + user.organizationId + ':' + user.userId + ':' : '';
}

export async function loadPreferences() {
  const session = useAuthStore.getState().sessionId;
  const prefs = await request<Record<string, string>>('/api/v1/auth/preferences', { signal: AbortSignal.timeout(5000) });
  if (useAuthStore.getState().sessionId !== session) return;
  owner = prefix();
  values = prefs;
  for (const [key, value] of Object.entries(prefs)) {
    try { localStorage.setItem(owner + key, value); } catch { /* Browser storage disabled */ }
  }
}

export const preferences = {
  getItem(key: string) {
    const scope = prefix();
    if (scope && scope === owner && Object.hasOwn(values, key)) return values[key];
    try { return localStorage.getItem(scope + key); } catch { return null; }
  },
  setItem(key: string, value: string) {
    const scope = prefix();
    if (scope && scope === owner && values[key] === value) return;
    const session = useAuthStore.getState().sessionId;
    const id = scope + key;
    try { localStorage.setItem(id, value); } catch { /* Remote saving still works */ }
    if (!session || !scope) return;
    if (owner === scope) values[key] = value;
    const task = (writes.get(id) ?? Promise.resolve()).then(async () => {
      if (useAuthStore.getState().sessionId !== session) return;
      await request<void>('/api/v1/auth/preferences/' + encodeURIComponent(key), {
        method: 'PUT', body: JSON.stringify({ value }), keepalive: true,
      });
    }).catch(() => {
      if (session === useAuthStore.getState().sessionId) {
        if (values[key] === value) delete values[key];
        window.dispatchEvent(new Event('tp-preference-error'));
      }
    }).finally(() => { if (writes.get(id) === task) writes.delete(id); });
    writes.set(id, task);
  },
};
