import { createPortal } from 'react-dom';
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  Box,
  Check,
  Copy,
  Cpu,
  LayoutGrid,
  List,
  Plus,
  ScrollText,
  Search,
  Server,
  X,
} from 'lucide-react';
import { request } from '../services/api';
import { useAuthStore } from '../stores/authStore';

import { HostInspectorDrawer, type InspectorTab } from './hosts/HostInspectorDrawer';
import { HostOnboarding } from './hosts/HostOnboarding';
import {
  barColorClass,
  createDemoHosts,
  enrichHost,
  saveHostTag,
  textColorForPct,
  type Credential,
  type EnrichedHost,
  type Host,
  type HostEnvironment,
  type HostStatus,
  type RuntimeMode,
} from './hosts/hostTypes';

export type { Host };

const panel = 'tp-panel space-y-4 p-5';

function useHosts() {
  const organization = useAuthStore((state) => state.user?.organizationId);
  const hosts = useQuery({
    queryKey: ['hosts', organization],
    queryFn: () => request<Host[]>('/api/v1/hosts'),
    staleTime: 3000,
    refetchInterval: 5000,
  });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);
  return {
    hosts,
    now,
    unavailable: hosts.isError || hosts.isPaused || now - hosts.dataUpdatedAt > 60000,
  };
}

export function WebsiteChecks({ manage }: { manage: () => void }) {
  const { hosts, unavailable } = useHosts();
  const checks = (hosts.data ?? []).flatMap((host) =>
    (host.snapshot?.checks ?? []).map((check) => ({
      host,
      check,
      state:
        unavailable || host.stale
          ? 'Stale'
          : check.failures >= 3
            ? 'Down'
            : check.failures
              ? 'Warning'
              : 'Reachable',
    })),
  );
  const colors = {
    Down: 'text-rose-300',
    Warning: 'text-amber-200',
    Stale: 'text-slate-400',
    Reachable: 'text-emerald-300',
  };
  const states = Object.keys(colors) as (keyof typeof colors)[];
  return (
    <section aria-label="Website health" className={panel + ' mb-4 text-sm text-slate-300'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-white">Website health</h2>
        <button className="tp-button" onClick={manage}>
          Monitor Docker Compose or Linux
        </button>
      </div>
      {hosts.isError && <p role="alert">Unable to refresh website checks.</p>}
      {hosts.isLoading && <p>Loading website checks…</p>}
      {!checks.length && hosts.isSuccess && (
        <p>Add a server to check a public HTTPS address or a local readiness endpoint.</p>
      )}
      {checks.length > 0 && (
        <div className="flex flex-wrap gap-5">
          {states.map((state) => (
            <span key={state} className={colors[state]}>
              {checks.filter((c) => c.state === state).length} {state}
            </span>
          ))}
        </div>
      )}
      {states.map((state) =>
        checks
          .filter((c) => c.state === state)
          .map(({ host, check }) => (
            <div
              key={host.id + '/' + check.name}
              className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-700 pt-3"
            >
              <div className="min-w-0 break-all">
                <strong className="text-white">{check.name}</strong> · {host.name}
                <p className="text-xs text-slate-400">
                  {check.external ? 'External HTTPS' : 'Local HTTP'} ·{' '}
                  {host.reportedAt && new Date(host.reportedAt).toLocaleString()}
                </p>
              </div>
              <span className={colors[state]}>
                {state}
                {state !== 'Stale' &&
                  (check.status ? ' · HTTP ' + check.status : ' · No response')}
              </span>
            </div>
          )),
      )}
    </section>
  );
}

function ResourceBar({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="w-9 shrink-0 text-[11px] font-medium text-slate-400">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColorClass(value)}`}
          style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        />
      </div>
      <span className={`w-9 shrink-0 text-right font-mono text-[11px] font-semibold ${textColorForPct(value)}`}>
        {value}%
      </span>
    </div>
  );
}

function statusDotColor(status: HostStatus) {
  if (status === 'Online') return 'bg-emerald-400';
  if (status === 'Degraded') return 'bg-amber-400';
  return 'bg-rose-400';
}

function statusBadgeStyle(status: HostStatus) {
  if (status === 'Online') return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300';
  if (status === 'Degraded') return 'border-amber-500/35 bg-amber-500/10 text-amber-200';
  return 'border-rose-500/35 bg-rose-500/10 text-rose-300';
}

export function HostsView({
  admin,
  onOpenAlerts,
}: {
  admin: boolean;
  onOpenAlerts?: () => void;
}) {
  const { hosts, now, unavailable } = useHosts();
  const [credential, setCredential] = useState<Credential>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [demoMode, setDemoMode] = useState(false);

  // Fleet filter state
  const [search, setSearch] = useState('');
  const [envFilter, setEnvFilter] = useState<'all' | HostEnvironment>('all');
  const [statusFilter, setStatusFilter] = useState<'All' | HostStatus>('All');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [copiedIpId, setCopiedIpId] = useState<string | null>(null);

  // Slide-over inspector drawer state
  const [inspectHostId, setInspectHostId] = useState<string | null>(null);
  const [inspectTab, setInspectTab] = useState<InspectorTab>('overview');

  const demoHosts = useMemo(() => (demoMode ? createDemoHosts() : []), [demoMode]);
  const realHosts = useMemo(
    () => (hosts.data ?? []).map((h) => enrichHost(h, unavailable, now)),
    [hosts.data, unavailable, now],
  );
  const allHosts = realHosts.length > 0 ? realHosts : demoHosts;
  const hasHosts = allHosts.length > 0;

  const filteredHosts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allHosts.filter((h) => {
      if (statusFilter !== 'All' && h.status !== statusFilter) return false;
      if (envFilter !== 'all' && h.meta.environment !== envFilter) return false;
      if (q) {
        const hay = `${h.name} ${h.meta.environment}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allHosts, search, envFilter, statusFilter]);

  // Fleet KPI calculations
  const kpi = useMemo(() => {
    const total = allHosts.length;
    const online = allHosts.filter((h) => h.status === 'Online').length;
    const dockerRunning = allHosts.reduce((acc, h) => acc + h.dockerRunning, 0);
    const dockerStopped = allHosts.reduce((acc, h) => acc + h.dockerStopped, 0);
    const dockerUnhealthy = allHosts.reduce((acc, h) => acc + h.dockerUnhealthy, 0);
    const systemdActive = allHosts.reduce((acc, h) => acc + h.systemdActive, 0);
    const systemdFailed = allHosts.reduce((acc, h) => acc + h.systemdFailed, 0);
    const avgCpu = total ? Math.round(allHosts.reduce((acc, h) => acc + h.meta.cpuPercent, 0) / total) : 0;
    const avgMem = total ? Math.round(allHosts.reduce((acc, h) => acc + h.meta.memoryPercent, 0) / total) : 0;
    const avgDisk = total ? Math.round(allHosts.reduce((acc, h) => acc + h.meta.diskPercent, 0) / total) : 0;
    return {
      total,
      online,
      dockerRunning,
      dockerStopped,
      dockerUnhealthy,
      systemdActive,
      systemdFailed,
      avgCpu,
      avgMem,
      avgDisk,
    };
  }, [allHosts]);

  const inspectedHost = useMemo(
    () => allHosts.find((h) => h.id === inspectHostId) ?? null,
    [allHosts, inspectHostId],
  );

  async function registerHost(name: string, env: HostEnvironment, runtime: RuntimeMode) {
    setBusy(true);
    setError('');
    try {
      const issued = await request<Credential>('/api/v1/hosts', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      saveHostTag(issued.id, env, runtime);
      setCredential(issued);
      setAddModalOpen(true);
      setDemoMode(false);
      await hosts.refetch();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function rotateHost(host: EnrichedHost) {
    if (
      !window.confirm(
        `Rotate token for ${host.name}? This revokes the current token and clears the inventory. Running services are unaffected.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      const issued = await request<Credential>(`/api/v1/hosts/${host.id}/token`, {
        method: 'POST',
      });
      setCredential(issued);
      setInspectHostId(null);
      setAddModalOpen(true);
      await hosts.refetch();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeHost(host: EnrichedHost) {
    if (
      !window.confirm(
        `Remove ${host.name}? This revokes the current token and clears the inventory. Running services are unaffected.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await request<undefined>(`/api/v1/hosts/${host.id}`, { method: 'DELETE' });
      if (inspectHostId === host.id) setInspectHostId(null);
      await hosts.refetch();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copyIp(host: EnrichedHost, e: React.MouseEvent) {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(host.meta.ip);
      setCopiedIpId(host.id);
      window.setTimeout(() => setCopiedIpId(null), 1600);
    } catch {
      // ignore
    }
  }

  function openInspector(host: EnrichedHost, tab: InspectorTab = 'overview') {
    setInspectHostId(host.id);
    setInspectTab(tab);
  }

  return (
    <section className="space-y-5 text-sm text-slate-300">
      {/* ====================================================================
          Part 1: Unified Compact Page Header
          ==================================================================== */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            Docker &amp; Linux
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Monitor Compose containers, systemd services, and HTTP checks across your fleet.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300"
            aria-live="polite"
          >
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
            </span>
            Auto-refresh 5s
          </span>

          {admin && <button
            type="button"
            className="tp-button"
            onClick={onOpenAlerts}
          >
            <Bell size={15} aria-hidden="true" />
            Notification channels
          </button>}

          {admin && hasHosts && (
            <button
              type="button"
              className="tp-button tp-button-primary"
              onClick={() => {
                setError('');
                setCredential(undefined);
                setAddModalOpen(true);
              }}
            >
              <Plus size={16} aria-hidden="true" />
              Add Server
            </button>
          )}
        </div>
      </header>

      {(error || hosts.error) && (
        <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/35 px-3.5 py-2.5 text-xs text-rose-200">
          {error || hosts.error?.message}
        </p>
      )}

      {/* Demo mode banner */}
      {demoMode && realHosts.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/35 bg-indigo-950/25 px-4 py-2.5 text-xs text-sky-200">
          <span>
            Viewing <strong>Demo Fleet</strong> preview ({demoHosts.length} simulated hosts). Connect a real server whenever you&apos;re ready.
          </span>
          <button
            type="button"
            className="font-semibold text-sky-300 underline-offset-2 hover:underline"
            onClick={() => setDemoMode(false)}
          >
            Exit demo preview
          </button>
        </div>
      )}

      {/* ====================================================================
          Part 1: Fleet KPI Strip (Visible when servers are connected)
          ==================================================================== */}
      {hasHosts && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="tp-panel flex flex-col gap-1.5 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Hosts Online</span>
              <Server size={14} className="text-slate-500" aria-hidden="true" />
            </div>
            <div className="flex items-center gap-2 text-lg font-semibold text-white">
              <span
                className={`h-2.5 w-2.5 rounded-full ${kpi.online === kpi.total ? 'bg-emerald-400' : kpi.online > 0 ? 'bg-amber-400' : 'bg-rose-400'}`}
                aria-hidden="true"
              />
              <span className="font-mono tabular-nums">
                {kpi.online} / {kpi.total} Online
              </span>
            </div>
          </div>

          <div className="tp-panel flex flex-col gap-1.5 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Docker Containers</span>
              <Box size={14} className="text-slate-500" aria-hidden="true" />
            </div>
            <div className="flex flex-wrap items-baseline gap-1.5 font-mono text-sm font-semibold tabular-nums">
              <span className="text-emerald-300">{kpi.dockerRunning} Running</span>
              <span className="text-slate-600">/</span>
              <span className="text-slate-300">{kpi.dockerStopped} Stopped</span>
              <span className="text-slate-600">/</span>
              <span className={kpi.dockerUnhealthy > 0 ? 'text-rose-300' : 'text-slate-400'}>
                {kpi.dockerUnhealthy} Unhealthy
              </span>
            </div>
          </div>

          <div className="tp-panel flex flex-col gap-1.5 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Systemd Services</span>
              <Activity size={14} className="text-slate-500" aria-hidden="true" />
            </div>
            <div className="flex flex-wrap items-baseline gap-1.5 font-mono text-sm font-semibold tabular-nums">
              <span className="text-emerald-300">{kpi.systemdActive} Active</span>
              <span className="text-slate-600">/</span>
              <span className={kpi.systemdFailed > 0 ? 'text-rose-300' : 'text-slate-400'}>
                {kpi.systemdFailed} Failed
              </span>
            </div>
          </div>

          {realHosts.length ? <div className="tp-panel p-4"><p>HTTP checks</p><strong>{realHosts.reduce((sum, h) => sum + (h.snapshot?.checks?.length ?? 0), 0)}</strong></div> : <div className="tp-panel flex flex-col gap-1.5 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Avg Host Load</span>
              <Cpu size={14} className="text-slate-500" aria-hidden="true" />
            </div>
            <div className="flex flex-wrap items-baseline gap-1.5 font-mono text-sm font-semibold tabular-nums">
              <span className={textColorForPct(kpi.avgCpu)}>CPU {kpi.avgCpu}%</span>
              <span className="text-slate-600">·</span>
              <span className={textColorForPct(kpi.avgMem)}>Mem {kpi.avgMem}%</span>
              <span className="text-slate-600">·</span>
              <span className={textColorForPct(kpi.avgDisk)}>Disk {kpi.avgDisk}%</span>
            </div>
          </div>}
        </div>
      )}

      {/* Loading skeleton */}
      {hosts.isLoading && !demoMode && (
        <div className="tp-panel p-6 text-center text-slate-400">Loading servers…</div>
      )}

      {/* ====================================================================
          Part 2: Pro-Level Empty State & Guided 2-Step Onboarding
          ==================================================================== */}
      {!hasHosts && !addModalOpen && !hosts.isLoading && (
        <HostOnboarding
          admin={admin}
          credential={credential}
          registeredHost={credential ? hosts.data?.find((h) => h.id === credential.id) : undefined}
          unavailable={unavailable}
          busy={busy}
          error={error}
          onRegister={registerHost}
          onLoadDemo={() => setDemoMode(true)}
          onFinish={() => setCredential(undefined)}
        />
      )}

      {/* ====================================================================
          Part 3: Active Host Fleet View
          ==================================================================== */}
      {hasHosts && (
        <div className="space-y-4">
          {/* Search, Tag & Status Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-1 flex-wrap items-center gap-2.5">
              <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  placeholder="Search hostname, IP, OS…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs text-white placeholder:text-slate-500"
                />
              </div>

              <select
                aria-label="Filter by environment tag"
                value={envFilter}
                onChange={(e) => setEnvFilter(e.target.value as 'all' | HostEnvironment)}
                className="tp-input rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
              >
                <option value="all">All envs</option>
                <option value="prod">#prod</option>
                <option value="staging">#staging</option>
                <option value="dev">#dev</option>
              </select>

              <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs" role="group" aria-label="Status filter">
                {(['All', 'Online', 'Degraded', 'Offline'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setStatusFilter(status)}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      statusFilter === status
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>
            </div>

            <div className={realHosts.length ? "hidden" : "inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs"} role="group" aria-label="View mode">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'cards' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <LayoutGrid size={13} aria-hidden="true" />
                Cards
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'table' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <List size={13} aria-hidden="true" />
                Table
              </button>
            </div>
          </div>

          {filteredHosts.length === 0 ? (
            <div className="tp-panel p-8 text-center text-xs text-slate-400">
              No hosts match the active search or filters.
            </div>
          ) : realHosts.length ? (
            <div className="grid gap-4">
              {filteredHosts.map(host => {
                const stale = unavailable || host.stale;
                return <article key={host.id} className={panel}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="break-all text-lg font-semibold text-white">{host.name}</h2>
                      {admin && <p className="break-all text-xs text-slate-400">Server ID · <code>{host.id}</code></p>}
                      <p className={stale ? 'text-amber-300' : 'text-slate-400'}>{host.reportedAt
                        ? (stale ? 'Stale inventory · ' : 'Last report · ') + new Date(host.reportedAt).toLocaleString()
                        : 'Waiting for first report'}</p>
                    </div>
                    {admin && !credential && <div className="flex gap-2">
                      <button className="tp-button" disabled={busy} onClick={() => rotateHost(host)}>Rotate token</button>
                      <button className="tp-button" disabled={busy} onClick={() => removeHost(host)}>Remove</button>
                    </div>}
                  </div>
                  {host.snapshot?.checks?.map(check => {
                    const down = check.failures >= 3;
                    const label = down ? 'Website down' : check.failures ? 'Check failed' : 'Reachable';
                    return <div key={check.name} role={down && !stale ? 'alert' : undefined}
                      className={'rounded-lg border p-3 break-words ' + (stale ? 'border-slate-700 text-slate-400' : down
                        ? 'border-rose-500/50 bg-rose-950/40 text-rose-200' : check.failures ? 'border-amber-600 text-amber-200' : 'border-emerald-800 text-emerald-200')}>
                      <strong>{stale && 'Last seen · '}{label} · {check.name}</strong>
                      <p>{check.status ? 'HTTP ' + check.status : 'No HTTP response'} · {check.external ? 'External HTTPS' : 'Local check'}
                        {check.failures > 0 && !down && ' · ' + check.failures + ' of 3 failures'}</p>
                      {check.target && <p>Crash recovery configured for {check.target}</p>}
                    </div>;
                  })}
                  {host.snapshot?.services.map((s, index) => <div key={index} className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-700 pt-3">
                    <div className="min-w-0"><h3 className="break-all font-medium text-white">{s.name}</h3>
                      <p className="text-xs text-slate-400">{s.source === 'COMPOSE' ? 'Docker Compose' : 'systemd'} · Restarts {s.restarts}
                        {s.ports.length > 0 && ' · Published ports ' + s.ports.join(', ')}</p></div>
                    <span className={stale ? 'text-slate-400' : s.state !== 'RUNNING' || ['UNHEALTHY','STARTING'].includes(s.health)
                      ? 'text-amber-300' : s.health === 'HEALTHY' ? 'text-emerald-300' : 'text-sky-200'}>
                      {stale && 'Last seen · '}{s.state} · {s.health === 'UNCHECKED' ? 'Health unchecked' : s.health}
                    </span>
                  </div>)}
                </article>;
              })}
            </div>
          ) : viewMode === 'cards' ? (
            /* High-Signal Host Cards Grid */
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {filteredHosts.map((host) => (
                <article
                  key={host.id}
                  onClick={() => openInspector(host, 'overview')}
                  className="tp-panel flex cursor-pointer flex-col gap-4 p-5 transition-colors hover:border-slate-600"
                >
                  {/* Card Top: Hostname + Heartbeat Badge */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-base font-semibold text-white">
                          {host.name}
                        </h2>
                        <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-slate-300">
                          {host.meta.environment}
                        </span>
                        <span className="rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-400">
                          {host.meta.os}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-xs text-slate-400">
                        <button
                          type="button"
                          onClick={(e) => copyIp(host, e)}
                          className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-300 hover:text-white"
                          title="Copy IP address"
                        >
                          {host.meta.ip}
                          {copiedIpId === host.id ? (
                            <Check size={11} className="text-emerald-300" />
                          ) : (
                            <Copy size={11} />
                          )}
                        </button>
                        <span>·</span>
                        <span>uptime {host.meta.uptime}</span>
                      </div>
                    </div>

                    <span
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${statusBadgeStyle(host.status)}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${statusDotColor(host.status)}`} />
                      {host.status} · {host.heartbeatLabel}
                    </span>
                  </div>

                  {/* Inline Resource Bars */}
                  <div className="space-y-2 rounded-xl border border-slate-800/80 bg-slate-950/50 p-3">
                    <ResourceBar label="CPU" value={host.meta.cpuPercent} />
                    <ResourceBar label="RAM" value={host.meta.memoryPercent} />
                    <ResourceBar label="Disk" value={host.meta.diskPercent} />
                  </div>

                  {/* Workload Pills & Quick Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-900 px-2.5 py-1 font-medium text-slate-200">
                        <Box size={12} className="text-sky-300" aria-hidden="true" />
                        Docker: {host.dockerRunning} running
                        {host.dockerUnhealthy > 0 && (
                          <span className="text-rose-300">({host.dockerUnhealthy} unhealthy)</span>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-900 px-2.5 py-1 font-medium text-slate-200">
                        <Server size={12} className="text-emerald-300" aria-hidden="true" />
                        systemd: {host.systemdActive} active ({host.systemdFailed} failed)
                      </span>
                    </div>

                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => openInspector(host, 'overview')}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-indigo-400/60 hover:text-white"
                      >
                        Inspect host
                      </button>
                      <button
                        type="button"
                        onClick={() => openInspector(host, 'containers')}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-indigo-400/60 hover:text-white"
                      >
                        Containers
                      </button>
                      <button
                        type="button"
                        onClick={() => openInspector(host, 'logs')}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-indigo-400/60 hover:text-white"
                      >
                        <ScrollText size={11} aria-hidden="true" />
                        Live logs
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            /* High-Density Table View */
            <div className="tp-panel overflow-x-auto">
              <table className="w-full min-w-[780px] text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/70 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-3 font-medium">Host</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">CPU / RAM / Disk</th>
                    <th className="px-4 py-3 font-medium">Workloads</th>
                    <th className="px-4 py-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {filteredHosts.map((host) => (
                    <tr
                      key={host.id}
                      onClick={() => openInspector(host, 'overview')}
                      className="cursor-pointer transition-colors hover:bg-slate-800/30"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-white">{host.name}</span>
                          <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                            {host.meta.environment}
                          </span>
                        </div>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                          {host.meta.ip} · {host.meta.os}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusBadgeStyle(host.status)}`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${statusDotColor(host.status)}`} />
                          {host.status} · {host.heartbeatLabel}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px]">
                        <span className={textColorForPct(host.meta.cpuPercent)}>{host.meta.cpuPercent}%</span>
                        <span className="text-slate-600"> / </span>
                        <span className={textColorForPct(host.meta.memoryPercent)}>{host.meta.memoryPercent}%</span>
                        <span className="text-slate-600"> / </span>
                        <span className={textColorForPct(host.meta.diskPercent)}>{host.meta.diskPercent}%</span>
                      </td>
                      <td className="px-4 py-3 text-[11px] text-slate-300">
                        Docker: {host.dockerRunning} · systemd: {host.systemdActive} ({host.systemdFailed} failed)
                      </td>
                      <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => openInspector(host, 'overview')}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-indigo-400/60 hover:text-white"
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          Add Server Modal (when servers already exist)
          ==================================================================== */}
      {addModalOpen && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Add Server"
          onClick={(e) => {
            if (e.target === e.currentTarget && !credential) setAddModalOpen(false);
          }}
        >
          <div className="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl">
            {!credential && <button
              type="button"
              onClick={() => setAddModalOpen(false)}
              aria-label="Close add server dialog"
              className="tp-icon-button absolute right-4 top-4 z-10 h-8 w-8"
            >
              <X size={16} aria-hidden="true" />
            </button>}
            <HostOnboarding
              compactModal
              admin={admin}
              credential={credential}
              registeredHost={credential ? hosts.data?.find((h) => h.id === credential.id) : undefined}
              unavailable={unavailable}
              busy={busy}
              error={error}
              onRegister={registerHost}
              onFinish={() => {
                setCredential(undefined);
                setAddModalOpen(false);
              }}
            />
          </div>
        </div>, document.body
      )}

      {/* ====================================================================
          Slide-Over Host Inspector Drawer
          ==================================================================== */}
      <HostInspectorDrawer
        host={inspectedHost}
        initialTab={inspectTab}
        admin={admin}
        busy={busy}
        onClose={() => setInspectHostId(null)}
        onRotate={rotateHost}
        onRemove={removeHost}
      />


    </section>
  );
}
