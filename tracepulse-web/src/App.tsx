import { loadPreferences, preferences } from './services/preferences';
import { useThemeStore } from './stores/themeStore';
import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuthStore } from './stores/authStore';
import { AuthPage } from './pages/AuthPage';
import { ServiceStatus } from './pages/ServiceStatus';
import { DashboardPage } from './pages/DashboardPage';

function DashboardSession() {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 15_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
      },
    },
  }));
  const [ready, setReady] = useState(false);
  const [warning, setWarning] = useState(false);
  useEffect(() => {
    let stopped = false;
    const failed = () => { if (!stopped) setWarning(true); };
    window.addEventListener('tp-preference-error', failed);
    void loadPreferences().catch(failed).finally(() => {
      if (stopped) return;
      const theme = preferences.getItem('tracepulse-theme');
      useThemeStore.getState().setTheme(theme === 'light' ? 'light' : 'dark');
      setReady(true);
    });
    return () => {
      stopped = true;
      window.removeEventListener('tp-preference-error', failed);
    };
  }, []);
  if (!ready) {
    return (
      <div className="grid min-h-dvh place-items-center p-5 text-sm" style={{ background: 'var(--tp-canvas)', color: 'var(--tp-muted)' }}>
        <p role="status">Loading dashboard preferences…</p>
      </div>
    );
  }
  return <QueryClientProvider client={queryClient}>
    {warning && (
      <p
        role="alert"
        className="tp-notice m-3 mb-0"
        style={{ borderColor: 'var(--tp-warning-border)', background: 'var(--tp-warning-soft)', color: 'var(--tp-warning-text)' }}
      >
        Dashboard preferences could not sync. Reload to retry.
      </p>
    )}
    <DashboardPage />
  </QueryClientProvider>;
}

export function App() {
  const { sessionId, expiresAt } = useAuthStore();
  useEffect(() => {
    if (!sessionId) return;
    let timer: number;
    function checkExpiry() {
      window.clearTimeout(timer);
      if (useAuthStore.getState().sessionId !== sessionId) return;
      const remaining = expiresAt - Date.now();
      if (!Number.isFinite(remaining) || remaining <= 0) {
        useAuthStore.getState().logout();
        return;
      }
      timer = window.setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
    }
    checkExpiry();
    document.addEventListener('visibilitychange', checkExpiry);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', checkExpiry);
    };
  }, [sessionId, expiresAt]);

  if (window.location.pathname === '/status') return <ServiceStatus />;
  return sessionId ? <DashboardSession key={sessionId} /> : <AuthPage />;
}

export default App;
