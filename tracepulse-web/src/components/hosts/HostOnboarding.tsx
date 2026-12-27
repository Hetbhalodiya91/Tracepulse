import { HostSetup } from '../HostSetup';
import { useState } from 'react';
import { Sparkles, Terminal } from 'lucide-react';
import {
  type Credential,
  type Host,
  type HostEnvironment,
  type RuntimeMode,
} from './hostTypes';

const ENV_TAGS: { id: HostEnvironment; label: string }[] = [
  { id: 'prod', label: 'prod' },
  { id: 'staging', label: 'staging' },
  { id: 'dev', label: 'dev' },
];

const RUNTIME_MODES: { id: RuntimeMode; label: string; hint: string }[] = [
  { id: 'systemd', label: 'Linux / systemd', hint: 'Monitors systemd units & host vitals' },
  { id: 'compose', label: 'Docker Compose', hint: 'Monitors Compose stacks & containers' },
  { id: 'docker', label: 'Docker Standalone', hint: 'Monitors Docker engine containers' },
];

export function HostOnboarding({
  admin,
  credential,
  registeredHost,
  unavailable,
  busy,
  error,
  onRegister,
  onLoadDemo,
  onFinish,

}: {
  admin: boolean;
  credential?: Credential;
  registeredHost?: Host;
  unavailable: boolean;
  busy: boolean;
  error: string;
  onRegister: (name: string, env: HostEnvironment, runtime: RuntimeMode) => Promise<void>;
  onLoadDemo?: () => void;
  onFinish?: () => void;
  compactModal?: boolean;
}) {
  const [serverName, setServerName] = useState('');
  const [selectedTags, setSelectedTags] = useState<HostEnvironment[]>(['prod']);
  const [runtime, setRuntime] = useState<RuntimeMode>('compose');
  if (credential && onFinish) return <HostSetup credential={credential} host={registeredHost} unavailable={unavailable} close={onFinish} />;
  if (!admin) return <p className="tp-panel p-4">Ask an administrator to register a server.</p>;
  function toggleTag(tag: HostEnvironment) {
    setSelectedTags([tag]);
  }

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    const clean = serverName.trim();
    if (!clean) return;
    const primaryEnv = selectedTags[0] ?? 'prod';
    await onRegister(clean, primaryEnv, runtime);
  }

  return (
    <div className="tp-panel flex flex-col gap-5 p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-sky-300">
            <Terminal size={12} aria-hidden="true" />
            Connect a Host
          </div>
          <h2 className="mt-2.5 text-lg font-semibold text-white">
            Guided 2-step server setup
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Deploy the lightweight read-only agent and start streaming host &amp; container telemetry in under 60 seconds.
          </p>
        </div>
        {credential && onFinish && (
          <button type="button" className="tp-button text-xs" onClick={onFinish}>
            Hide token
          </button>
        )}
      </div>

      {/* Step 1: Host Identity */}
      <form onSubmit={handleGenerate} className="space-y-4">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-indigo-500/20 text-xs font-bold text-sky-300 ring-1 ring-indigo-500/40">
            1
          </span>
          <h3 className="text-sm font-semibold text-white">Host Identity</h3>
        </div>

        <div className="space-y-3.5 pl-8">
          <label className="grid gap-1.5 text-xs font-medium text-slate-300">
            Server name
            <input
              className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500"
              required
              maxLength={80}
              placeholder="production-web"
              value={serverName}
              disabled={Boolean(credential)}
              onChange={(e) => setServerName(e.target.value)}
            />
          </label>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-300">
              Environment <span className="text-slate-500">(optional)</span>
            </span>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Environment tags">
              {ENV_TAGS.map((tag) => {
                const active = selectedTags.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    disabled={Boolean(credential)}
                    onClick={() => toggleTag(tag.id)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'border-indigo-400/60 bg-indigo-500/20 text-sky-200'
                        : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                    }`}
                  >
                    #{tag.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-300">OS / Runtime</span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="OS or Runtime">
              {RUNTIME_MODES.map((item) => {
                const active = runtime === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setRuntime(item.id);
                    }}
                    className={`rounded-lg border px-3 py-2 text-left transition-all ${
                      active
                        ? 'border-indigo-400/60 bg-indigo-500/15 text-white ring-1 ring-indigo-500/30'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    <p className="text-xs font-semibold">{item.label}</p>
                    <p className="mt-0.5 text-[10px] leading-tight text-slate-400">{item.hint}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
              {error}
            </p>
          )}

          {!credential && (
            <button
              type="submit"
              className="tp-button tp-button-primary w-full justify-center"
              disabled={busy || !serverName.trim()}
            >
              <Sparkles size={15} aria-hidden="true" />
              {busy ? 'Generating command…' : 'Add server'}
            </button>
          )}
        </div>
      </form>
      {onLoadDemo && <button type="button" className="tp-button" onClick={onLoadDemo}>View demo servers</button>}

    </div>
  );
}
