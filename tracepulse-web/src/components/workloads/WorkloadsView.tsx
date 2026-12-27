import { usePagination } from '../Pagination';
import { useAuthStore } from '../../stores/authStore';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Boxes,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  History,
  MoreHorizontal,
  Network,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { requestDeploymentAction } from '../../services/intelligence';
import { resourceDisplay } from '../../services/resourceDisplay';
import { readMetricsStream } from '../../services/metricsStream';
import type { Cluster, Workload, WorkloadMetrics } from '../../types/api';
import { EmptyState, PanelSkeleton, StatusBadge } from '../ui';
import { InlineScalePopover } from './InlineScalePopover';
import { WorkloadInspectorDrawer, type InspectorTab } from './WorkloadInspectorDrawer';
import {
  formatCpuCompact,
  formatMemoryCompact,
  formatRelativeAge,
  isHealthy,
  normalizeKind,
  shortKindLabel,
  shortenImage,
  type WorkloadKindTab,
  type WorkloadSortField,
  type WorkloadStatusFilter,
} from './workloadUtils';

interface WorkloadsViewProps {
  cluster: Cluster | null;
  clustersLoading: boolean;
  workloads: Workload[];
  workloadsLoading: boolean;
  workloadsFetching: boolean;
  workloadsError: Error | null;
  workloadsSuccess: boolean;
  namespaces: string[];
  namespacesError: boolean;
  selectedNamespace: string;
  onSelectNamespace: (ns: string) => void;
  search: string;
  onSearchChange: (q: string) => void;
  onRefresh: () => void;
  onRetryNamespaces: () => void;
  onScaleConfirm: (workloadId: string, desiredReplicas: number, reason: string, bulk?: boolean) => Promise<void>;
  onOpenMetrics: (w: Workload) => void;
  onOpenTopology: () => void;
  onConnectCluster: () => void;
  onStatus: (message: string) => void;
}

export function WorkloadsView({
  cluster,
  clustersLoading,
  workloads,
  workloadsLoading,
  workloadsFetching,
  workloadsError,
  workloadsSuccess,
  namespaces,
  namespacesError,
  selectedNamespace,
  onSelectNamespace,
  search,
  onSearchChange,
  onRefresh,
  onRetryNamespaces,
  onScaleConfirm,
  onOpenMetrics,
  onOpenTopology,
  onConnectCluster,
  onStatus,
}: WorkloadsViewProps) {
  const queryClient = useQueryClient();
  const admin = useAuthStore(s => s.user?.role === 'ADMIN');
  const canScale = useAuthStore(s => s.user?.role === 'ADMIN' || s.user?.role === 'OPERATOR');
  const isAgent = cluster?.mode === 'AGENT';

  const [kindTab, setKindTab] = useState<WorkloadKindTab>('ALL');
  const [statusFilter, setStatusFilter] = useState<WorkloadStatusFilter>('ALL');
  const [sortField, setSortField] = useState<WorkloadSortField>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [inspectorTarget, setInspectorTarget] = useState<Workload | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('pods');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [copiedImageId, setCopiedImageId] = useState<string | null>(null);
  const [rankMetrics, setRankMetrics] = useState<Record<string, WorkloadMetrics>>({});
  const [liveMetrics, setLiveMetrics] = useState<Record<string, WorkloadMetrics>>({});
  const [bulkBusy, setBulkBusy] = useState(false);

  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Close overflow menu on outside click
  useEffect(() => {
    if (!openMenuId) return;
    function onPointerDown(e: MouseEvent) {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [openMenuId]);

  // Clear selection when switching cluster or namespace
  useEffect(() => {
    setSelectedIds(new Set());
  }, [cluster?.id, selectedNamespace]);

  const [disconnected, setDisconnected] = useState(false);
  useEffect(() => {
    setRankMetrics({});
    setLiveMetrics({});
    setDisconnected(false);
    if (!cluster?.id) return;
    const id = cluster.id;
    let stopped = false;
    let delay = 1000;
    let retry: number;
    let watchdog: number;
    let controller: AbortController;
    async function connect() {
      const display = resourceDisplay(({ current, ranked }) => {
        if (stopped) return;
        setLiveMetrics(Object.fromEntries(current.map(row => [row.workloadId, row.sample])));
        if (current === ranked) setRankMetrics(Object.fromEntries(ranked.map(row => [row.workloadId, row.sample])));
      });
      controller = new AbortController();
      const resetTimeout = () => {
        clearTimeout(watchdog);
        watchdog = window.setTimeout(() => controller.abort(), 45000);
      };
      resetTimeout();
      try {
        await readMetricsStream(id, controller.signal, snapshot => {
          if (stopped) return;
          resetTimeout();
          delay = 1000;
          setDisconnected(false);
          display.push(snapshot.workloads);
        });
      } catch {
        // An interrupted response and a clean EOF both require a fresh stream.
      } finally {
        display.dispose();
        clearTimeout(watchdog);
        if (!stopped) {
          setLiveMetrics({});
          setDisconnected(true);
          retry = window.setTimeout(connect, delay);
          delay = Math.min(30000, delay * 2);
        }
      }
    }
    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(watchdog);
      controller.abort();
    };
  }, [cluster?.id]);

  // Load scaling policies to identify Autoscaled workloads
  const policiesQuery = useQuery({
    queryKey: ['scaling-policies'],
    queryFn: api.listPolicies,
    enabled: Boolean(cluster?.id),
    staleTime: 30000,
  });

  const autoscaledIds = useMemo(() => {
    const set = new Set<string>();
    for (const p of policiesQuery.data ?? []) {
      if (p.policy.mode === 'AUTOMATIC' || p.policy.mode === 'RECOMMEND') {
        set.add(p.workloadId);
      }
    }
    return set;
  }, [policiesQuery.data]);

  // Kind counts for segmented tab bar
  const kindCounts = useMemo(() => {
    const counts = { ALL: workloads.length, Deployment: 0, StatefulSet: 0, DaemonSet: 0, CronJob: 0 };
    for (const w of workloads) {
      const k = normalizeKind(w.kind) as keyof typeof counts;
      if (k in counts) counts[k]++;
    }
    return counts;
  }, [workloads]);

  // Filter & sort visible workloads
  const candidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = workloads.filter((w) => {
      if (kindTab !== 'ALL' && normalizeKind(w.kind) !== kindTab) return false;
      if (q && ![w.name, w.namespace, w.image, w.kind].some((v) => v?.toLowerCase().includes(q))) return false;
      if (statusFilter === 'HEALTHY' && !isHealthy(w)) return false;
      if (statusFilter === 'DEGRADED' && isHealthy(w)) return false;
      if (statusFilter === 'AUTOSCALED' && !autoscaledIds.has(w.id)) return false;
      return true;
    });

    const mult = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      switch (sortField) {
        case 'namespace':
          return a.namespace.localeCompare(b.namespace) * mult;
        case 'replicas': {
          const ra = a.desiredReplicas ? a.readyReplicas / a.desiredReplicas : 1;
          const rb = b.desiredReplicas ? b.readyReplicas / b.desiredReplicas : 1;
          return (ra - rb || a.desiredReplicas - b.desiredReplicas) * mult;
        }
        case 'cpu': {
          const ca = rankMetrics[a.id]?.cpuPercent ?? -1;
          const cb = rankMetrics[b.id]?.cpuPercent ?? -1;
          return (ca - cb) * mult;
        }
        case 'restarts': return 0;
        case 'image':
          return (a.image ?? '').localeCompare(b.image ?? '') * mult;
        case 'age':
          return (new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()) * mult;
        default:
          return a.name.localeCompare(b.name) * mult;
      }
    });
  }, [workloads, kindTab, search, statusFilter, sortField, sortDir, autoscaledIds, rankMetrics]);

  const paginate = usePagination(JSON.stringify([cluster?.id, selectedNamespace, search, kindTab, statusFilter, sortField, sortDir]));
  const globalRestarts = statusFilter === 'RESTARTS' || sortField === 'restarts';
  const podTargets = globalRestarts ? candidates : paginate(candidates, 'Workload pages').rows;
  // Fetch pod restart counts per workload (only when not in agent mode)
  const podQueries = useQueries({
    queries: podTargets.map((w) => ({
      queryKey: ['workload-pods', w.id],
      queryFn: () => api.listPods(w.id),
      enabled: Boolean(cluster?.id) && !isAgent,
      staleTime: 30000,
      refetchInterval: 60000,
    })),
  });

  const restartsByWorkload = useMemo(() => {
    const map: Record<string, number> = {};
    podTargets.forEach((w, idx) => {
      const pods = podQueries[idx]?.data;
      if (pods) {
        map[w.id] = pods.reduce((sum, p) => sum + (p.restarts || 0), 0);
      }
    });
    return map;
  }, [podTargets, podQueries]);

  const matches = statusFilter === 'RESTARTS'
    ? candidates.filter(w => restartsByWorkload[w.id] > 0) : candidates;
  const sorted = sortField === 'restarts' ? [...matches].sort((a, b) =>
    ((restartsByWorkload[a.id] ?? -1) - (restartsByWorkload[b.id] ?? -1)) * (sortDir === 'asc' ? 1 : -1)
  ) : matches;
  const { rows: visibleWorkloads, controls } = paginate(sorted, 'Workload pages');
  const [rowOffset, setRowOffset] = useState(0);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const windowed = visibleWorkloads.length > 14 && !keyboardFocus && !openMenuId;
  const firstRow = windowed ? Math.max(0, Math.min(rowOffset - 3, visibleWorkloads.length - 14)) : 0;
  const lastRow = windowed ? firstRow + 14 : visibleWorkloads.length;
  const incomplete = podQueries.some(query => !query.data || query.isError);

  // High-signal KPI aggregates
  const totalDesiredPods = workloads.reduce((acc, w) => acc + w.desiredReplicas, 0);
  const totalReadyPods = workloads.reduce((acc, w) => acc + w.readyReplicas, 0);
  const healthPct = totalDesiredPods > 0 ? Math.round((totalReadyPods / totalDesiredPods) * 100) : 100;
  const totalRestarts = Object.values(restartsByWorkload).reduce((acc, n) => acc + n, 0);

  const kindBreakdown = [
    kindCounts.Deployment > 0 ? `${kindCounts.Deployment} Deployments` : null,
    kindCounts.StatefulSet > 0 ? `${kindCounts.StatefulSet} StatefulSets` : null,
    kindCounts.DaemonSet > 0 ? `${kindCounts.DaemonSet} DaemonSets` : null,
    kindCounts.CronJob > 0 ? `${kindCounts.CronJob} CronJobs` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const cpuSamples = visibleWorkloads
    .map((w) => liveMetrics[w.id]?.cpuPercent)
    .filter((v): v is number => v != null && Number.isFinite(v));
  const avgCpu = cpuSamples.length > 0 ? cpuSamples.reduce((a, b) => a + b, 0) / cpuSamples.length : null;
  const totalMemBytes = visibleWorkloads.reduce((sum, w) => sum + (liveMetrics[w.id]?.memoryBytes ?? 0), 0);
  const hasMemData = visibleWorkloads.some((w) => liveMetrics[w.id]?.memoryBytes != null);

  function toggleSort(field: WorkloadSortField) {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'cpu' || field === 'restarts' || field === 'age' ? 'desc' : 'asc');
    }
  }

  function SortIcon({ field }: { field: WorkloadSortField }) {
    if (sortField !== field) return <ArrowUpDown className="h-3 w-3 opacity-45" aria-hidden="true" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3 w-3" style={{ color: 'var(--tp-accent-text)' }} aria-hidden="true" />
    ) : (
      <ArrowDown className="h-3 w-3" style={{ color: 'var(--tp-accent-text)' }} aria-hidden="true" />
    );
  }

  const allVisibleSelected =
    visibleWorkloads.length > 0 && visibleWorkloads.every((w) => selectedIds.has(w.id));

  function toggleAllVisible() {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleWorkloads.map((w) => w.id)));
    }
  }

  function toggleRow(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function openInspector(w: Workload, tab: InspectorTab = 'pods') {
    setInspectorTab(tab);
    setInspectorTarget(w);
  }

  async function handleRestartWorkload(w: Workload) {
    try {
      await requestDeploymentAction(w.id, `Rollout restart triggered from Workloads table`);
      onStatus(`Rollout restart requested for ${w.name}.`);
    } catch (err) {
      onStatus(err instanceof Error ? `Restart failed: ${err.message}` : 'Restart failed.');
    }
  }

  async function handleBulkRestart() {
    const targets = workloads.filter((w) => selectedIds.has(w.id));
    if (!targets.length) return;
    if (!window.confirm(`Request a rollout restart for ${targets.length} selected workloads across all pages?`)) return;
    setBulkBusy(true);
    let ok = 0;
    for (const w of targets) {
      try {
        await requestDeploymentAction(w.id, `Bulk rollout restart (${targets.length} workloads)`);
        ok++;
      } catch {
        // continue remaining workloads
      }
    }
    setBulkBusy(false);
    setSelectedIds(new Set());
    onStatus(`Requested rollout restart for ${ok} of ${targets.length} selected workloads.`);
  }

  async function handleBulkScaleZero() {
    const targets = workloads.filter((w) => selectedIds.has(w.id));
    if (!targets.length) return;
    if (!window.confirm(`Scale ${targets.length} selected workloads across all pages to zero? This stops all their pods.`)) return;
    setBulkBusy(true);
    let ok = 0;
    for (const w of targets) {
      try {
        await onScaleConfirm(w.id, 0, `Bulk scale to 0 (${targets.length} workloads)`, true);
        ok++;
      } catch {
        // continue remaining workloads
      }
    }
    await queryClient.invalidateQueries({ queryKey: ['workloads', cluster?.id] });
    setBulkBusy(false);
    setSelectedIds(new Set());
    onStatus(`Scaled ${ok} of ${targets.length} workloads to 0 replicas.`);
  }

  function openSelectedMetrics() {
    const first = workloads.find((w) => selectedIds.has(w.id));
    if (first) {
      onOpenMetrics(first);
    }
  }

  const kindTabs: { id: WorkloadKindTab; label: string; count: number }[] = [
    { id: 'ALL', label: 'All', count: kindCounts.ALL },
    { id: 'Deployment', label: 'Deployments', count: kindCounts.Deployment },
    { id: 'StatefulSet', label: 'StatefulSets', count: kindCounts.StatefulSet },
    { id: 'DaemonSet', label: 'DaemonSets', count: kindCounts.DaemonSet },
    { id: 'CronJob', label: 'CronJobs', count: kindCounts.CronJob },
  ];

  const statusChips: { id: WorkloadStatusFilter; label: string }[] = [
    { id: 'ALL', label: 'All' },
    { id: 'HEALTHY', label: 'Healthy' },
    { id: 'DEGRADED', label: 'Degraded' },
    { id: 'RESTARTS', label: 'Has Restarts' },
    { id: 'AUTOSCALED', label: 'Autoscaled' },
  ];

  return (
    <>
      <div className="tp-page-heading">
        <h1>Kubernetes workloads</h1>
        <p>Inspect deployments, monitor live pod health, and scale or restart workloads without leaving the table.</p>
      </div>

      {/* 4 High-Signal KPI Cards */}
      <section aria-label="Workload summary" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="tp-panel tp-workload-stat">
          <span className="tp-stat-icon text-violet-300">
            <Boxes size={18} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-medium" style={{ color: 'var(--tp-muted)' }}>Total Workloads</p>
            <p className="text-xl font-semibold tabular-nums" style={{ color: 'var(--tp-text)' }}>
              {workloads.length > 0 || workloadsSuccess ? workloads.length : '—'}
            </p>
            <p className="truncate text-xs" style={{ color: 'var(--tp-muted)' }}>
              {kindBreakdown || (selectedNamespace || 'All namespaces')}
            </p>
          </div>
        </div>

        <div className="tp-panel tp-workload-stat">
          <span className="tp-stat-icon text-emerald-300">
            <CheckCircle2 size={18} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-medium" style={{ color: 'var(--tp-muted)' }}>Ready Replicas</p>
            <div className="flex items-center gap-2">
              <p className="text-xl font-semibold tabular-nums" style={{ color: 'var(--tp-text)' }}>
                {workloadsSuccess ? `${totalReadyPods} / ${totalDesiredPods}` : '—'}
              </p>
              {workloadsSuccess && (
                <StatusBadge tone={healthPct === 100 ? 'success' : 'warning'}>
                  {healthPct}% healthy
                </StatusBadge>
              )}
            </div>
            <p className="text-xs" style={{ color: 'var(--tp-muted)' }}>
              {selectedNamespace ? `Namespace: ${selectedNamespace}` : 'Across all namespaces'}
            </p>
          </div>
        </div>

        <div
          className="tp-panel tp-workload-stat"
          style={
            totalRestarts > 0
              ? { borderColor: totalRestarts >= 5 ? 'var(--tp-danger-border)' : 'var(--tp-warning-border)' }
              : undefined
          }
        >
          <span
            className="tp-stat-icon"
            style={{
              color: totalRestarts >= 5 ? 'var(--tp-danger)' : totalRestarts > 0 ? 'var(--tp-warning)' : 'var(--tp-muted)',
            }}
          >
            <AlertTriangle size={18} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-medium" style={{ color: 'var(--tp-muted)' }}>Pod Restarts</p>
            <p
              className="text-xl font-semibold tabular-nums"
              style={{
                color:
                  totalRestarts >= 5
                    ? 'var(--tp-danger-text)'
                    : totalRestarts > 0
                      ? 'var(--tp-warning-text)'
                      : 'var(--tp-text)',
              }}
            >
              {isAgent || incomplete ? '—' : totalRestarts}
            </p>
            <p className="text-xs" style={{ color: 'var(--tp-muted)' }}>
              {isAgent ? 'Agent mode' : incomplete ? 'Incomplete pod data' : globalRestarts ? 'Matching workloads' : 'Current page'}
            </p>
          </div>
        </div>

        <div className="tp-panel tp-workload-stat">
          <span className="tp-stat-icon text-sky-300">
            <Cpu size={18} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-medium" style={{ color: 'var(--tp-muted)' }}>Workload CPU (5s) / Mem</p>
            <p className="text-xl font-semibold tabular-nums" style={{ color: 'var(--tp-text)' }}>
              {avgCpu != null || hasMemData
                ? `${avgCpu != null ? formatCpuCompact(avgCpu) : '—'} · ${hasMemData ? formatMemoryCompact(totalMemBytes) : '—'}`
                : '—'}
            </p>
            <p className="text-xs" style={{ color: 'var(--tp-muted)' }}>
              {cpuSamples.length > 0 ? `Live across ${cpuSamples.length} active` : 'Awaiting live telemetry'}
            </p>
          </div>
        </div>
      </section>

      {/* Main Workloads Table Card — NO nested inner scrollbar */}
      <section className="tp-panel space-y-4 p-4 sm:p-5">
        {/* Segmented Workload Kind Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--tp-border)' }}>
          <div
            role="tablist"
            aria-label="Workload kinds"
            className="inline-flex flex-wrap items-center gap-1 rounded-xl border p-1"
            style={{ background: 'var(--tp-field)', borderColor: 'var(--tp-border)' }}
          >
            {kindTabs.map((t) => {
              const active = kindTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setKindTab(t.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors"
                  style={{
                    background: active ? 'var(--tp-surface-elevated)' : 'transparent',
                    color: active ? 'var(--tp-text)' : 'var(--tp-muted)',
                    boxShadow: active ? 'var(--tp-shadow-sm)' : 'none',
                  }}
                >
                  {t.label}
                  <span
                    className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                    style={{
                      background: active ? 'var(--tp-accent-soft)' : 'var(--tp-surface)',
                      color: active ? 'var(--tp-accent-text)' : 'var(--tp-muted)',
                    }}
                  >
                    {t.count}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={!cluster?.id || workloadsFetching}
            className="tp-button min-h-9 h-9 px-3 text-xs"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${workloadsFetching ? 'animate-spin' : ''}`}
              style={{ color: 'var(--tp-accent-text)' }}
              aria-hidden="true"
            />
            {workloadsFetching ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {/* Search + Quick Filter Chips + Namespace Select */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2.5">
            <label className="min-w-[220px] flex-1 max-w-sm">
              <span className="visually-hidden">Search workloads</span>
              <span className="tp-search h-9">
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder="Filter by name, namespace, or image…"
                  className="text-xs"
                />
              </span>
            </label>

            {/* Quick-Filter Status Chips */}
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Status filters">
              {statusChips.map((chip) => {
                const active = statusFilter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStatusFilter(chip.id)}
                    className="rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors"
                    style={{
                      borderColor: active ? 'var(--tp-accent-border)' : 'var(--tp-border)',
                      background: active ? 'var(--tp-accent-soft)' : 'var(--tp-field)',
                      color: active ? 'var(--tp-accent-text)' : 'var(--tp-text-secondary)',
                    }}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="shrink-0">
            <label htmlFor="namespace-select" className="visually-hidden">
              Namespace filter
            </label>
            <select
              id="namespace-select"
              value={selectedNamespace}
              disabled={!cluster?.id}
              onChange={(e) => onSelectNamespace(e.target.value)}
              className="tp-input h-9 min-w-[160px] rounded-lg border px-2.5 text-xs"
            >
              <option value="">All namespaces</option>
              {namespaces.map((ns) => (
                <option key={ns} value={ns}>
                  {ns}
                </option>
              ))}
            </select>
          </div>
        </div>

        {workloadsError && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-950/50 px-4 py-3 text-sm text-red-200">
            {workloadsError.message}
          </div>
        )}

        {namespacesError && (
          <p role="alert" className="text-sm text-rose-300">
            Couldn’t load namespaces.{' '}
            <button type="button" onClick={onRetryNamespaces} className="underline">
              Retry
            </button>
          </p>
        )}

        {workloadsLoading && <PanelSkeleton rows={6} label="Discovering workloads…" />}

        {!cluster?.id && !clustersLoading && (
          <EmptyState
            icon={<Server size={20} />}
            title="No cluster selected"
            description="Connect or select a cluster above to discover Kubernetes workloads."
            action={admin && (
              <button type="button" className="tp-button tp-button-primary" onClick={onConnectCluster}>
                <Plus size={16} aria-hidden="true" />
                Connect cluster
              </button>
            )}
          />
        )}

        {workloadsSuccess && visibleWorkloads.length === 0 && (
          <EmptyState
            icon={<Boxes size={20} />}
            title={workloads.length ? 'No matching workloads' : 'No workloads found'}
            description={
              workloads.length
                ? 'Try clearing or broadening your search, kind tab, or status filter.'
                : 'Deploy workloads in this namespace or choose another scope.'
            }
            action={
              search || kindTab !== 'ALL' || statusFilter !== 'ALL' ? (
                <button
                  type="button"
                  className="tp-button"
                  onClick={() => {
                    onSearchChange('');
                    setKindTab('ALL');
                    setStatusFilter('ALL');
                  }}
                >
                  Clear filters
                </button>
              ) : undefined
            }
          />
        )}

        {disconnected && <p role="status">Live metrics disconnected. Reconnecting…</p>}
        {controls}
        {globalRestarts && !isAgent && incomplete && <p role="status">Restart data is incomplete. Results may change.</p>}
        {visibleWorkloads.length > 0 && (
          <div
            role="region"
            aria-labelledby="workloads-caption"
            onScroll={event => setRowOffset(Math.floor(event.currentTarget.scrollTop / 52))}
            onFocusCapture={() => setKeyboardFocus(true)}
            onBlurCapture={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false);
            }}
            className="rounded-xl border overflow-auto max-h-[520px]"
            style={{ borderColor: 'var(--tp-border)' }}
          >
            <table aria-rowcount={visibleWorkloads.length + 1} className="w-full min-w-[980px] border-collapse text-left text-xs">
              <caption id="workloads-caption" className="visually-hidden">
                Discovered Kubernetes workloads, health, usage, and actions
              </caption>
              <thead className="sticky top-0 z-10" style={{ background: 'var(--tp-surface-elevated)' }}>
                <tr
                  className="border-b text-[11px] font-semibold uppercase tracking-wider"
                  style={{ borderColor: 'var(--tp-border)', color: 'var(--tp-muted)' }}
                >
                  <th scope="col" className="w-10 px-3 py-2.5 text-center">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      aria-label="Select all visible workloads"
                      className="h-3.5 w-3.5 cursor-pointer rounded accent-indigo-500"
                    />
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    <button type="button" onClick={() => toggleSort('name')} className="inline-flex items-center gap-1 uppercase hover:text-white">
                      Workload <SortIcon field="name" />
                    </button>
                  </th>
                  <th scope="col" className="px-3 py-2.5 whitespace-nowrap">
                    <button type="button" onClick={() => toggleSort('namespace')} className="inline-flex items-center gap-1 uppercase hover:text-white">
                      Namespace <SortIcon field="namespace" />
                    </button>
                  </th>
                  <th scope="col" className="px-3 py-2.5 whitespace-nowrap">
                    <button type="button" onClick={() => toggleSort('replicas')} className="inline-flex items-center gap-1 uppercase hover:text-white">
                      Replicas <SortIcon field="replicas" />
                    </button>
                  </th>
                  <th scope="col" className="px-3 py-2.5 whitespace-nowrap">
                    <button type="button" onClick={() => toggleSort('cpu')} className="inline-flex items-center gap-1 uppercase hover:text-white">
                      CPU (5s) / Mem <SortIcon field="cpu" />
                    </button>
                  </th>
                  <th scope="col" className="px-3 py-2.5 whitespace-nowrap text-right">
                    <button type="button" onClick={() => toggleSort('restarts')} className="inline-flex items-center gap-1 uppercase hover:text-white">
                      Restarts <SortIcon field="restarts" />
                    </button>
                  </th>
                  <th scope="col" className="px-3 py-2.5 whitespace-nowrap">
                    <button type="button" onClick={() => toggleSort('image')} className="inline-flex items-center gap-1 uppercase hover:text-white">
                      Image <SortIcon field="image" />
                    </button>
                  </th>
                  <th scope="col" className="px-3 py-2.5 whitespace-nowrap text-right">
                    <button type="button" onClick={() => toggleSort('age')} className="inline-flex items-center gap-1 uppercase hover:text-white">
                      Age <SortIcon field="age" />
                    </button>
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--tp-border)' }}>
                {firstRow > 0 && <tr aria-hidden="true"><td colSpan={9} style={{ height: firstRow * 52 }} /></tr>}
                {visibleWorkloads.slice(firstRow, lastRow).map((w, index) => {
                  const healthy = isHealthy(w);
                  const selected = selectedIds.has(w.id);
                  const metrics = liveMetrics[w.id];
                  const cpuPct = metrics?.cpuPercent ?? null;
                  const memBytes = metrics?.memoryBytes ?? null;
                  const restarts = restartsByWorkload[w.id] ?? 0;
                  const dotTotal = Math.min(w.desiredReplicas, 6);
                  const dotReady = Math.min(w.readyReplicas, dotTotal);
                  const isAutoscaled = autoscaledIds.has(w.id);

                  return (
                    <tr
                      key={w.id}
                      aria-rowindex={firstRow + index + 2}
                      onClick={() => openInspector(w, 'pods')}
                      className="h-[52px] cursor-pointer transition-colors"
                      style={{
                        background: selected ? 'var(--tp-accent-soft)' : undefined,
                        borderColor: 'var(--tp-border)',
                      }}
                      onMouseEnter={(e) => {
                        if (!selected) e.currentTarget.style.background = 'var(--tp-table-hover)';
                      }}
                      onMouseLeave={(e) => {
                        if (!selected) e.currentTarget.style.background = '';
                      }}
                    >
                      <td
                        className="px-3 py-2 text-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleRow(w.id)}
                          aria-label={`Select ${w.name}`}
                          className="h-3.5 w-3.5 cursor-pointer rounded accent-indigo-500"
                        />
                      </td>

                      {/* WORKLOAD */}
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold" style={{ color: 'var(--tp-text)' }}>
                            {w.name}
                          </span>
                          <span
                            className="rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide"
                            style={{
                              background: 'var(--tp-surface-elevated)',
                              color: 'var(--tp-muted)',
                              border: '1px solid var(--tp-border)',
                            }}
                            title={normalizeKind(w.kind)}
                          >
                            {shortKindLabel(w.kind)}
                          </span>
                          {isAutoscaled && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                background: 'var(--tp-accent-soft)',
                                color: 'var(--tp-accent-text)',
                                border: '1px solid var(--tp-accent-border)',
                              }}
                              title="Managed by a Scaling Policy"
                            >
                              AUTO
                            </span>
                          )}
                        </div>
                      </td>

                      {/* NAMESPACE */}
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span
                          className="inline-block whitespace-nowrap rounded px-2 py-0.5 font-mono text-[11px]"
                          style={{
                            background: 'var(--tp-surface-elevated)',
                            color: 'var(--tp-text-secondary)',
                          }}
                        >
                          {w.namespace}
                        </span>
                      </td>

                      {/* REPLICAS + pod dots */}
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <StatusBadge dot tone={healthy ? 'success' : 'warning'}>
                            <span className="tabular-nums">
                              {w.readyReplicas} / {w.desiredReplicas} ready
                            </span>
                          </StatusBadge>
                          {dotTotal > 0 && (
                            <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                              {Array.from({ length: dotTotal }).map((_, i) => (
                                <span
                                  key={i}
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{
                                    background: i < dotReady ? 'var(--tp-signal)' : 'var(--tp-warning)',
                                  }}
                                />
                              ))}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* CPU / MEM */}
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="w-28 space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                            <span style={{ color: 'var(--tp-text-secondary)' }}>
                              {formatCpuCompact(cpuPct)}
                            </span>
                            <span style={{ color: 'var(--tp-muted)' }}>
                              {formatMemoryCompact(memBytes)}
                            </span>
                          </div>
                          <div
                            className="h-1 w-full overflow-hidden rounded-full"
                            style={{ background: 'var(--tp-surface-elevated)' }}
                          >
                            <div
                              className="h-full rounded-full motion-safe:transition-[width] duration-300"
                              style={{
                                width: `${Math.min(100, Math.max(cpuPct != null ? 4 : 0, cpuPct ?? 0))}%`,
                                background:
                                  (cpuPct ?? 0) >= 85
                                    ? 'var(--tp-danger)'
                                    : (cpuPct ?? 0) >= 65
                                      ? 'var(--tp-warning)'
                                      : 'var(--tp-accent)',
                              }}
                            />
                          </div>
                        </div>
                      </td>

                      {/* RESTARTS */}
                      <td className="px-3 py-2 whitespace-nowrap text-right">
                        <span
                          className="tabular-nums font-semibold"
                          style={{
                            color: isAgent
                              ? 'var(--tp-muted)'
                              : restarts >= 5
                                ? 'var(--tp-danger-text)'
                                : restarts > 0
                                  ? 'var(--tp-warning-text)'
                                  : 'var(--tp-muted)',
                          }}
                        >
                          {isAgent || restartsByWorkload[w.id] == null ? '—' : restarts}
                        </span>
                      </td>

                      {/* IMAGE */}
                      <td className="px-3 py-2 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-1.5">
                          <span
                            className="max-w-[160px] truncate font-mono text-[11px]"
                            style={{ color: 'var(--tp-text-secondary)' }}
                            title={w.image ?? undefined}
                          >
                            {shortenImage(w.image)}
                          </span>
                          {w.image && (
                            <button
                              type="button"
                              aria-label={`Copy image for ${w.name}`}
                              title="Copy full image tag"
                              onClick={() => {
                                void navigator.clipboard?.writeText(w.image!);
                                setCopiedImageId(w.id);
                                onStatus('Container image tag copied.');
                                window.setTimeout(() => setCopiedImageId((id) => (id === w.id ? null : id)), 1500);
                              }}
                              className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-slate-800/70"
                              style={{ color: 'var(--tp-muted)' }}
                            >
                              {copiedImageId === w.id ? (
                                <Check className="h-3 w-3" style={{ color: 'var(--tp-signal)' }} aria-hidden="true" />
                              ) : (
                                <Copy className="h-3 w-3" aria-hidden="true" />
                              )}
                            </button>
                          )}
                        </div>
                      </td>

                      {/* AGE */}
                      <td className="px-3 py-2 whitespace-nowrap text-right">
                        <span
                          className="tabular-nums text-[11px]"
                          style={{ color: 'var(--tp-muted)' }}
                          title={new Date(w.updatedAt).toLocaleString()}
                        >
                          {formatRelativeAge(w.updatedAt)}
                        </span>
                      </td>

                      {/* ACTIONS — strictly single-line */}
                      <td className="px-3 py-2 whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex flex-nowrap items-center justify-end gap-1">
                          {canScale && !isAgent && (
                            <InlineScalePopover workload={w} onApply={onScaleConfirm} />
                          )}

                          <button
                            type="button"
                            onClick={() => onOpenMetrics(w)}
                            title="Metrics"
                            aria-label={`Metrics for ${w.name}`}
                            className="tp-icon-button h-8 w-8"
                          >
                            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            onClick={() => openInspector(w, 'pods')}
                            title={isAgent ? 'Scaling History' : 'Pods & History'}
                            aria-label={`Inspect pods and history for ${w.name}`}
                            className="tp-icon-button h-8 w-8"
                          >
                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>

                          {/* Overflow Menu */}
                          <div className="relative inline-flex" ref={openMenuId === w.id ? menuContainerRef : undefined}>
                            <button
                              type="button"
                              aria-label={`More actions for ${w.name}`}
                              aria-expanded={openMenuId === w.id}
                              onClick={() => setOpenMenuId((curr) => (curr === w.id ? null : w.id))}
                              className="tp-icon-button h-8 w-8"
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>

                            {openMenuId === w.id && (
                              <div
                                role="menu"
                                className="absolute right-0 top-[calc(100%+4px)] z-40 w-44 rounded-xl border p-1 shadow-xl"
                                style={{
                                  background: 'var(--tp-surface)',
                                  borderColor: 'var(--tp-border-strong)',
                                  boxShadow: 'var(--tp-shadow-dialog)',
                                }}
                              >
                                {admin && <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void handleRestartWorkload(w);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-800/60"
                                  style={{ color: 'var(--tp-text)' }}
                                >
                                  <RotateCw className="h-3.5 w-3.5" style={{ color: 'var(--tp-accent-text)' }} />
                                  Restart Rollout
                                </button>}
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    openInspector(w, 'yaml');
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-800/60"
                                  style={{ color: 'var(--tp-text)' }}
                                >
                                  <Boxes className="h-3.5 w-3.5" style={{ color: 'var(--tp-muted)' }} />
                                  Inspect YAML / Spec
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    onOpenTopology();
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-800/60"
                                  style={{ color: 'var(--tp-text)' }}
                                >
                                  <Network className="h-3.5 w-3.5" style={{ color: 'var(--tp-signal)' }} />
                                  View in Topology
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {lastRow < visibleWorkloads.length && <tr aria-hidden="true"><td colSpan={9} style={{ height: (visibleWorkloads.length - lastRow) * 52 }} /></tr>}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Floating Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div
          role="region"
          aria-label="Bulk workload actions"
          className="fixed bottom-5 w-max max-w-[95vw] left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl border px-4 py-2.5 shadow-2xl"
          style={{
            background: 'var(--tp-surface)',
            borderColor: 'var(--tp-accent-border)',
            boxShadow: 'var(--tp-shadow-dialog)',
          }}
        >
          <span className="mr-1 text-xs font-semibold tabular-nums" style={{ color: 'var(--tp-accent-text)' }}>
            {selectedIds.size} selected
          </span>
          {admin && <button
            type="button"
            disabled={bulkBusy}
            onClick={handleBulkRestart}
            className="tp-button min-h-8 h-8 px-3 text-xs gap-1.5"
          >
            <RotateCw className={`h-3.5 w-3.5 ${bulkBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
            Restart Selected
          </button>}
          {canScale && !isAgent && (
            <button
              type="button"
              disabled={bulkBusy}
              onClick={handleBulkScaleZero}
              className="tp-button min-h-8 h-8 px-3 text-xs gap-1.5"
              style={{ color: 'var(--tp-warning-text)', borderColor: 'var(--tp-warning-border)' }}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Scale to 0
            </button>
          )}
          <button
            type="button"
            disabled={bulkBusy || selectedIds.size !== 1}
            title="Select one workload to view its metrics"
            onClick={openSelectedMetrics}
            className="tp-button tp-button-primary min-h-8 h-8 px-3 text-xs gap-1.5"
          >
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            View Metrics
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            aria-label="Clear selection"
            className="tp-icon-button h-8 w-8"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Slide-Over Workload Inspector Drawer */}
      <WorkloadInspectorDrawer
        workload={inspectorTarget}
        initialTab={inspectorTab}
        showPods={!isAgent}
        onClose={() => setInspectorTarget(null)}
        onOpenFullMetrics={(w) => {
          setInspectorTarget(null);
          onOpenMetrics(w);
        }}
        onStatus={onStatus}
      />
    </>
  );
}
