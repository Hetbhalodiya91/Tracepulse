import { useEffect, useState } from 'react';
import { Bell, CheckCircle2, ExternalLink, HardDrive, HeartPulse, Layers, Terminal, X } from 'lucide-react';
import {
  DEFAULT_ALERT_SETTINGS,
  loadAlertSettings,
  saveAlertSettings,
  type DowntimeAlertSettings,
} from './hostTypes';

function ToggleRow({
  id,
  checked,
  onChange,
  icon,
  title,
  description,
}: {
  id: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 transition-colors hover:border-slate-700"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-sky-300">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium text-white">{title}</p>
          <p className="mt-0.5 text-xs text-slate-400">{description}</p>
        </div>
      </div>
      <span className="relative mt-1 inline-flex shrink-0 items-center">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="peer sr-only"
        />
        <span className="h-5 w-9 rounded-full border border-slate-700 bg-slate-800 transition-colors peer-checked:border-emerald-500/60 peer-checked:bg-emerald-500/80 peer-focus-visible:ring-2 peer-focus-visible:ring-sky-400" />
        <span className="pointer-events-none absolute left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4" />
      </span>
    </label>
  );
}

export function HostAlertsModal({
  open,
  onClose,
  onOpenAlertsPage,
}: {
  open: boolean;
  onClose: () => void;
  onOpenAlertsPage?: () => void;
}) {
  const [settings, setSettings] = useState<DowntimeAlertSettings>(() => loadAlertSettings());
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  function update<K extends keyof DowntimeAlertSettings>(key: K, value: DowntimeAlertSettings[K]) {
    setSettings((prev) => ({ ...prev, [key]: value }));
    setSavedNotice(false);
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    saveAlertSettings(settings);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2600);
  }

  const enabledCount = [
    settings.heartbeatMissing,
    settings.containerUnhealthy,
    settings.diskUsageHigh,
  ].filter(Boolean).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="downtime-alerts-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="tp-panel w-full max-w-lg overflow-hidden border-slate-700 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-sky-300">
              <Bell size={18} aria-hidden="true" />
            </span>
            <div>
              <h2 id="downtime-alerts-title" className="text-base font-semibold text-white">
                Downtime Alerts
              </h2>
              <p className="text-xs text-slate-400">
                {enabledCount} of 3 host alert rules enabled
              </p>
            </div>
          </div>
          <button
            type="button"
            className="tp-icon-button h-8 w-8"
            onClick={onClose}
            aria-label="Close downtime alerts"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4 p-5">
          <div className="space-y-2.5">
            <ToggleRow
              id="alert-heartbeat"
              checked={settings.heartbeatMissing}
              onChange={(v) => update('heartbeatMissing', v)}
              icon={<HeartPulse size={16} aria-hidden="true" />}
              title="Alert if host heartbeat is missing for > 60s"
              description="Triggers when an agent stops checking in for more than 6 consecutive 10s intervals."
            />
            <ToggleRow
              id="alert-container"
              checked={settings.containerUnhealthy}
              onChange={(v) => update('containerUnhealthy', v)}
              icon={<Layers size={16} aria-hidden="true" />}
              title="Alert if any Docker container enters exited or unhealthy state"
              description="Fires on unexpected container exits, crash loops, or failing Docker health checks."
            />
            <ToggleRow
              id="alert-disk"
              checked={settings.diskUsageHigh}
              onChange={(v) => update('diskUsageHigh', v)}
              icon={<HardDrive size={16} aria-hidden="true" />}
              title="Alert if Disk usage exceeds 85%"
              description="Warns before root or volume partitions run out of space and impact workloads."
            />
          </div>

          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="alert-destination" className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Alert Destination
              </label>
              {onOpenAlertsPage && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAlertsPage();
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-sky-300 hover:underline"
                >
                  Manage in Alerts
                  <ExternalLink size={12} aria-hidden="true" />
                </button>
              )}
            </div>
            <select
              id="alert-destination"
              className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              value={settings.destination}
              onChange={(e) => update('destination', e.target.value)}
            >
              <option value="default-smtp">Primary Email (SMTP) channel</option>
              <option value="slack-ops">Slack — #infra-alerts (configured on Alerts page)</option>
              <option value="webhook">HTTPS Webhook endpoint</option>
              <option value="dashboard-only">Dashboard &amp; Audit log only</option>
            </select>
            <p className="text-xs text-slate-400">
              Email and webhook delivery require server configuration on the Alerts page. Outages and recoveries are always logged in the audit log.
            </p>
          </div>

          <details className="rounded-xl border border-slate-800 bg-slate-950/40 px-3.5 py-2.5 text-xs text-slate-400">
            <summary className="flex cursor-pointer items-center gap-2 font-medium text-slate-200">
              <Terminal size={14} aria-hidden="true" />
              Agent CLI probe flags (external &amp; local HTTP)
            </summary>
            <div className="mt-2.5 space-y-2 leading-relaxed">
              <p>
                External HTTPS probe (separate network):{' '}
                <code className="break-all rounded bg-slate-900 px-1.5 py-0.5 text-sky-200">
                  --external site=https://example.org/ready
                </code>
              </p>
              <p>
                Local readiness endpoint:{' '}
                <code className="break-all rounded bg-slate-900 px-1.5 py-0.5 text-sky-200">
                  --check site=http://127.0.0.1:3000/readyz
                </code>
              </p>
              <p>Three consecutive probe failures trigger a dashboard alert. Crash recovery requires separate opt-in on the host.</p>
            </div>
          </details>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
            <div className="flex items-center gap-2 text-xs">
              {savedNotice ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-300" role="status">
                  <CheckCircle2 size={14} aria-hidden="true" />
                  Alert rules saved
                </span>
              ) : (
                <button
                  type="button"
                  className="text-slate-400 hover:text-white"
                  onClick={() => {
                    setSettings(DEFAULT_ALERT_SETTINGS);
                    setSavedNotice(false);
                  }}
                >
                  Reset defaults
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" className="tp-button" onClick={onClose}>
                Close
              </button>
              <button type="submit" className="tp-button tp-button-primary">
                Save alert rules
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
