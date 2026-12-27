import { useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import { ThemeToggle } from '../components/ui';

export function ServiceStatus() {
  const [result, setResult] = useState<{ ready: boolean; checked: Date }>();
  useEffect(() => {
    document.title = 'Service Status | TracePulse';
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer: number;
    const controller = new AbortController();
    async function check() {
      let ready = false;
      try {
        const response = await fetch('/status/ready', {
          cache: 'no-store', credentials: 'omit', redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]),
        });
        ready = response.ok && (await response.json()).status === 'UP';
      } catch {
        // The web server may still be reachable during API failover.
      }
      if (!stopped) {
        setResult({ ready, checked: new Date() });
        timer = window.setTimeout(check, 15000);
      }
    }
    void check();
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  return (
    <main className="relative grid min-h-dvh place-items-center bg-slate-950 p-5 text-slate-100">
      <div className="tp-auth-theme">
        <ThemeToggle compact />
      </div>
      <section className="w-full max-w-lg space-y-5 rounded-2xl border border-slate-700 bg-slate-900 p-6 sm:p-9">
        <div className="tp-brand">
          <span className="tp-brand-mark"><Activity size={19} aria-hidden="true" /></span>
          <span>TracePulse</span>
        </div>
        <h1 className="text-2xl font-semibold">Service status</h1>
        <p role="status" className={!result ? 'text-slate-300' : result.ready ? 'text-emerald-300' : 'text-amber-300'}>
          {!result ? 'Checking availability…' : result.ready ? 'Control plane available' : 'Control plane unavailable'}
        </p>
        <p className="text-sm text-slate-300">This checks the TracePulse API and database connection. Monitored applications have their own availability.</p>
        <p className="text-xs text-slate-400">{result && 'Last check ' + result.checked.toLocaleTimeString() + ' · '}Refreshes every 15 seconds</p>
        <a href="/" className="inline-flex min-h-8 items-center text-sm underline underline-offset-4">Open TracePulse</a>
      </section>
    </main>
  );
}
