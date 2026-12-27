import { averageCpu } from '../../services/resourceDisplay';
import { useAuthStore } from '../../stores/authStore';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Box,
  Check,
  Copy,
  FileCode2,
  History,
  RotateCcw,
  Terminal,
  FileText,
  X,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../../services/api';
import { useLiveHistory } from '../../services/useLiveHistory';
import { releaseHealth, requestDeploymentAction } from '../../services/intelligence';
import type { PodSummary, Workload } from '../../types/api';
import { StatusBadge } from '../ui';
import { buildWorkloadYaml, formatMemoryCompact, formatRelativeAge, normalizeKind } from './workloadUtils';

export type InspectorTab = 'pods' | 'metrics' | 'rollout' | 'yaml';

interface WorkloadInspectorDrawerProps {
  workload: Workload | null;
  initialTab?: InspectorTab;
  showPods?: boolean;
  onClose: () => void;
  onOpenFullMetrics: (w: Workload) => void;
  onStatus: (message: string) => void;
}

function renderYamlLine(line: string, idx: number) {
  if (line.trim().startsWith('#')) {
    return (
      <div key={idx} style={{ color: 'var(--tp-muted)' }}>
        {line}
      </div>
    );
  }
  const match = line.match(/^(\s*)(-\s+)?([a-zA-Z0-9_./-]+)(:\s*)(.*)$/);
  if (!match) {
    return <div key={idx}>{line || ' '}</div>;
  }
  const [, indent, dash, key, colon, value] = match;
  const isNumber = /^-?\d+(\.\d+)?$/.test(value.trim());
  const isBool = /^(true|false)$/.test(value.trim());
  return (
    <div key={idx}>
      {indent}
      {dash && <span style={{ color: 'var(--tp-muted)' }}>{dash}</span>}
      <span style={{ color: 'var(--tp-accent-text)' }}>{key}</span>
      <span style={{ color: 'var(--tp-muted)' }}>{colon}</span>
      <span
        style={{
          color: isNumber
            ? 'var(--tp-warning-text)'
            : isBool
              ? 'var(--tp-signal-text)'
              : 'var(--tp-text)',
        }}
      >
        {value}
      </span>
    </div>
  );
}

export function WorkloadInspectorDrawer({
  workload,
  initialTab = 'pods',
  showPods = true,
  onClose,
  onOpenFullMetrics,
  onStatus,
}: WorkloadInspectorDrawerProps) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<InspectorTab>(initialTab);
  const [selectedPodAction, setSelectedPodAction] = useState<{ pod: PodSummary; mode: 'logs' | 'exec' } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [rollingBackRev, setRollingBackRev] = useState<number | null>(null);
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    if (workload) {
      setTab(initialTab);
      setSelectedPodAction(null);
    }
  }, [workload?.id, initialTab]);

  useEffect(() => {
    if (!workload) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [workload, onClose]);

  const admin = useAuthStore(s => s.user?.role === 'ADMIN');
  const podsQuery = useQuery({
    queryKey: ['workload-pods', workload?.id],
    queryFn: () => api.listPods(workload!.id),
    enabled: Boolean(workload) && showPods,
    refetchInterval: workload && tab === 'pods' ? 10000 : false,
  });

  const metricsQuery = useLiveHistory(tab === 'metrics' ? workload : null);

  const eventsQuery = useQuery({
    queryKey: ['workload-events', workload?.id],
    queryFn: () => api.listScalingEvents(workload!.id),
    enabled: Boolean(workload) && tab === 'rollout',
  });

  const releaseQuery = useQuery({
    queryKey: ['workload-release-health', workload?.id],
    queryFn: () => releaseHealth(workload!.id, 60, 1),
    enabled: Boolean(workload) && tab === 'rollout',
    retry: false,
  });

  if (!workload) return null;

  const yamlText = buildWorkloadYaml(workload, podsQuery.data);
  const kind = normalizeKind(workload.kind);
  const healthy = workload.desiredReplicas === 0 || workload.readyReplicas >= workload.desiredReplicas;

  function copyText(text: string, key: string, label: string) {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    onStatus(`${label} copied to clipboard.`);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  }

  async function handleRollback(revision: number) {
    if (!workload) return;
    setRollingBackRev(revision);
    try {
      await requestDeploymentAction(
        workload.id,
        `Rollback to revision #${revision} requested from Workload Inspector`,
        revision,
      );
      await queryClient.invalidateQueries({ queryKey: ['workload-release-health', workload.id] });
      onStatus(`Rollback to revision #${revision} requested for ${workload.name}.`);
    } catch (err) {
      onStatus(err instanceof Error ? `Rollback failed: ${err.message}` : 'Rollback request failed.');
    } finally {
      setRollingBackRev(null);
    }
  }

  async function handleRestart() {
    if (!workload) return;
    setRestarting(true);
    try {
      await requestDeploymentAction(workload.id, `Rolling restart triggered from Workload Inspector`);
      onStatus(`Rollout restart requested for ${workload.name}.`);
    } catch (err) {
      onStatus(err instanceof Error ? `Restart failed: ${err.message}` : 'Restart request failed.');
    } finally {
      setRestarting(false);
    }
  }

  const history = metricsQuery.data ?? [];
  const first = Math.max(0, history.length - 30);
  const chartData = history.slice(first).map((sample, index) => ({
    time: new Date(sample.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    cpu: averageCpu(history, first + index),
    memMb: sample.memoryBytes != null ? Math.round((sample.memoryBytes / (1024 * 1024)) * 10) / 10 : 0,
    rps: sample.requestsPerSecond ?? 0,
  }));

  const tabs: { id: InspectorTab; label: string; icon: typeof Box }[] = [
    { id: 'pods', label: `Pods${podsQuery.data ? ` (${podsQuery.data.length})` : ''}`, icon: Box },
    { id: 'metrics', label: 'Metrics', icon: Activity },
    { id: 'rollout', label: 'Rollout History', icon: History },
    { id: 'yaml', label: 'YAML / Spec', icon: FileCode2 },
  ];

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-labelledby="inspector-title">
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close workload inspector"
        className="fixed inset-0 cursor-default border-0 p-0"
        style={{ background: 'var(--tp-backdrop)', backdropFilter: 'blur(3px)' }}
        onClick={onClose}
      />

      {/* Drawer panel */}
      <aside
        className="tp-drawer relative z-10 flex h-full w-full max-w-2xl flex-col border-l"
        style={{
          background: 'var(--tp-surface)',
          borderColor: 'var(--tp-border-strong)',
          boxShadow: 'var(--tp-shadow-dialog)',
        }}
      >
        {/* Header */}
        <header className="flex items-start justify-between gap-4 border-b px-5 py-4" style={{ borderColor: 'var(--tp-border)' }}>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="inspector-title" className="truncate text-base font-semibold" style={{ color: 'var(--tp-text)' }}>
                {workload.name}
              </h2>
              <StatusBadge tone="neutral">{kind}</StatusBadge>
              <StatusBadge dot tone={healthy ? 'success' : 'warning'}>
                <span className="tabular-nums">
                  {workload.readyReplicas}/{workload.desiredReplicas} ready
                </span>
              </StatusBadge>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: 'var(--tp-muted)' }}>
              <span
                className="rounded px-1.5 py-0.5 font-mono whitespace-nowrap"
                style={{ background: 'var(--tp-surface-elevated)', color: 'var(--tp-text-secondary)' }}
              >
                {workload.namespace}
              </span>
              <span>·</span>
              <span className="font-mono truncate max-w-[260px]" title={workload.image ?? undefined}>
                {workload.image || 'n/a'}
              </span>
              <span>·</span>
              <span title={new Date(workload.updatedAt).toLocaleString()}>
                Updated {formatRelativeAge(workload.updatedAt)} ago
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {admin && <button
              type="button"
              onClick={handleRestart}
              disabled={restarting}
              className="tp-button min-h-8 h-8 px-2.5 text-xs"
              title="Trigger rollout restart"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${restarting ? 'animate-spin' : ''}`} aria-hidden="true" />
              Restart
            </button>}
            <button
              type="button"
              onClick={() => onOpenFullMetrics(workload)}
              className="tp-icon-button h-8 w-8"
              title="Open full metrics page"
              aria-label="Open full metrics page"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inspector drawer"
              className="tp-icon-button h-8 w-8"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Tabs */}
        <nav
          aria-label="Inspector sections"
          className="flex items-center gap-1 overflow-x-auto border-b px-5 pt-2"
          style={{ borderColor: 'var(--tp-border)' }}
        >
          {tabs.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className="relative inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-2.5 text-xs font-medium transition-colors"
                style={{
                  color: active ? 'var(--tp-accent-text)' : 'var(--tp-muted)',
                  borderBottom: active ? '2px solid var(--tp-accent)' : '2px solid transparent',
                }}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </nav>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === 'pods' && (
            <div className="space-y-3">
              {!showPods && (
                <p className="text-sm" style={{ color: 'var(--tp-muted)' }}>
                  Pod inspection is unavailable in outbound agent mode.
                </p>
              )}
              {showPods && podsQuery.isLoading && (
                <p className="text-sm" style={{ color: 'var(--tp-muted)' }}>Loading live pods…</p>
              )}
              {showPods && podsQuery.error && (
                <div className="rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                  {(podsQuery.error as Error).message}
                </div>
              )}
              {showPods && podsQuery.data && podsQuery.data.length === 0 && (
                <p className="text-sm" style={{ color: 'var(--tp-muted)' }}>0 pods currently scheduled.</p>
              )}
              {showPods && podsQuery.data && podsQuery.data.length > 0 && (
                <div className="space-y-2">
                  {podsQuery.data.map((pod) => (
                    <div
                      key={pod.name}
                      className="rounded-xl border p-3 transition-colors"
                      style={{
                        background: 'var(--tp-field)',
                        borderColor:
                          selectedPodAction?.pod.name === pod.name ? 'var(--tp-accent-border)' : 'var(--tp-border)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-mono text-xs font-semibold" style={{ color: 'var(--tp-text)' }}>
                              {pod.name}
                            </span>
                            <StatusBadge dot tone={pod.ready ? 'success' : 'warning'}>
                              {pod.phase}
                            </StatusBadge>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]" style={{ color: 'var(--tp-muted)' }}>
                            <span>Node: <span className="font-mono">{pod.nodeName || 'pending'}</span></span>
                            <span>IP: <span className="font-mono">{pod.podIp || 'pending'}</span></span>
                            <span
                              className="tabular-nums font-medium"
                              style={{ color: pod.restarts > 0 ? 'var(--tp-warning-text)' : 'var(--tp-muted)' }}
                            >
                              Restarts: {pod.restarts}
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedPodAction((curr) =>
                                curr?.pod.name === pod.name && curr.mode === 'logs' ? null : { pod, mode: 'logs' },
                              )
                            }
                            className="tp-button min-h-7 h-7 px-2 text-[11px] gap-1"
                          >
                            <FileText className="h-3 w-3" aria-hidden="true" />
                            Live Logs
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedPodAction((curr) =>
                                curr?.pod.name === pod.name && curr.mode === 'exec' ? null : { pod, mode: 'exec' },
                              )
                            }
                            className="tp-button min-h-7 h-7 px-2 text-[11px] gap-1"
                          >
                            <Terminal className="h-3 w-3" aria-hidden="true" />
                            Exec
                          </button>
                        </div>
                      </div>

                      {selectedPodAction?.pod.name === pod.name && (
                        <div
                          className="mt-3 rounded-lg border p-3 font-mono text-[11px]"
                          style={{ background: 'var(--tp-chrome)', borderColor: 'var(--tp-border-strong)' }}
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <span className="font-sans font-semibold" style={{ color: 'var(--tp-accent-text)' }}>
                              {selectedPodAction.mode === 'logs' ? 'Live Log Stream Command' : 'Interactive Pod Shell'}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const cmd =
                                  selectedPodAction.mode === 'logs'
                                    ? `kubectl logs -f -n ${pod.namespace} ${pod.name} --tail=100`
                                    : `kubectl exec -it -n ${pod.namespace} ${pod.name} -- /bin/sh`;
                                copyText(cmd, `${pod.name}-${selectedPodAction.mode}`, 'kubectl command');
                              }}
                              className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-sans text-[10px]"
                              style={{ borderColor: 'var(--tp-border-strong)', color: 'var(--tp-text-secondary)' }}
                            >
                              {copiedKey === `${pod.name}-${selectedPodAction.mode}` ? (
                                <Check className="h-3 w-3" style={{ color: 'var(--tp-signal)' }} />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              Copy
                            </button>
                          </div>
                          <code className="block overflow-x-auto whitespace-pre" style={{ color: 'var(--tp-signal-text)' }}>
                            {selectedPodAction.mode === 'logs'
                              ? `$ kubectl logs -f -n ${pod.namespace} ${pod.name} --tail=100`
                              : `$ kubectl exec -it -n ${pod.namespace} ${pod.name} -- /bin/sh`}
                          </code>
                          <p className="mt-2 font-sans text-[11px]" style={{ color: 'var(--tp-muted)' }}>
                            Direct browser streaming requires an active WebSocket kube-relay. Run the command above in your terminal to attach immediately.
                          </p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'metrics' && (
            <div className="space-y-4">
              {metricsQuery.isLoading && (
                <p className="text-sm" style={{ color: 'var(--tp-muted)' }}>Loading sparklines…</p>
              )}
              {metricsQuery.data && chartData.length === 0 && (
                <p className="text-sm" style={{ color: 'var(--tp-muted)' }}>
                  No metric samples collected for this workload yet.
                </p>
              )}
              {chartData.length > 0 && (
                <>
                  {/* CPU Sparkline */}
                  <div className="rounded-xl border p-4" style={{ background: 'var(--tp-field)', borderColor: 'var(--tp-border)' }}>
                    <div className="mb-2 flex items-baseline justify-between">
                      <span className="text-xs font-semibold" style={{ color: 'var(--tp-text)' }}>CPU Utilization (5s avg)</span>
                      <span className="text-sm font-semibold tabular-nums" style={{ color: 'var(--tp-accent-text)' }}>
                        {chartData.at(-1)?.cpu?.toFixed(1)?.concat('%') ?? '—'}
                      </span>
                    </div>
                    <div className="h-28 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                          <XAxis dataKey="time" tick={{ fontSize: 10, fill: 'var(--tp-muted)' }} minTickGap={30} />
                          <YAxis tick={{ fontSize: 10, fill: 'var(--tp-muted)' }} />
                          <Tooltip contentStyle={{ background: 'var(--tp-surface)', border: '1px solid var(--tp-border-strong)', borderRadius: 8, fontSize: 11 }} />
                          <Area type="monotone" dataKey="cpu" stroke="#9b8cff" fill="rgba(155,140,255,0.2)" strokeWidth={2} isAnimationActive={false} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Memory Sparkline */}
                  <div className="rounded-xl border p-4" style={{ background: 'var(--tp-field)', borderColor: 'var(--tp-border)' }}>
                    <div className="mb-2 flex items-baseline justify-between">
                      <span className="text-xs font-semibold" style={{ color: 'var(--tp-text)' }}>Memory Usage</span>
                      <span className="text-sm font-semibold tabular-nums" style={{ color: 'var(--tp-signal-text)' }}>
                        {formatMemoryCompact(metricsQuery.data![metricsQuery.data!.length - 1].memoryBytes)}
                      </span>
                    </div>
                    <div className="h-28 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
                          <XAxis dataKey="time" tick={{ fontSize: 10, fill: 'var(--tp-muted)' }} minTickGap={30} />
                          <YAxis tick={{ fontSize: 10, fill: 'var(--tp-muted)' }} />
                          <Tooltip contentStyle={{ background: 'var(--tp-surface)', border: '1px solid var(--tp-border-strong)', borderRadius: 8, fontSize: 11 }} />
                          <Area type="monotone" dataKey="memMb" name="MiB" stroke="#34d399" fill="rgba(52,211,153,0.18)" strokeWidth={2} isAnimationActive={false} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Network / Traffic Sparkline */}
                  <div className="rounded-xl border p-4" style={{ background: 'var(--tp-field)', borderColor: 'var(--tp-border)' }}>
                    <div className="mb-2 flex items-baseline justify-between">
                      <span className="text-xs font-semibold" style={{ color: 'var(--tp-text)' }}>Network / Request Rate</span>
                      <span className="text-sm font-semibold tabular-nums" style={{ color: 'var(--tp-warning-text)' }}>
                        {chartData[chartData.length - 1].rps.toFixed(1)} req/s
                      </span>
                    </div>
                    <div className="h-28 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                          <XAxis dataKey="time" tick={{ fontSize: 10, fill: 'var(--tp-muted)' }} minTickGap={30} />
                          <YAxis tick={{ fontSize: 10, fill: 'var(--tp-muted)' }} />
                          <Tooltip contentStyle={{ background: 'var(--tp-surface)', border: '1px solid var(--tp-border-strong)', borderRadius: 8, fontSize: 11 }} />
                          <Area type="monotone" dataKey="rps" name="req/s" stroke="#fbbf24" fill="rgba(251,191,36,0.16)" strokeWidth={2} isAnimationActive={false} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'rollout' && (
            <div className="space-y-5">
              {/* Revisions */}
              <section className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--tp-muted)' }}>
                  Deployment Revisions
                </h3>
                {releaseQuery.isLoading && (
                  <p className="text-sm" style={{ color: 'var(--tp-muted)' }}>Loading revision history…</p>
                )}
                {releaseQuery.data?.release?.revisions && releaseQuery.data.release.revisions.length > 0 ? (
                  <ul className="space-y-2">
                    {releaseQuery.data.release.revisions.map((rev) => (
                      <li
                        key={rev.revision}
                        className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5"
                        style={{ background: 'var(--tp-field)', borderColor: 'var(--tp-border)' }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-semibold" style={{ color: 'var(--tp-text)' }}>
                              Rev #{rev.revision}
                            </span>
                            {rev.current && <StatusBadge tone="success">Current</StatusBadge>}
                            {rev.revision === releaseQuery.data?.lastKnownHealthyRevision && !rev.current && (
                              <StatusBadge tone="primary">Last healthy</StatusBadge>
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px]" style={{ color: 'var(--tp-muted)' }}>
                            {rev.images.join(', ') || workload.image || 'n/a'}
                          </p>
                          {rev.createdAt && (
                            <p className="text-[11px]" style={{ color: 'var(--tp-muted)' }}>
                              {new Date(rev.createdAt).toLocaleString()}
                            </p>
                          )}
                        </div>
                        {admin && !rev.current && (
                          <button
                            type="button"
                            disabled={rollingBackRev !== null}
                            onClick={() => handleRollback(rev.revision)}
                            className="tp-button min-h-8 h-8 shrink-0 px-2.5 text-xs gap-1.5"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            {rollingBackRev === rev.revision ? 'Rolling back…' : 'Rollback'}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  !releaseQuery.isLoading && (
                    <p className="text-xs" style={{ color: 'var(--tp-muted)' }}>
                      Revision metadata isn’t available from the cluster API for this workload right now.
                    </p>
                  )
                )}
              </section>

              {/* Scaling Events */}
              <section className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--tp-muted)' }}>
                  Scaling Events
                </h3>
                {eventsQuery.isLoading && (
                  <p className="text-sm" style={{ color: 'var(--tp-muted)' }}>Loading scaling events…</p>
                )}
                {eventsQuery.data && eventsQuery.data.length === 0 && (
                  <p className="text-xs" style={{ color: 'var(--tp-muted)' }}>No scaling events recorded yet.</p>
                )}
                {eventsQuery.data && eventsQuery.data.length > 0 && (
                  <ul className="space-y-2">
                    {eventsQuery.data.map((ev) => (
                      <li
                        key={ev.id}
                        className="rounded-xl border px-3.5 py-2.5 text-xs"
                        style={{ background: 'var(--tp-field)', borderColor: 'var(--tp-border)' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold tabular-nums" style={{ color: 'var(--tp-text)' }}>
                            {ev.previousReplicas} → {ev.desiredReplicas} pods
                            <span className="ml-2 font-normal" style={{ color: 'var(--tp-muted)' }}>
                              ({ev.triggerSource})
                            </span>
                          </span>
                          <span className="text-[11px]" style={{ color: 'var(--tp-muted)' }}>
                            {new Date(ev.createdAt).toLocaleString()}
                          </span>
                        </div>
                        {ev.reason && <p className="mt-1" style={{ color: 'var(--tp-text-secondary)' }}>{ev.reason}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}

          {tab === 'yaml' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs" style={{ color: 'var(--tp-muted)' }}>
                  Read-only live manifest projection ({kind})
                </span>
                <button
                  type="button"
                  onClick={() => copyText(yamlText, 'yaml', 'YAML manifest')}
                  className="tp-button min-h-8 h-8 px-2.5 text-xs gap-1.5"
                >
                  {copiedKey === 'yaml' ? (
                    <Check className="h-3.5 w-3.5" style={{ color: 'var(--tp-signal)' }} aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {copiedKey === 'yaml' ? 'Copied' : 'Copy YAML'}
                </button>
              </div>
              <pre
                className="overflow-x-auto rounded-xl border p-4 font-mono text-xs leading-5"
                style={{
                  background: 'var(--tp-chrome)',
                  borderColor: 'var(--tp-border-strong)',
                  color: 'var(--tp-text-secondary)',
                }}
              >
                <code>{yamlText.split('\n').map(renderYamlLine)}</code>
              </pre>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
