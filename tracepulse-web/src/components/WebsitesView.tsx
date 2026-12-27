import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueries, useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bell,
  Check,
  Copy,
  Download,
  Globe2,
  LayoutGrid,
  Lock,
  Network,
  RefreshCw,
  RotateCcw,
  Search,
  Table2,
  Terminal,
  Undo2,
  X,
} from 'lucide-react';
import { api, request } from '../services/api';
import { releaseHealth } from '../services/intelligence';
import type { Cluster, Workload } from '../types/api';
import { AgentEnrollmentPanel } from './AgentEnrollmentPanel';
import { DeploymentActionPanel } from './IntelligenceViews';
import { EmptyState, PanelSkeleton, StatusBadge } from './ui';

type Route = {
  deployment: string;
  uid: string;
  service: string;
  host: string | null;
  path: string | null;
  port: number;
  nodePort: number | null;
  exposure: string;
  tls: boolean;
};
type Discovery = { observedAt: string | null; routes: Route[] | null; direct: boolean; actions: boolean };
type Props = {
  cluster: Cluster;
  workloads: Workload[];
  admin: boolean;
  loading: boolean;
  error?: string;
  refresh: () => void;
  connect: () => void;
  openTopology?: () => void;
  metrics: (w: Workload) => void;
  alerts: () => void;
};
type Site = {
  workload: Workload;
  routes: Route[];
  discovery?: Discovery;
  stale: boolean;
  isExternal: boolean;
  isSystem: boolean;
  hasTls: boolean;
};
type InspectorTab = 'overview' | 'logs';
type ExposureFilter = 'all' | 'external' | 'internal' | 'degraded';
type SortKey = 'name' | 'replicas';

const input = 'tp-input rounded-lg border px-3 py-2 text-sm';

const fresh = (date: string | null, seconds: number) => {
  const age = date ? Date.now() - Date.parse(date) : NaN;
  return age >= -30000 && age < seconds * 1000;
};

function isSystemService(name: string, routes: Route[]) {
  const hay = [name, ...routes.map((r) => r.service)].join(' ').toLowerCase();
  return /state-metrics|metrics-server|exporter|prometheus|kube-dns|coredns|grafana/.test(hay);
}

function health({ workload: w, stale }: Site): ['Ready' | 'Degraded' | 'Unavailable' | 'Stopped' | 'Unknown', string] {
  if (stale) return ['Unknown', 'No recent discovery report.'];
  if (!w.desiredReplicas) return ['Stopped', 'Desired replica count is zero.'];
  if (!w.readyReplicas) return ['Unavailable', 'No replicas are ready.'];
  if (w.availableReplicas < w.desiredReplicas || w.readyReplicas < w.desiredReplicas)
    return ['Degraded', 'Some replicas are still starting.'];
  return ['Ready', 'Ready'];
}

function isRouteExternal(routes: Route[]) {
  return routes.some((r) => Boolean(r.host) || Boolean(r.nodePort) || /loadbalancer|nodeport|ingress/i.test(r.exposure || ''));
}

function primaryAddress(routes: Route[]) {
  const ingress = routes.filter((r) => r.host);
  const chosen = (ingress.length ? ingress : routes)[0];
  if (!chosen) return '—';
  return chosen.host
    ? `${chosen.tls ? 'https://' : 'http://'}${chosen.host}${chosen.path || '/'}`
    : `${chosen.service}:${chosen.port}${chosen.nodePort ? ` · NodePort ${chosen.nodePort}` : ''}`;
}

function logHint(text: string) {
  if (/out of memory|heap limit|oomkilled/i.test(text)) return 'Memory pressure detected. Check memory limits before restarting.';
  if (/connection refused|ECONNREFUSED/i.test(text)) return 'A connection was refused. Verify dependency host and port.';
  if (/ENOTFOUND|EAI_AGAIN|no such host/i.test(text)) return 'Hostname could not be resolved. Check service DNS.';
  if (/permission denied|EACCES/i.test(text)) return 'Access denied. Check container permissions and service account.';
  if (/too many clients|remaining connection slots|pool exhausted/i.test(text)) return 'Connection pool may be full. Check database incidents.';
  return null;
}

function CopyAddressButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(value);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border text-slate-400 transition-colors hover:text-white"
      style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface-elevated)' }}
      title={copied ? 'Copied!' : 'Copy address'}
      aria-label={copied ? 'Copied address' : `Copy ${value}`}
    >
      {copied ? <Check size={12} style={{ color: 'var(--tp-signal)' }} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
    </button>
  );
}

export function LogExplorer({ workloads }: { workloads: Workload[] }) {
  const [selected, setSelected] = useState('');
  const deployments = workloads.filter(w => w.kind?.toLowerCase() === 'deployment');
  const current = deployments.find(w => w.id === selected);
  return (
    <section className="tp-panel min-w-0 space-y-4 p-4">
      <div className="tp-page-heading">
        <h1>Deployment logs</h1>
        <p>Choose a deployment and pod to follow its latest log lines.</p>
      </div>
      {deployments.length ? (
        <label className="block text-sm">
          Deployment
          <select className={input + ' mt-1 w-full min-w-0'} value={current?.id ?? ''}
            onChange={e => setSelected(e.target.value)}>
            <option value="">Select a deployment</option>
            {deployments.map(w => <option key={w.id} value={w.id}>{w.namespace}/{w.name}</option>)}
          </select>
        </label>
      ) : <p>No deployments found in this cluster.</p>}
      {current && <LiveLogsPanel key={current.id} id={current.id} />}
    </section>
  );
}

function LiveLogsPanel({ id, initialPod }: { id: string; initialPod?: string }) {
  const [selected, select] = useState(initialPod ?? '');
  const [paused, pause] = useState(false);
  const [filter, setFilter] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (initialPod) select(initialPod);
  }, [initialPod]);

  const pods = useQuery({ queryKey: ['site-pods', id], queryFn: () => api.listPods(id), refetchInterval: paused ? false : 15000 });
  const pod = pods.data?.find((p) => p.name === selected) ?? pods.data?.[0];
  const logs = useQuery({
    queryKey: ['site-logs', id, pod?.name],
    enabled: !!pod && !pods.isError && !paused,
    queryFn: () => request<{ text: string; container: string; retrievedAt: string }>('/api/v1/workloads/' + id + '/logs?' + new URLSearchParams({ pod: pod!.name })),
    retry: false,
    gcTime: 0,
    refetchInterval: 5000,
  });

  const rawText = logs.data?.text ?? '';
  const filteredText = filter.trim()
    ? rawText.split('\n').filter((line) => line.toLowerCase().includes(filter.trim().toLowerCase())).join('\n')
    : rawText;
  const hint = logHint(rawText);

  function handleDownload() {
    const blob = new Blob([rawText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${pod?.name ?? id}-logs.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Pod" className={input + ' min-w-0 flex-1 text-xs'} style={{ minBlockSize: '34px' }} value={pod?.name ?? ''} disabled={paused} onChange={(e) => select(e.target.value)}>
          {pods.data?.map((p) => (
            <option key={p.name} value={p.name}>{p.name} ({p.restarts} restarts)</option>
          ))}
        </select>
        <button type="button" className="tp-button min-h-8 px-2.5 text-xs" onClick={() => pause(!paused)}>
          {paused ? 'Resume' : 'Pause'}
        </button>
      </div>

      <div className="flex items-center gap-2">
        <span className="tp-search min-h-8 flex-1" style={{ minHeight: '34px' }}>
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            placeholder="Filter logs…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            style={{ minHeight: '32px', fontSize: '0.75rem' }}
          />
        </span>
        <button
          type="button"
          className="tp-icon-button h-8 w-8"
          disabled={!rawText}
          title={copied ? 'Copied!' : 'Copy logs'}
          onClick={() => {
            void navigator.clipboard?.writeText(filteredText);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={13} style={{ color: 'var(--tp-signal)' }} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
        </button>
        <button type="button" className="tp-icon-button h-8 w-8" disabled={!rawText} title="Download logs" onClick={handleDownload}>
          <Download size={13} aria-hidden="true" />
        </button>
      </div>

      {pods.error || logs.error ? (
        <p role="alert" className="rounded-lg border p-3 text-rose-200" style={{ borderColor: 'var(--tp-danger-border)', background: 'var(--tp-danger-soft)' }}>
          Logs unavailable. {(pods.error ?? logs.error)?.message}
        </p>
      ) : !pod ? (
        <p className="text-slate-400">{pods.isPending ? 'Loading pods…' : 'No pods found.'}</p>
      ) : logs.data ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>Container: <strong className="font-mono text-white">{logs.data.container}</strong> · {pod.phase}</span>
            <span>{paused ? 'Paused' : 'Live 5s'}</span>
          </div>
          {hint && <p className="rounded-lg border p-2.5 text-amber-200" style={{ borderColor: 'var(--tp-warning-border)', background: 'var(--tp-warning-soft)' }}>{hint}</p>}
          <pre
            className="max-h-[46vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-800 p-3 font-mono text-xs leading-relaxed"
            style={{ backgroundColor: '#0b0f19', color: '#f1f5f9' }}
          >
            {filteredText ? (
              filteredText.split('\n').map((line, i) => {
                const isError = /\b(ERROR|FATAL|PANIC|EXCEPTION)\b|\s[45]\d\d\s/i.test(line);
                const isWarn = /\b(WARN|WARNING)\b/i.test(line);
                const isOk = /\s2\d\d\s|\bOK\b/.test(line);
                const isInfo = /\bINFO\b/i.test(line);
                const color = isError
                  ? '#fb7185'
                  : isWarn
                    ? '#fcd34d'
                    : isOk
                      ? '#34d399'
                      : isInfo
                        ? '#38bdf8'
                        : '#f1f5f9';
                return (
                  <span key={i} className="block" style={{ color }}>
                    {line}
                  </span>
                );
              })
            ) : (
              <span style={{ color: '#94a3b8' }}>
                {filter ? 'No lines match filter.' : 'No output from this container yet.'}
              </span>
            )}
          </pre>
        </>
      ) : (
        <p className="text-slate-400">{paused ? 'Paused' : 'Fetching logs…'}</p>
      )}
    </div>
  );
}

function Rollback({ id }: { id: string }) {
  const assessment = useQuery({ queryKey: ['site-release', id], queryFn: () => releaseHealth(id, 10, 5), retry: false });
  const report = assessment.data;
  if (!report) return <p role="status" className="text-xs text-slate-400">{assessment.error?.message ?? 'Checking release history…'}</p>;
  const revision = report.eligibility === 'REVIEW_SCHEMA_AND_OWNERSHIP' ? report.lastKnownHealthyRevision : null;
  return (
    <div onClick={(e) => e.stopPropagation()} className="space-y-2">
      <p className="text-xs text-slate-300">
        {revision ? `Review schema compatibility before restoring revision ${revision}.` : `Rollback unavailable. ${report.eligibility.toLowerCase().replaceAll('_', ' ')}.`}
      </p>
      <DeploymentActionPanel workloadId={id} rollbackRevision={revision ?? undefined} />
    </div>
  );
}

function EndpointInspectorDrawer({
  site,
  initialTab,
  canReadLogs,
  onClose,
  onMetrics,
  onTopology,
  onAlerts,
}: {
  site: Site;
  initialTab: InspectorTab;
  canReadLogs: boolean;
  onClose: () => void;
  onMetrics: () => void;
  onTopology?: () => void;
  onAlerts?: () => void;
}) {
  const [tab, setTab] = useState<InspectorTab>(initialTab);
  const [logPod, setLogPod] = useState<string>('');

  const podsQuery = useQuery({
    queryKey: ['site-pods', site.workload.id],
    enabled: canReadLogs && tab === 'overview',
    queryFn: () => api.listPods(site.workload.id),
    refetchInterval: 15000,
  });

  useEffect(() => {
    setTab(canReadLogs ? initialTab : 'overview');
  }, [initialTab, site.workload.id, canReadLogs]);

  // Lock background page scroll while drawer is open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  const address = primaryAddress(site.routes);
  const [status] = health(site);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ background: 'rgba(6, 7, 14, 0.72)', backdropFilter: 'blur(4px)' }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Endpoint inspector for ${site.workload.name}`}
        className="flex h-screen w-[460px] max-w-[92vw] flex-col border-s"
        style={{ borderColor: 'var(--tp-border-strong)', background: 'var(--tp-surface)', boxShadow: 'var(--tp-shadow-dialog)' }}
      >
        {/* Sticky Header */}
        <header className="shrink-0 space-y-3 border-b p-4" style={{ borderColor: 'var(--tp-border)' }}>
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg border"
                style={{
                  borderColor: site.isExternal ? 'var(--tp-signal-border)' : 'var(--tp-border)',
                  background: site.isExternal ? 'var(--tp-signal-soft)' : 'var(--tp-surface-elevated)',
                  color: site.isExternal ? 'var(--tp-signal-text)' : 'var(--tp-muted)',
                }}
              >
                {site.isExternal ? <Globe2 size={17} aria-hidden="true" /> : <Lock size={16} aria-hidden="true" />}
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-white">{site.workload.name}</h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                  <span>{site.workload.namespace}</span>
                  <StatusBadge tone={site.isExternal ? 'primary' : 'neutral'}>{site.isExternal ? 'External' : 'Internal'}</StatusBadge>
                  <StatusBadge dot tone={status === 'Ready' ? 'success' : status === 'Unavailable' ? 'danger' : 'warning'}>{status}</StatusBadge>
                </div>
              </div>
            </div>
            <button type="button" className="tp-icon-button h-8 w-8 shrink-0" aria-label="Close inspector" onClick={onClose}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}>
            <span className="truncate font-mono text-xs text-sky-200">{address}</span>
            <CopyAddressButton value={address} />
          </div>

          <div className="tp-topo-segmented grid w-full grid-cols-2" role="tablist" aria-label="Inspector tabs">
            {([
              ['overview', 'Overview'],
              ['logs', 'Live Logs'],
            ] as const).filter(([key]) => key !== 'logs' || canReadLogs).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-pressed={tab === key} aria-selected={tab === key} onClick={() => setTab(key)} className="justify-center px-1 text-[11px]">
                {label}
              </button>
            ))}
          </div>
        </header>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {tab === 'overview' && (
            <>
              {/* Upgraded Routing Map surfacing pod restarts */}
              <div className="space-y-2.5 rounded-lg border p-3.5 text-xs" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}>
                <p className="font-semibold text-white">Routing map</p>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded border px-2 py-1" style={{ borderColor: 'var(--tp-border)' }}>{site.isExternal ? 'Ingress / NodePort' : 'ClusterIP'}</span>
                  <ArrowRight size={12} className="text-slate-400" aria-hidden="true" />
                  <span className="rounded border px-2 py-1 font-mono text-sky-200" style={{ borderColor: 'var(--tp-border)' }}>
                    {site.routes[0]?.service}:{site.routes[0]?.port}
                  </span>
                </div>
                {podsQuery.data && podsQuery.data.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <p className="text-[11px] text-slate-400">Target pods ({site.workload.readyReplicas}/{site.workload.desiredReplicas} ready):</p>
                    {podsQuery.data.map((pod) => {
                      const hasRestarts = pod.restarts > 0;
                      return (
                        <button
                          key={pod.name}
                          type="button"
                          onClick={() => { setLogPod(pod.name); setTab('logs'); }}
                          className="flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-[11px] transition-colors hover:border-[var(--tp-accent-border)]"
                          style={{
                            borderColor: hasRestarts ? 'var(--tp-warning-border)' : 'var(--tp-border)',
                            background: hasRestarts ? 'var(--tp-warning-soft)' : 'var(--tp-surface)',
                          }}
                        >
                          <span className="truncate font-mono text-white">{pod.name}</span>
                          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" style={{ color: hasRestarts ? 'var(--tp-warning-text)' : 'var(--tp-signal-text)' }}>
                            {hasRestarts && <AlertTriangle size={11} aria-hidden="true" />}
                            {hasRestarts ? `${pod.restarts} restarts` : pod.phase}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

            </>
          )}

          {canReadLogs && tab === 'logs' && <LiveLogsPanel id={site.workload.id} initialPod={logPod} />}

        </div>

        {/* Sticky Footer */}
        <footer className="grid shrink-0 grid-cols-3 gap-2 border-t p-3" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface)' }}>
          <button type="button" className="tp-button min-h-9 px-2 text-xs" onClick={() => { onMetrics(); onClose(); }}>
            <Activity size={13} aria-hidden="true" />
            Metrics
          </button>
          {onTopology ? (
            <button type="button" className="tp-button min-h-9 px-2 text-xs" onClick={() => { onTopology(); onClose(); }}>
              <Network size={13} aria-hidden="true" />
              Topology
            </button>
          ) : (
            <button type="button" className="tp-button min-h-9 px-2 text-xs" onClick={() => setTab('logs')}>
              <Terminal size={13} aria-hidden="true" />
              Logs
            </button>
          )}
          {onAlerts && <button type="button" className="tp-button min-h-9 px-2 text-xs" onClick={() => { onAlerts(); onClose(); }}>
            <Bell size={13} aria-hidden="true" />
            Alert
          </button>}
        </footer>
      </aside>
    </div>,
    document.body,
  );
}

function SiteCard({
  site,
  admin,
  metrics,
  onInspect,
  onOpenLogs,
}: {
  site: Site;
  admin: boolean;
  metrics: Props['metrics'];
  onInspect: (site: Site) => void;
  onOpenLogs: (site: Site) => void;
}) {
  const { workload: w, routes, discovery, stale, isExternal } = site;
  const [panel, show] = useState('');
  const [status] = health(site);
  const address = primaryAddress(routes);
  const operate = admin && discovery?.direct && !stale;
  const toggle = (name: string) => show(panel === name ? '' : name);

  return (
    <article
      className="tp-panel min-w-0 cursor-pointer space-y-3 p-4 transition-all hover:border-[var(--tp-accent-border)] sm:p-5"
      onClick={() => onInspect(site)}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg border"
            style={{
              borderColor: isExternal ? 'var(--tp-signal-border)' : 'var(--tp-border)',
              background: isExternal ? 'var(--tp-signal-soft)' : 'var(--tp-surface-elevated)',
              color: isExternal ? 'var(--tp-signal-text)' : 'var(--tp-muted)',
            }}
          >
            {isExternal ? <Globe2 size={17} aria-hidden="true" /> : <Lock size={16} aria-hidden="true" />}
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-white">{w.name}</h2>
            <p className="text-xs text-slate-400">
              {w.namespace} · <span className="tabular-nums">{w.readyReplicas}/{w.desiredReplicas} ready</span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone={isExternal ? 'primary' : 'neutral'}>{isExternal ? 'External' : 'Internal'}</StatusBadge>
          <StatusBadge dot tone={status === 'Ready' ? 'success' : status === 'Unavailable' ? 'danger' : 'warning'}>{status}</StatusBadge>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}>
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs text-sky-200">{address}</span>
          <CopyAddressButton value={address} />
        </div>
      </div>


      <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="tp-button min-h-8 px-2.5 text-xs" onClick={() => metrics(w)}>
          <Activity size={13} aria-hidden="true" />
          Metrics
        </button>
        {operate && (
          <button type="button" className="tp-button min-h-8 px-2.5 text-xs" onClick={() => onOpenLogs(site)}>
            <Terminal size={13} aria-hidden="true" />
            Live logs
          </button>
        )}
        {operate && discovery.actions && (
          <>
            <button type="button" className="tp-button min-h-8 px-2.5 text-xs" aria-expanded={panel === 'restart'} onClick={() => toggle('restart')}>
              <RotateCcw size={13} aria-hidden="true" />
              Restart
            </button>
            <button type="button" className="tp-button min-h-8 px-2.5 text-xs" aria-expanded={panel === 'rollback'} onClick={() => toggle('rollback')}>
              <Undo2 size={13} aria-hidden="true" />
              Rollback
            </button>
          </>
        )}
      </div>

      {operate && discovery.actions && panel === 'restart' && <DeploymentActionPanel workloadId={w.id} allowRestart />}
      {operate && discovery.actions && panel === 'rollback' && <Rollback id={w.id} />}
    </article>
  );
}

export default function WebsitesView({
  cluster,
  workloads,
  admin,
  loading,
  error,
  refresh,
  connect,
  openTopology,
  metrics,
  alerts,
}: Props) {
  const [namespace, choose] = useState('');
  const [search, filter] = useState('');
  const [exposureFilter, setExposureFilter] = useState<ExposureFilter>('all');
  const [hideSystem, setHideSystem] = useState(true);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortAsc, setSortAsc] = useState(true);
  const [inspected, setInspected] = useState<{ site: Site; tab: InspectorTab } | null>(null);

  const simulated = cluster.mode === 'SIMULATED';
  const agent = cluster.mode === 'AGENT';
  const connected = !agent || (cluster.status === 'CONNECTED' && fresh(cluster.lastHeartbeatAt, 60));
  const namespaces = [...new Set(workloads.map((w) => w.namespace))].sort();
  const selected = namespace ? [namespace] : namespaces.slice(0, 8);

  const scans = useQueries({
    queries: selected.map((ns) => ({
      queryKey: ['websites', cluster.id, ns],
      queryFn: () => request<Discovery>('/api/v1/clusters/' + cluster.id + '/websites?' + new URLSearchParams({ namespace: ns })),
      enabled: !simulated,
      refetchInterval: 60000,
      retry: false,
    })),
  });

  const sites: Site[] = [];
  for (const w of workloads) {
    if (!selected.includes(w.namespace)) continue;
    const scan = scans[selected.indexOf(w.namespace)];
    const discovery = scan?.data;
    const routes = discovery?.routes?.filter((r) => r.uid && r.uid === w.uid && r.deployment === w.name) ?? [];
    if (routes.length) {
      const hasTls = routes.some((r) => r.tls);
      sites.push({
        workload: w,
        routes,
        discovery,
        stale: !connected || !!error || scan.isError || !fresh(discovery?.observedAt ?? null, 180),
        isExternal: isRouteExternal(routes),
        isSystem: isSystemService(w.name, routes),
        hasTls,
      });
    }
  }

  const systemCount = sites.filter((s) => s.isSystem).length;
  const scopedSites = hideSystem ? sites.filter((s) => !s.isSystem) : sites;
  const readyCount = scopedSites.filter((s) => health(s)[0] === 'Ready').length;
  const externalCount = scopedSites.filter((s) => s.isExternal).length;
  const internalCount = scopedSites.length - externalCount;
  const degradedCount = scopedSites.filter((s) => health(s)[0] !== 'Ready').length;
  const isReadOnly = admin && scans.some((q) => q.data?.direct && !q.data.actions);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = scopedSites.filter((s) => {
      if (q && ![s.workload.name, ...s.routes.flatMap((r) => [r.host, r.service])].some((v) => v?.toLowerCase().includes(q))) {
        return false;
      }
      if (exposureFilter === 'external' && !s.isExternal) return false;
      if (exposureFilter === 'internal' && s.isExternal) return false;
      if (exposureFilter === 'degraded' && health(s)[0] === 'Ready') return false;
      return true;
    });
    return list.sort((a, b) => {
      const dir = sortAsc ? 1 : -1;
      if (sortKey === 'replicas') return (a.workload.readyReplicas - b.workload.readyReplicas) * dir;
      return a.workload.name.localeCompare(b.workload.name) * dir;
    });
  }, [scopedSites, search, exposureFilter, sortKey, sortAsc]);

  const busy = loading || (!simulated && scans.some((q) => q.isFetching));

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortAsc((a) => !a);
    else { setSortKey(key); setSortAsc(true); }
  }


  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspected(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="tp-page-heading">
          <h1>Websites</h1>
          <p>HTTP services, ingress routes, and deployment readiness.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isReadOnly && (
            <span
              title="The server has disabled direct restart/rollback actions for safety."
              className="inline-flex cursor-help items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium text-slate-400"
              style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface-elevated)' }}
            >
              <Lock size={11} aria-hidden="true" />
              Read-only mode
            </span>
          )}
        </div>
      </div>

      {simulated ? (
        <section className="tp-panel space-y-4 p-6">
          <Globe2 style={{ color: 'var(--tp-accent)' }} size={30} aria-hidden="true" />
          <h2 className="text-xl font-semibold text-white">Connect your first website</h2>
          <p className="max-w-xl text-sm leading-6 text-slate-300">Connect a live Kubernetes cluster to discover websites and monitor endpoints.</p>
          {admin && <button type="button" className="tp-button tp-button-primary" onClick={connect}>Connect a live cluster</button>}
        </section>
      ) : (
        <>
          <section aria-label="Website summary" className="grid grid-cols-2 gap-3">
            <div className="tp-panel p-3.5">
              <p className="text-xs font-medium text-slate-400">Endpoints ready</p>
              <p className="mt-1 flex items-center gap-2 text-2xl font-bold tabular-nums text-white">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: readyCount === scopedSites.length ? 'var(--tp-signal)' : 'var(--tp-warning)' }} />
                {readyCount} / {scopedSites.length}
              </p>
            </div>
            <div className="tp-panel p-3.5">
              <p className="text-xs font-medium text-slate-400">Exposure breakdown</p>
              <p className="mt-1 text-sm font-semibold tabular-nums text-white">{externalCount} External · {internalCount} Internal</p>
              <p className="mt-0.5 text-[11px] text-slate-400">Ingress/NodePort vs. ClusterIP</p>
            </div>
          </section>


          {agent && admin && !connected && <AgentEnrollmentPanel cluster={cluster} />}

          <div className="flex flex-wrap items-center gap-2">
            <span className="tp-search min-h-9 min-w-[200px] flex-1">
              <Search size={14} aria-hidden="true" />
              <input aria-label="Search websites" placeholder="Search websites or domains" value={search} onChange={(e) => filter(e.target.value)} />
            </span>
            <select className={input + ' min-h-9 py-1.5 text-xs md:max-w-52'} style={{ minBlockSize: '38px' }} aria-label="Website namespace" value={namespace} onChange={(e) => choose(e.target.value)}>
              <option value="">{namespaces.length > 8 ? 'First 8 namespaces' : 'All namespaces'}</option>
              {namespaces.map((n) => <option key={n}>{n}</option>)}
            </select>
            <div className="tp-topo-segmented" role="group" aria-label="View mode">
              <button type="button" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')}><LayoutGrid size={13} aria-hidden="true" />Grid</button>
              <button type="button" aria-pressed={viewMode === 'table'} onClick={() => setViewMode('table')}><Table2 size={13} aria-hidden="true" />Table</button>
            </div>
            <button type="button" className="tp-button min-h-9 px-3 text-xs" disabled={busy} onClick={() => { refresh(); scans.forEach((q) => void q.refetch()); }}>
              <RefreshCw size={13} className={busy ? 'animate-spin' : ''} aria-hidden="true" />Refresh
            </button>
            {admin && <button type="button" className="tp-button min-h-9 px-3 text-xs" onClick={alerts}><Bell size={13} aria-hidden="true" />Alerts</button>}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Exposure filter">
              {([
                ['all', `All (${scopedSites.length})`],
                ['external', `External (${externalCount})`],
                ['internal', `Internal (${internalCount})`],
                ['degraded', `Degraded (${degradedCount})`],
              ] as const).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={exposureFilter === key} onClick={() => setExposureFilter(key)} className="tp-topo-chip-toggle">{label}</button>
              ))}
            </div>
            {systemCount > 0 && (
              <button type="button" aria-pressed={hideSystem} onClick={() => setHideSystem((v) => !v)} className="tp-topo-chip-toggle">
                {hideSystem ? `Show ${systemCount} system exporter(s)` : 'Hide system exporters'}
              </button>
            )}
          </div>

          {error && <p role="alert" className="text-sm text-rose-200">{error}</p>}
          {busy && <PanelSkeleton rows={2} label="Checking routes…" />}

          {!busy && viewMode === 'grid' && visible.length > 0 && (
            <div className={'grid items-start gap-4 ' + (visible.length > 1 ? 'xl:grid-cols-2' : '')}>
              {visible.map((site) => (
                <SiteCard
                  key={site.workload.id + site.workload.uid}
                  site={site}
                  admin={admin}
                  metrics={metrics}
                  onInspect={(s) => setInspected({ site: s, tab: 'overview' })}
                  onOpenLogs={(s) => setInspected({ site: s, tab: 'logs' })}
                />
              ))}
            </div>
          )}

          {!busy && viewMode === 'table' && visible.length > 0 && (
            <div tabIndex={0} role="region" aria-label="Websites table" className="table-wrapper tp-panel rounded-lg">
              <table className="tp-table text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase tracking-wider" style={{ borderColor: 'var(--tp-border)' }}>
                    <th scope="col" className="px-4 py-3 font-semibold"><button type="button" onClick={() => toggleSort('name')} className="hover:text-white">Service / URL</button></th>
                    <th scope="col" className="px-4 py-3 font-semibold">Namespace</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Endpoint</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Exposure</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Readiness</th>
                    <th scope="col" className="px-4 py-3 font-semibold">TLS</th>
                    <th scope="col" className="px-4 py-3 font-semibold"><button type="button" onClick={() => toggleSort('replicas')} className="hover:text-white">Replicas</button></th>
                    <th scope="col" className="px-4 py-3 font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--tp-border)' }}>
                  {visible.map((site) => {
                    const [status] = health(site);
                    return (
                      <tr key={site.workload.id} className="cursor-pointer" onClick={() => setInspected({ site, tab: 'overview' })}>
                        <th scope="row" className="px-4 py-3 font-medium text-white">{site.workload.name}</th>
                        <td data-label="Namespace" className="px-4 py-3 text-xs text-slate-400">{site.workload.namespace}</td>
                        <td data-label="Endpoint" className="px-4 py-3 font-mono text-xs text-sky-200">{primaryAddress(site.routes)}</td>
                        <td data-label="Exposure" className="px-4 py-3"><StatusBadge tone={site.isExternal ? 'primary' : 'neutral'}>{site.isExternal ? 'External' : 'Internal'}</StatusBadge></td>
                        <td data-label="Readiness" className="px-4 py-3 text-xs tabular-nums">{status}</td>
                        <td data-label="TLS" className="px-4 py-3 text-xs">{site.hasTls ? 'TLS' : '—'}</td>
                        <td data-label="Replicas" className="px-4 py-3 text-xs tabular-nums">{site.workload.readyReplicas}/{site.workload.desiredReplicas}</td>
                        <td data-label="Actions" className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center gap-1.5 whitespace-nowrap">
                            {admin && site.discovery?.direct && !site.stale ? <button type="button" className="tp-button min-h-8 px-2 text-xs" onClick={() => setInspected({ site, tab: 'logs' })}>Logs</button> : <button type="button" className="tp-button" onClick={() => setInspected({ site, tab: 'overview' })}>Inspect</button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {!busy && !error && !visible.length && (
            <EmptyState
              icon={<Globe2 size={20} />}
              title={search ? 'No matching websites' : 'No web routes discovered'}
              description={search ? 'Try clearing or broadening your search term.' : 'Check that a Service selects your deployment and exposes an HTTP port.'}
              action={search ? <button type="button" className="tp-button" onClick={() => filter('')}>Clear search</button> : undefined}
            />
          )}
        </>
      )}

      {inspected && (
        <EndpointInspectorDrawer
          site={inspected.site}
          canReadLogs={Boolean(admin && inspected.site.discovery?.direct && !inspected.site.stale)}
          initialTab={inspected.tab}
          onClose={() => setInspected(null)}
          onMetrics={() => metrics(inspected.site.workload)}
          onTopology={openTopology}
          onAlerts={admin ? alerts : undefined}
        />
      )}

    </div>
  );
}
