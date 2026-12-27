import { useEffect, useState } from 'react';
import {
  Activity,
  Box,
  Check,
  Clock,
  Copy,
  Cpu,
  Globe,
  HardDrive,
  MemoryStick,
  RefreshCw,
  ScrollText,
  Server,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  barColorClass,
  textColorForPct,
  type EnrichedHost,
} from './hostTypes';

export type InspectorTab = 'overview' | 'containers' | 'systemd' | 'logs' | 'setup';

function Sparkline({
  data,
  color,
  height = 48,
}: {
  data: number[];
  color: string;
  height?: number;
}) {
  const width = 220;
  const max = 100;
  const min = 0;
  const points = data.map((v, i) => {
    const x = (i / Math.max(1, data.length - 1)) * width;
    const y = height - ((v - min) / (max - min)) * (height - 8) - 4;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPoints = `0,${height} ${points.join(' ')} ${width},${height}`;
  const gradId = `sp-${color.replace(/[^a-zA-Z0-9]/g, '')}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-12 w-full overflow-visible"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <polygon points={areaPoints} fill={`url(#${gradId})`} />
      <polyline
        points={points.join(' ')}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function statusPillClasses(status: EnrichedHost['status']) {
  if (status === 'Online') return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300';
  if (status === 'Degraded') return 'border-amber-500/40 bg-amber-500/10 text-amber-200';
  return 'border-rose-500/40 bg-rose-500/10 text-rose-300';
}

export function HostInspectorDrawer({
  host,
  initialTab = 'overview',
  admin,
  busy,
  onClose,
  onRotate,
  onRemove,
}: {
  host: EnrichedHost | null;
  initialTab?: InspectorTab;
  admin: boolean;
  busy: boolean;
  onClose: () => void;
  onRotate: (host: EnrichedHost) => void;
  onRemove: (host: EnrichedHost) => void;
}) {
  const [tab, setTab] = useState<InspectorTab>(initialTab);
  const [copiedIp, setCopiedIp] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [containerFilter, setContainerFilter] = useState('');

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, host?.id]);

  useEffect(() => {
    if (!host) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [host, onClose]);

  if (!host) return null;

  const services = host.snapshot?.services ?? [];
  const containers = services
    .filter((s) => s.source === 'COMPOSE')
    .filter((s) => {
      if (!containerFilter.trim()) return true;
      const q = containerFilter.toLowerCase();
      return s.name.toLowerCase().includes(q) || (s.image ?? '').toLowerCase().includes(q);
    });

  // Sort systemd units failed-first
  const systemdUnits = [...services.filter((s) => s.source !== 'COMPOSE')].sort((a, b) => {
    const score = (s: typeof a) =>
      s.state === 'FAILED' ? 0 : s.health === 'UNHEALTHY' ? 1 : s.state !== 'RUNNING' ? 2 : 3;
    return score(a) - score(b) || a.name.localeCompare(b.name);
  });

  const checks = host.snapshot?.checks ?? [];
  const reconnectCmd = `curl -fsSL '${window.location.origin}/tracepulse-host.pyz' -o /tmp/tp-host.pyz && sudo python3 -I /tmp/tp-host.pyz --server '${window.location.origin}' --host-id ${host.id}`;

  async function copy(text: string, which: 'ip' | 'cmd') {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'ip') {
        setCopiedIp(true);
        window.setTimeout(() => setCopiedIp(false), 1800);
      } else {
        setCopiedCmd(true);
        window.setTimeout(() => setCopiedCmd(false), 1800);
      }
    } catch {
      // ignore
    }
  }

  const tabs: { id: InspectorTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'overview', label: 'Overview', icon: <Activity size={14} aria-hidden="true" /> },
    { id: 'containers', label: 'Containers', icon: <Box size={14} aria-hidden="true" />, badge: containers.length || undefined },
    { id: 'systemd', label: 'Systemd Units', icon: <Server size={14} aria-hidden="true" />, badge: systemdUnits.length || undefined },
    { id: 'logs', label: 'Live logs', icon: <ScrollText size={14} aria-hidden="true" /> },
    { id: 'setup', label: 'Setup / Agent', icon: <Terminal size={14} aria-hidden="true" /> },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Inspect ${host.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="flex h-full w-full max-w-2xl flex-col border-l border-slate-700 bg-[var(--tp-surface)] shadow-2xl">
        {/* Drawer Header */}
        <div className="border-b border-slate-800 px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-lg font-semibold text-white">{host.name}</h2>
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusPillClasses(host.status)}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${host.status === 'Online' ? 'bg-emerald-400' : host.status === 'Degraded' ? 'bg-amber-400' : 'bg-rose-400'}`} />
                  {host.status}
                </span>
                <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-slate-300">
                  {host.meta.environment}
                </span>
                {host.meta.isDemo && (
                  <span className="rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                    Demo
                  </span>
                )}
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                <span>{host.meta.os}</span>
                <span className="font-mono text-[11px]">kernel {host.meta.kernel}</span>
                <button
                  type="button"
                  onClick={() => copy(host.meta.ip, 'ip')}
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-300 hover:text-white"
                  title="Copy IP address"
                >
                  {host.meta.ip}
                  {copiedIp ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                </button>
              </div>
            </div>

            <button
              type="button"
              className="tp-icon-button h-8 w-8 shrink-0"
              onClick={onClose}
              aria-label="Close inspector"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          {/* Drawer Tabs */}
          <div className="mt-4 flex flex-wrap gap-1 border-t border-slate-800/80 pt-3" role="tablist">
            {tabs.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-indigo-500/20 text-sky-200 ring-1 ring-indigo-500/40'
                      : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
                  }`}
                >
                  {item.icon}
                  {item.label}
                  {item.badge !== undefined && (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-5 text-sm">
          {tab === 'overview' && (
            <div className="space-y-5">
              {/* Live Sparkline Cards */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {[
                  {
                    label: 'CPU Usage',
                    value: host.meta.cpuPercent,
                    icon: <Cpu size={14} className="text-sky-300" aria-hidden="true" />,
                    data: host.meta.cpuHistory,
                    stroke: host.meta.cpuPercent >= 80 ? '#f87171' : host.meta.cpuPercent >= 65 ? '#fbbf24' : '#34d399',
                  },
                  {
                    label: 'Memory',
                    value: host.meta.memoryPercent,
                    icon: <MemoryStick size={14} className="text-indigo-300" aria-hidden="true" />,
                    data: host.meta.memoryHistory,
                    stroke: host.meta.memoryPercent >= 80 ? '#f87171' : host.meta.memoryPercent >= 65 ? '#fbbf24' : '#9b8cff',
                  },
                  {
                    label: 'Disk',
                    value: host.meta.diskPercent,
                    icon: <HardDrive size={14} className="text-emerald-300" aria-hidden="true" />,
                    data: host.meta.diskHistory,
                    stroke: host.meta.diskPercent >= 80 ? '#f87171' : host.meta.diskPercent >= 65 ? '#fbbf24' : '#34d399',
                  },
                ].map((metric) => (
                  <div key={metric.label} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                        {metric.icon}
                        {metric.label}
                      </span>
                      <span className={`font-mono text-sm font-bold ${textColorForPct(metric.value)}`}>
                        {metric.value}%
                      </span>
                    </div>
                    <div className="mt-2">
                      <Sparkline data={metric.data} color={metric.stroke} />
                    </div>
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className={`h-full rounded-full ${barColorClass(metric.value)}`}
                        style={{ width: `${Math.min(100, metric.value)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              {/* Host Telemetry Metadata */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                  <p className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                    <Clock size={12} aria-hidden="true" />
                    Uptime
                  </p>
                  <p className="mt-1 font-mono text-xs font-semibold text-white">{host.meta.uptime}</p>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                  <p className="text-[11px] text-slate-400">Load Average</p>
                  <p className="mt-1 font-mono text-xs font-semibold text-white">{host.meta.loadAvg}</p>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                  <p className="text-[11px] text-slate-400">Network I/O</p>
                  <p className="mt-1 font-mono text-xs font-semibold text-white">
                    ↓{host.meta.networkRxMbps} ↑{host.meta.networkTxMbps} Mb/s
                  </p>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                  <p className="text-[11px] text-slate-400">Last Heartbeat</p>
                  <p className="mt-1 font-mono text-xs font-semibold text-emerald-300">{host.heartbeatLabel}</p>
                </div>
              </div>

              {/* HTTP Endpoint Checks */}
              {checks.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    <Globe size={13} aria-hidden="true" />
                    HTTP Readiness Endpoints
                  </h3>
                  <div className="space-y-2">
                    {checks.map((check) => {
                      const down = check.failures >= 3;
                      const warn = check.failures > 0 && !down;
                      return (
                        <div
                          key={check.name}
                          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                            down
                              ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                              : warn
                                ? 'border-amber-500/40 bg-amber-950/25 text-amber-200'
                                : 'border-emerald-500/30 bg-emerald-950/20 text-emerald-200'
                          }`}
                        >
                          <div>
                            <p className="font-semibold">{check.name}</p>
                            <p className="mt-0.5 opacity-80">
                              {check.external ? 'External HTTPS' : 'Local HTTP'}
                              {check.target && ` · Crash recovery: ${check.target}`}
                            </p>
                          </div>
                          <span className="font-mono font-semibold">
                            {check.status ? `HTTP ${check.status}` : 'No response'}
                            {check.failures > 0 && ` · ${check.failures}/3 fails`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'containers' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-400">
                  {host.dockerRunning} running · {host.dockerStopped} stopped · {host.dockerUnhealthy} unhealthy
                </p>
                <input
                  type="search"
                  placeholder="Filter containers…"
                  value={containerFilter}
                  onChange={(e) => setContainerFilter(e.target.value)}
                  className="tp-input rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white placeholder:text-slate-500"
                />
              </div>

              {containers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
                  No Docker Compose containers reported on this host.
                </div>
              ) : (
                <div className="overflow-hidden rounded-xl border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 bg-slate-950/80 text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-3.5 py-2.5 font-medium">Container / Image</th>
                        <th className="px-3.5 py-2.5 font-medium">Status</th>
                        <th className="px-3.5 py-2.5 font-medium">CPU / RAM</th>
                        <th className="px-3.5 py-2.5 text-right font-medium">Restarts</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {containers.map((c) => {
                        const bad = c.state !== 'RUNNING' || c.health === 'UNHEALTHY';
                        return (
                          <tr key={c.name} className="hover:bg-slate-800/30">
                            <td className="px-3.5 py-2.5">
                              <p className="font-medium text-white">{c.name}</p>
                              <p className="font-mono text-[11px] text-slate-400">
                                {c.image ?? 'docker-compose service'}
                                {c.ports.length > 0 && ` · :${c.ports.join(', :')}`}
                              </p>
                            </td>
                            <td className="px-3.5 py-2.5">
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                  bad
                                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                                    : c.health === 'HEALTHY'
                                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                      : 'border-sky-500/30 bg-sky-500/10 text-sky-200'
                                }`}
                              >
                                {c.state} · {c.health === 'UNCHECKED' ? 'UNCHECKED' : c.health}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-300">
                              {c.cpuPercent !== undefined ? `${c.cpuPercent.toFixed(1)}%` : '—'}
                              {c.memoryMb !== undefined && (
                                <span className="text-slate-500"> / {c.memoryMb}MB</span>
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono">
                              <span className={c.restarts > 0 ? 'text-amber-300' : 'text-slate-400'}>
                                {c.restarts}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab === 'systemd' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-400">
                Sorted failed-first · {host.systemdActive} active · {host.systemdFailed} failed
              </p>
              {systemdUnits.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
                  No systemd units reported on this host.
                </div>
              ) : (
                <div className="space-y-2">
                  {systemdUnits.map((unit) => {
                    const isFailed = unit.state === 'FAILED' || unit.health === 'UNHEALTHY';
                    return (
                      <div
                        key={unit.name}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 ${
                          isFailed
                            ? 'border-rose-500/40 bg-rose-950/30'
                            : 'border-slate-800 bg-slate-950/50'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="font-mono text-xs font-semibold text-white">{unit.name}</p>
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            Restarts: {unit.restarts}
                            {unit.ports.length > 0 && ` · Ports: ${unit.ports.join(', ')}`}
                          </p>
                        </div>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            isFailed
                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                              : unit.health === 'HEALTHY'
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                : 'border-slate-700 bg-slate-900 text-slate-300'
                          }`}
                        >
                          {unit.state} · {unit.health === 'UNCHECKED' ? 'Active' : unit.health}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'logs' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="inline-flex items-center gap-2">
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                  </span>
                  Streaming recent journal &amp; container events
                </span>
                <span className="font-mono text-[11px] text-slate-500">tail -n 20</span>
              </div>
              <div className="overflow-hidden rounded-xl border border-slate-800 bg-[#080a12] p-3 font-mono text-[11px] leading-relaxed">
                {(host.meta.logs ?? []).map((entry, idx) => (
                  <div key={idx} className="flex gap-2.5 border-b border-slate-900/80 py-1.5 last:border-0">
                    <span className="shrink-0 text-slate-500">{entry.ts}</span>
                    <span
                      className={`shrink-0 font-semibold ${
                        entry.level === 'ERROR'
                          ? 'text-rose-400'
                          : entry.level === 'WARN'
                            ? 'text-amber-300'
                            : 'text-emerald-400'
                      }`}
                    >
                      {entry.level.padEnd(5)}
                    </span>
                    <span className="shrink-0 text-sky-300">[{entry.unit}]</span>
                    <span className="min-w-0 break-words text-slate-200">{entry.message}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'setup' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                  <p className="text-[11px] text-slate-400">Agent Version</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-white">{host.meta.agentVersion}</p>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                  <p className="text-[11px] text-slate-400">Host ID</p>
                  <p className="mt-1 truncate font-mono text-xs text-slate-200" title={host.id}>{host.id}</p>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-slate-800 bg-[#080a12]">
                <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3.5 py-2">
                  <span className="text-xs font-medium text-slate-300">Reconnect command</span>
                  <button
                    type="button"
                    onClick={() => copy(reconnectCmd, 'cmd')}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:text-white"
                  >
                    {copiedCmd ? <Check size={12} className="text-emerald-300" /> : <Copy size={12} />}
                    {copiedCmd ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="overflow-x-auto p-3.5 font-mono text-[11px] leading-relaxed text-slate-200">
                  {reconnectCmd}
                </pre>
              </div>

              {admin && !host.meta.isDemo && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
                  <div>
                    <p className="text-sm font-medium text-white">Host credentials &amp; lifecycle</p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Rotating revokes the current token immediately. Removing clears inventory without stopping running services.
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="tp-button text-xs"
                      disabled={busy}
                      onClick={() => onRotate(host)}
                    >
                      <RefreshCw size={13} aria-hidden="true" />
                      Rotate token
                    </button>
                    <button
                      type="button"
                      className="tp-button border-rose-500/40 text-xs text-rose-300 hover:bg-rose-950/40"
                      disabled={busy}
                      onClick={() => onRemove(host)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      Remove host
                    </button>
                  </div>
                </div>
              )}

              {host.meta.isDemo && (
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-3.5 text-xs text-sky-200">
                  This is a simulated demo host showing the full TracePulse Docker &amp; Linux monitoring experience. Exit demo mode from the fleet banner to connect your real servers.
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
