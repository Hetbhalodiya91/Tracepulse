import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Code2,
  Cpu,
  Database,
  History,
  LayoutGrid,
  Scale,
  Shield,
  Sliders,
  Table2,
  TrendingUp,
  Zap,
} from 'lucide-react';
import type { StoredScalingPolicy, ScalingDecision, ScalingPolicy, Workload } from '../types/api';
import { api, request } from '../services/api';
import { useLiveHistory } from '../services/useLiveHistory';
import { EmptyState, PanelSkeleton, StatusBadge, type StatusTone } from './ui';

export const defaultPolicy: ScalingPolicy = {
  mode: 'RECOMMEND',
  minReplicas: 1,
  maxReplicas: 10,
  targetCpuPercent: 70,
  targetRequestsPerSecondPerPod: null,
  targetMemoryBytesPerPod: null,
  scaleUpStabilizationSeconds: 15,
  scaleDownStabilizationSeconds: 300,
  maxPodsPerMinute: 2,
  connectionsPerPod: 0,
};

const PRESETS: Record<string, { label: string; policy: Partial<ScalingPolicy> }> = {
  latency: {
    label: 'Latency-Sensitive API',
    policy: { mode: 'AUTOMATIC', minReplicas: 2, maxReplicas: 16, targetCpuPercent: 50, scaleUpStabilizationSeconds: 10, scaleDownStabilizationSeconds: 300, maxPodsPerMinute: 4 },
  },
  balanced: {
    label: 'Balanced Web Service',
    policy: { mode: 'RECOMMEND', minReplicas: 1, maxReplicas: 10, targetCpuPercent: 70, scaleUpStabilizationSeconds: 15, scaleDownStabilizationSeconds: 300, maxPodsPerMinute: 2 },
  },
  cost: {
    label: 'Cost-Saver',
    policy: { mode: 'RECOMMEND', minReplicas: 1, maxReplicas: 6, targetCpuPercent: 82, scaleUpStabilizationSeconds: 45, scaleDownStabilizationSeconds: 600, maxPodsPerMinute: 1 },
  },
  db: {
    label: 'DB-Protected',
    policy: { mode: 'AUTOMATIC', minReplicas: 1, maxReplicas: 8, targetCpuPercent: 65, scaleUpStabilizationSeconds: 20, scaleDownStabilizationSeconds: 360, maxPodsPerMinute: 2, connectionsPerPod: 15 },
  },
};

const MODE_META: Array<{
  value: ScalingPolicy['mode'];
  label: string;
  desc: string;
  tone: StatusTone;
}> = [
  { value: 'AUTOMATIC', label: 'Automatic', desc: 'Actively scales replicas in real time when thresholds cross.', tone: 'success' },
  { value: 'RECOMMEND', label: 'Recommend', desc: 'Calculates ideal replicas and previews without mutating pods.', tone: 'primary' },
  { value: 'MONITOR', label: 'Monitor', desc: 'Tracks workload metrics silently for baseline observations.', tone: 'neutral' },
  { value: 'PAUSED', label: 'Paused', desc: 'Freezes autoscaling evaluation during maintenance or incidents.', tone: 'warning' },
];

const input = 'tp-input w-full mt-1 rounded-lg border px-3 py-2 text-sm';
const panel = 'tp-panel p-5';
const DB_POOL_BUDGET_REF = 100;

export function saveSimulationDraft(workloadId: string, policy: ScalingPolicy) {
  try {
    sessionStorage.setItem(`tracepulse-policy-draft-${workloadId}`, JSON.stringify({ ...policy, mode: 'RECOMMEND' }));
    return true;
  } catch {
    return false;
  }
}

function getSimulationDraft(workloadId: string): ScalingPolicy | null {
  try {
    const draft = sessionStorage.getItem(`tracepulse-policy-draft-${workloadId}`);
    return draft ? (JSON.parse(draft) as ScalingPolicy) : null;
  } catch {
    return null;
  }
}

function isSystemWorkload(name: string) {
  return /jaeger|prometheus|state-metrics|metrics-server|exporter|grafana|otel|coredns/.test(name.toLowerCase());
}

function actionText(action: string) {
  return action.toLowerCase().replaceAll('_', ' ');
}

function actionTone(action: string): StatusTone {
  const a = action.toUpperCase();
  if (a.includes('SCALE_UP')) return 'success';
  if (a.includes('SCALE_DOWN')) return 'warning';
  if (a.includes('CONFLICT') || a.includes('ERROR') || a.includes('CAP')) return 'danger';
  return 'neutral';
}

function formatRelative(ts: string) {
  const secs = Math.max(0, Math.floor((Date.now() - Date.parse(ts)) / 1000));
  if (secs < 5) return 'just now';
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ago`;
}

/** Kept exported for compatibility with IntelligenceViews.tsx */
export function PolicyFields({ policy, onChange }: { policy: ScalingPolicy; onChange: (policy: ScalingPolicy) => void }) {
  const memUnitDefault: 'MiB' | 'GiB' =
    policy.targetMemoryBytesPerPod != null && policy.targetMemoryBytesPerPod >= 1024 * 1024 * 1024 ? 'GiB' : 'MiB';
  const [memUnit, setMemUnit] = useState<'MiB' | 'GiB'>(memUnitDefault);
  const memDisplay =
    policy.targetMemoryBytesPerPod == null
      ? ''
      : Number((policy.targetMemoryBytesPerPod / (memUnit === 'GiB' ? 1024 ** 3 : 1024 ** 2)).toFixed(2));

  function updateMem(raw: string, unit: 'MiB' | 'GiB') {
    if (raw === '') {
      onChange({ ...policy, targetMemoryBytesPerPod: null });
      return;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return;
    onChange({ ...policy, targetMemoryBytesPerPod: Math.round(n * (unit === 'GiB' ? 1024 ** 3 : 1024 ** 2)) });
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {MODE_META.map((m) => (
          <button
            key={m.value}
            type="button"
            aria-pressed={policy.mode === m.value}
            onClick={() => onChange({ ...policy, mode: m.value })}
            className="rounded-lg border p-2.5 text-left transition-colors"
            style={{
              borderColor: policy.mode === m.value ? 'var(--tp-accent)' : 'var(--tp-border)',
              background: policy.mode === m.value ? 'var(--tp-accent-soft)' : 'var(--tp-field)',
            }}
          >
            <StatusBadge dot tone={m.tone}>{m.label}</StatusBadge>
            <p className="mt-1.5 text-[11px] leading-4 text-slate-400">{m.desc}</p>
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-xs font-medium text-slate-300">
          Minimum replicas
          <input type="number" className={input} min={1} max={10000} required value={policy.minReplicas} onChange={(e) => onChange({ ...policy, minReplicas: e.target.valueAsNumber })} />
        </label>
        <label className="block text-xs font-medium text-slate-300">
          Maximum replicas
          <input type="number" className={input} min={1} max={10000} required value={policy.maxReplicas} onChange={(e) => onChange({ ...policy, maxReplicas: e.target.valueAsNumber })} />
        </label>
        <label className="block text-xs font-medium text-slate-300">
          Target CPU (%)
          <input type="number" className={input} min={0} step="any" value={policy.targetCpuPercent ?? ''} onChange={(e) => onChange({ ...policy, targetCpuPercent: e.target.value === '' ? null : e.target.valueAsNumber })} />
        </label>
        <label className="block text-xs font-medium text-slate-300">
          Target requests/sec per pod
          <input type="number" className={input} min={0} step="any" value={policy.targetRequestsPerSecondPerPod ?? ''} onChange={(e) => onChange({ ...policy, targetRequestsPerSecondPerPod: e.target.value === '' ? null : e.target.valueAsNumber })} />
        </label>
        <label className="block text-xs font-medium text-slate-300 sm:col-span-2">
          Target memory per pod
          <div className="mt-1 flex gap-2">
            <input type="number" className="tp-input flex-1 rounded-lg border px-3 py-2 text-sm" min={1} step="any" placeholder="Optional" value={memDisplay} onChange={(e) => updateMem(e.target.value, memUnit)} />
            <select
              aria-label="Memory unit"
              className="tp-input w-24 rounded-lg border px-2 py-2 text-sm"
              value={memUnit}
              onChange={(e) => {
                const nextUnit = e.target.value as 'MiB' | 'GiB';
                setMemUnit(nextUnit);
                if (memDisplay !== '') updateMem(String(memDisplay), nextUnit);
              }}
            >
              <option value="MiB">MiB</option>
              <option value="GiB">GiB</option>
            </select>
          </div>
        </label>
      </div>
    </div>
  );
}

interface GroupedDecision {
  key: string;
  action: string;
  currentReplicas: number;
  desiredReplicas: number;
  count: number;
  latestAt: string;
  earliestAt: string;
  items: ScalingDecision[];
}

function groupDecisions(decisions: ScalingDecision[]): GroupedDecision[] {
  const groups: GroupedDecision[] = [];
  for (const d of decisions) {
    const prev = groups[groups.length - 1];
    if (
      prev &&
      d.action === 'HOLD' &&
      prev.action === 'HOLD' &&
      prev.currentReplicas === d.currentReplicas &&
      prev.desiredReplicas === d.desiredReplicas
    ) {
      prev.count += 1;
      prev.earliestAt = d.evaluatedAt;
      prev.items.push(d);
    } else {
      groups.push({
        key: `${d.evaluatedAt}-${d.action}-${groups.length}`,
        action: d.action,
        currentReplicas: d.currentReplicas,
        desiredReplicas: d.desiredReplicas,
        count: 1,
        latestAt: d.evaluatedAt,
        earliestAt: d.evaluatedAt,
        items: [d],
      });
    }
  }
  return groups;
}

function DecisionPreview({ decision, policy, liveCpu }: { decision: ScalingDecision; policy: ScalingPolicy; liveCpu: number | null }) {
  const dbCapValue = policy.connectionsPerPod > 0 ? decision.databaseCap : null;
  const rows: Array<{ label: string; value: string; active: boolean }> = [
    { label: 'CPU recommendation', value: decision.cpuReplicas != null ? `${decision.cpuReplicas}` : 'Off', active: decision.cpuReplicas === decision.desiredReplicas && decision.cpuReplicas != null },
    { label: 'Traffic recommendation', value: decision.trafficReplicas != null ? `${decision.trafficReplicas}` : 'Off', active: decision.trafficReplicas === decision.desiredReplicas && decision.trafficReplicas != null },
    { label: 'Memory recommendation', value: decision.memoryReplicas != null ? `${decision.memoryReplicas}` : 'Off', active: decision.memoryReplicas === decision.desiredReplicas && decision.memoryReplicas != null },
    { label: 'Database cap', value: dbCapValue != null ? `${dbCapValue} max` : 'Off', active: dbCapValue != null && decision.desiredReplicas === dbCapValue },
  ];
  const verdictTone = actionTone(decision.action);

  return (
    <div className="space-y-3">
      <div
        className="rounded-lg border p-3.5"
        style={{
          borderColor:
            verdictTone === 'success' ? 'var(--tp-signal-border)' : verdictTone === 'warning' ? 'var(--tp-warning-border)' : verdictTone === 'danger' ? 'var(--tp-danger-border)' : 'var(--tp-border)',
          background:
            verdictTone === 'success' ? 'var(--tp-signal-soft)' : verdictTone === 'warning' ? 'var(--tp-warning-soft)' : verdictTone === 'danger' ? 'var(--tp-danger-soft)' : 'var(--tp-field)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-2xl font-bold tabular-nums text-white">
            {decision.currentReplicas} → {decision.desiredReplicas}
          </span>
          <StatusBadge dot tone={verdictTone}>
            <span className="capitalize">{actionText(decision.action)}</span>
          </StatusBadge>
        </div>
        <p className="mt-1.5 text-xs text-slate-300">
          {decision.action === 'HOLD' && liveCpu != null && policy.targetCpuPercent != null
            ? `Holding at ${decision.currentReplicas} replica(s) — CPU (${liveCpu.toFixed(1)}%) is within target (${policy.targetCpuPercent}%).`
            : `Calculated recommendation: ${actionText(decision.action)}.`}
        </p>
      </div>

      <dl className="divide-y text-xs" style={{ borderColor: 'var(--tp-border)' }}>
        {rows.map((r) => (
          <div className="flex items-center justify-between gap-2 py-2" key={r.label}>
            <dt className="flex items-center gap-1.5 text-slate-400">
              {r.label}
              {r.active && <StatusBadge tone="primary">Driver</StatusBadge>}
            </dt>
            <dd className="font-semibold tabular-nums text-white">{r.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function WhatIfSimulator({ policy, currentReplicas }: { policy: ScalingPolicy; currentReplicas: number }) {
  const [simCpu, setSimCpu] = useState(Math.min(100, (policy.targetCpuPercent ?? 70) + 15));
  const [simRps, setSimRps] = useState(0);
  const [simMem, setSimMem] = useState(256);

  const cpuRec =
    policy.targetCpuPercent && policy.targetCpuPercent > 0
      ? Math.max(1, Math.ceil((currentReplicas * simCpu) / policy.targetCpuPercent))
      : null;
  const rpsRec =
    policy.targetRequestsPerSecondPerPod && policy.targetRequestsPerSecondPerPod > 0 && simRps > 0
      ? Math.max(1, Math.ceil(simRps / policy.targetRequestsPerSecondPerPod))
      : null;
  const memRec =
    policy.targetMemoryBytesPerPod && policy.targetMemoryBytesPerPod > 0
      ? Math.max(1, Math.ceil((simMem * 1024 * 1024) / policy.targetMemoryBytesPerPod))
      : null;
  const dbCap = policy.connectionsPerPod > 0 ? Math.max(1, Math.floor(DB_POOL_BUDGET_REF / policy.connectionsPerPod)) : null;

  const rawDesired = Math.max(policy.minReplicas, cpuRec ?? 1, rpsRec ?? 1, memRec ?? 1);
  const bounded = Math.min(policy.maxReplicas, dbCap ?? Infinity, rawDesired);
  const limitedByDb = dbCap != null && rawDesired > dbCap;
  const delta = bounded - currentReplicas;
  const rateCapped = delta > policy.maxPodsPerMinute;
  const finalPods = rateCapped ? currentReplicas + policy.maxPodsPerMinute : bounded;

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between">
        <span className="text-slate-400">Simulate load against unsaved policy</span>
        <button
          type="button"
          className="tp-button min-h-7 px-2.5 text-[11px]"
          onClick={() => { setSimCpu(95); setSimRps(180); setSimMem(1024); }}
        >
          <Zap size={12} aria-hidden="true" />
          Spike 3×
        </button>
      </div>

      <label className="block space-y-1">
        <div className="flex justify-between"><span>Simulated CPU</span><strong className="tabular-nums text-white">{simCpu}%</strong></div>
        <input type="range" min={0} max={100} value={simCpu} onChange={(e) => setSimCpu(Number(e.target.value))} className="w-full" />
      </label>
      <label className="block space-y-1">
        <div className="flex justify-between"><span>Simulated RPS</span><strong className="tabular-nums text-white">{simRps} req/s</strong></div>
        <input type="range" min={0} max={500} value={simRps} onChange={(e) => setSimRps(Number(e.target.value))} className="w-full" />
      </label>
      <label className="block space-y-1">
        <div className="flex justify-between"><span>Simulated Memory / pod</span><strong className="tabular-nums text-white">{simMem} MiB</strong></div>
        <input type="range" min={64} max={2048} step={32} value={simMem} onChange={(e) => setSimMem(Number(e.target.value))} className="w-full" />
      </label>

      <div
        className="rounded-lg border p-3"
        style={{
          borderColor: delta > 0 ? 'var(--tp-signal-border)' : delta < 0 ? 'var(--tp-warning-border)' : 'var(--tp-border)',
          background: delta > 0 ? 'var(--tp-signal-soft)' : delta < 0 ? 'var(--tp-warning-soft)' : 'var(--tp-field)',
        }}
      >
        <div className="flex items-center justify-between">
          <span className="text-lg font-bold tabular-nums text-white">{currentReplicas} → {finalPods} pods</span>
          <StatusBadge tone={delta > 0 ? 'success' : delta < 0 ? 'warning' : 'neutral'}>
            {delta > 0 ? 'Scale Up' : delta < 0 ? 'Scale Down' : 'Hold'}
          </StatusBadge>
        </div>
        {rateCapped && <p className="mt-1 text-[11px] text-amber-200">Rate-limited to +{policy.maxPodsPerMinute} pods/min (target {bounded}).</p>}
        {limitedByDb && <p className="mt-1 text-[11px] text-amber-200">Capped at {dbCap} pods by PostgreSQL pool budget ({DB_POOL_BUDGET_REF} conns ref).</p>}
      </div>
    </div>
  );
}

function PolicyEditor({
  workload,
  initial,
  exists,
  presetOverride,
}: {
  workload: Workload;
  initial: ScalingPolicy;
  exists: boolean;
  presetOverride?: Partial<ScalingPolicy> | null;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(() => getSimulationDraft(workload.id));
  const [policy, setPolicy] = useState<ScalingPolicy>(draft ?? initial);
  const [previewInput, setPreviewInput] = useState<ScalingPolicy>(draft ?? initial);
  const [rightTab, setRightTab] = useState<'preview' | 'sim'>('preview');
  const [decisionFilter, setDecisionFilter] = useState<'all' | 'actions'>('all');
  const [expandedHold, setExpandedHold] = useState<string | null>(null);
  const [showJson, setShowJson] = useState(false);

  useEffect(() => {
    if (presetOverride) setPolicy((p) => ({ ...p, ...presetOverride }));
  }, [presetOverride]);

  const isDirty = JSON.stringify(policy) !== JSON.stringify(initial);

  function clearDraft() {
    try { sessionStorage.removeItem(`tracepulse-policy-draft-${workload.id}`); } catch { /* ignore */ }
    setDraft(null);
  }

  const metricsQuery = useLiveHistory(workload);
  const latestSample = metricsQuery.data?.at(-1);
  const liveCpu = latestSample?.cpuPercent ?? null;

  const hasRequiredNumbers =
    Number.isFinite(policy.minReplicas) &&
    Number.isFinite(policy.maxReplicas) &&
    Number.isFinite(policy.scaleUpStabilizationSeconds) &&
    Number.isFinite(policy.scaleDownStabilizationSeconds) &&
    Number.isFinite(policy.maxPodsPerMinute) &&
    Number.isFinite(policy.connectionsPerPod);

  useEffect(() => {
    if (!hasRequiredNumbers) return;
    const timer = setTimeout(() => setPreviewInput(policy), 350);
    return () => clearTimeout(timer);
  }, [policy, hasRequiredNumbers]);

  const preview = useQuery({
    queryKey: ['scaling-preview', workload.id, previewInput],
    queryFn: () => api.previewPolicy(workload.id, previewInput),
    refetchInterval: 15000,
    retry: false,
  });
  const decisions = useQuery({
    queryKey: ['scaling-decisions', workload.id],
    queryFn: () => api.scalingDecisions(workload.id),
    refetchInterval: 15000,
  });

  const saved = useMutation({
    mutationFn: () => api.savePolicy(workload.id, policy),
    onSuccess: async () => {
      clearDraft();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['scaling-policies'] }),
        queryClient.invalidateQueries({ queryKey: ['scaling-preview', workload.id] }),
      ]);
    },
  });
  const removed = useMutation({
    mutationFn: () => api.removePolicy(workload.id),
    onSuccess: async () => {
      setPolicy(defaultPolicy);
      await queryClient.invalidateQueries({ queryKey: ['scaling-policies'] });
    },
  });

  const groupedDecisions = useMemo(() => {
    const raw = decisions.data ?? [];
    const filtered = decisionFilter === 'actions' ? raw.filter((d) => d.action !== 'HOLD') : raw;
    return groupDecisions(filtered);
  }, [decisions.data, decisionFilter]);

  const maxSafeDbPods = policy.connectionsPerPod > 0 ? Math.floor(DB_POOL_BUDGET_REF / policy.connectionsPerPod) : null;
  const rangeMinPct = Math.min(100, (policy.minReplicas / Math.max(policy.maxReplicas, workload.desiredReplicas, 10)) * 100);
  const rangeMaxPct = Math.min(100, (policy.maxReplicas / Math.max(policy.maxReplicas, workload.desiredReplicas, 10)) * 100);
  const curPct = Math.min(100, (workload.readyReplicas / Math.max(policy.maxReplicas, workload.desiredReplicas, 10)) * 100);

  const memUnitDefault: 'MiB' | 'GiB' =
    policy.targetMemoryBytesPerPod != null && policy.targetMemoryBytesPerPod >= 1024 ** 3 ? 'GiB' : 'MiB';
  const [memUnit, setMemUnit] = useState<'MiB' | 'GiB'>(memUnitDefault);
  const memDisplay =
    policy.targetMemoryBytesPerPod == null
      ? ''
      : Number((policy.targetMemoryBytesPerPod / (memUnit === 'GiB' ? 1024 ** 3 : 1024 ** 2)).toFixed(2));

  function updateMem(raw: string, unit: 'MiB' | 'GiB') {
    if (raw === '') { setPolicy({ ...policy, targetMemoryBytesPerPod: null }); return; }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return;
    setPolicy({ ...policy, targetMemoryBytesPerPod: Math.round(n * (unit === 'GiB' ? 1024 ** 3 : 1024 ** 2)) });
  }

  const error = saved.error ?? removed.error;

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(20rem,1fr)]">
      {/* Left: Structured 4-Section Policy Builder */}
      <form className={panel + ' space-y-5'} onSubmit={(e) => { e.preventDefault(); saved.mutate(); }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-white">Policy configuration</h2>
            <p className="text-xs text-slate-400">{workload.namespace} / {workload.name}</p>
          </div>
          <div className="flex items-center gap-2">
            {isDirty && <StatusBadge dot tone="warning">Unsaved changes</StatusBadge>}
            <button type="button" className="tp-button min-h-8 px-2.5 text-xs" onClick={() => setShowJson((v) => !v)}>
              <Code2 size={13} aria-hidden="true" />
              JSON
            </button>
          </div>
        </div>

        {draft && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs" style={{ borderColor: 'var(--tp-accent-border)', background: 'var(--tp-accent-soft)', color: 'var(--tp-accent-text)' }}>
            <span>Loaded simulation draft from Time Machine.</span>
            <button type="button" className="tp-button min-h-7 px-2 text-[11px]" onClick={() => { clearDraft(); setPolicy(initial); }}>Discard draft</button>
          </div>
        )}

        {showJson && (
          <pre className="max-h-48 overflow-auto rounded-lg bg-[#090b13] p-3 font-mono text-[11px] text-emerald-300">
            {JSON.stringify(policy, null, 2)}
          </pre>
        )}

        {/* Section 1: Operating Mode */}
        <section className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
            <Scale size={13} aria-hidden="true" /> 1. Operating mode
          </h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {MODE_META.map((m) => (
              <button
                key={m.value}
                type="button"
                aria-pressed={policy.mode === m.value}
                onClick={() => setPolicy({ ...policy, mode: m.value })}
                className="rounded-lg border p-3 text-left transition-all"
                style={{
                  borderColor: policy.mode === m.value ? 'var(--tp-accent)' : 'var(--tp-border)',
                  background: policy.mode === m.value ? 'var(--tp-accent-soft)' : 'var(--tp-field)',
                }}
              >
                <StatusBadge dot tone={m.tone}>{m.label}</StatusBadge>
                <p className="mt-1.5 text-[11px] leading-4 text-slate-400">{m.desc}</p>
              </button>
            ))}
          </div>
        </section>

        {/* Section 2: Replica Bounds */}
        <section className="space-y-2.5 border-t pt-4" style={{ borderColor: 'var(--tp-border)' }}>
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
            <Activity size={13} aria-hidden="true" /> 2. Replica bounds
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-300">
              Minimum replicas
              <input type="number" className={input} min={1} max={10000} required value={policy.minReplicas} onChange={(e) => setPolicy({ ...policy, minReplicas: e.target.valueAsNumber })} />
            </label>
            <label className="block text-xs font-medium text-slate-300">
              Maximum replicas
              <input type="number" className={input} min={1} max={10000} required value={policy.maxReplicas} onChange={(e) => setPolicy({ ...policy, maxReplicas: e.target.valueAsNumber })} />
            </label>
          </div>
          {/* Visual range track */}
          <div className="space-y-1">
            <div className="relative h-2 w-full rounded-full" style={{ background: 'var(--tp-surface-elevated)' }}>
              <div className="absolute top-0 h-2 rounded-full" style={{ left: `${rangeMinPct}%`, width: `${Math.max(4, rangeMaxPct - rangeMinPct)}%`, background: 'var(--tp-accent)' }} />
              <span title={`Current ready: ${workload.readyReplicas}`} className="absolute -top-1 h-4 w-1.5 rounded-full" style={{ left: `${curPct}%`, background: 'var(--tp-signal)' }} />
            </div>
            <div className="flex justify-between text-[11px] tabular-nums text-slate-400">
              <span>Min {policy.minReplicas}</span>
              <span style={{ color: 'var(--tp-signal-text)' }}>Live: {workload.readyReplicas} ready</span>
              <span>Max {policy.maxReplicas}</span>
            </div>
          </div>
          {policy.minReplicas >= policy.maxReplicas && (
            <p className="text-xs text-amber-200"><AlertTriangle size={12} className="mr-1 inline" />Minimum replicas should be lower than maximum replicas.</p>
          )}
        </section>

        {/* Section 3: Scaling Triggers */}
        <section className="space-y-3 border-t pt-4" style={{ borderColor: 'var(--tp-border)' }}>
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
            <Cpu size={13} aria-hidden="true" /> 3. Scaling triggers
          </h3>
          <div className="space-y-2 rounded-lg border p-3" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}>
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-white">Target CPU (%)</span>
              <span className="tabular-nums text-slate-400">Current: <strong className="text-white">{liveCpu != null ? `${liveCpu.toFixed(1)}%` : '—'}</strong></span>
            </div>
            <div className="flex items-center gap-3">
              <input type="range" aria-label="Target CPU percentage slider" min={10} max={95} value={policy.targetCpuPercent ?? 70} onChange={(e) => setPolicy({ ...policy, targetCpuPercent: Number(e.target.value) })} className="flex-1" />
              <input type="number" aria-label="Target CPU percentage" className="tp-input w-20 rounded-lg border px-2 py-1 text-xs tabular-nums" style={{ minBlockSize: '34px' }} min={0} step="any" value={policy.targetCpuPercent ?? ''} onChange={(e) => setPolicy({ ...policy, targetCpuPercent: e.target.value === '' ? null : e.target.valueAsNumber })} />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-300">
              Target memory per pod
              <div className="mt-1 flex gap-2">
                <input type="number" className="tp-input min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm" min={1} step="any" placeholder="Optional" value={memDisplay} onChange={(e) => updateMem(e.target.value, memUnit)} />
                <select aria-label="Memory unit" className="tp-input w-20 rounded-lg border px-2 py-2 text-xs" value={memUnit} onChange={(e) => { const u = e.target.value as 'MiB' | 'GiB'; setMemUnit(u); if (memDisplay !== '') updateMem(String(memDisplay), u); }}>
                  <option value="MiB">MiB</option>
                  <option value="GiB">GiB</option>
                </select>
              </div>
            </label>
            <label className="block text-xs font-medium text-slate-300">
              Target requests/sec per pod
              <input type="number" className={input} min={0} step="any" placeholder="Optional" value={policy.targetRequestsPerSecondPerPod ?? ''} onChange={(e) => setPolicy({ ...policy, targetRequestsPerSecondPerPod: e.target.value === '' ? null : e.target.valueAsNumber })} />
              {latestSample?.requestsPerSecond == null && <span className="mt-1 block text-[10px] text-slate-400">No live HTTP traffic reported yet.</span>}
            </label>
          </div>
        </section>

        {/* Section 4: Safety Guardrails & DB Pool Budget */}
        <section className="space-y-3 border-t pt-4" style={{ borderColor: 'var(--tp-border)' }}>
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
            <Shield size={13} aria-hidden="true" /> 4. Safety &amp; database guardrails
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-300">
              Scale-up stabilization (s)
              <input type="number" className={input} min={0} max={86400} required value={policy.scaleUpStabilizationSeconds} onChange={(e) => setPolicy({ ...policy, scaleUpStabilizationSeconds: e.target.valueAsNumber })} />
            </label>
            <label className="block text-xs font-medium text-slate-300">
              Scale-down stabilization (s)
              <input type="number" className={input} min={0} max={86400} required value={policy.scaleDownStabilizationSeconds} onChange={(e) => setPolicy({ ...policy, scaleDownStabilizationSeconds: e.target.valueAsNumber })} />
            </label>
            <label className="block text-xs font-medium text-slate-300">
              Max pods changed / minute
              <input type="number" className={input} min={1} max={10000} required value={policy.maxPodsPerMinute} onChange={(e) => setPolicy({ ...policy, maxPodsPerMinute: e.target.valueAsNumber })} />
            </label>
            <label className="block text-xs font-medium text-slate-300">
              PostgreSQL connections / pod
              <input type="number" className={input} min={0} max={2147483647} required value={policy.connectionsPerPod} onChange={(e) => setPolicy({ ...policy, connectionsPerPod: e.target.valueAsNumber })} />
            </label>
          </div>
          <div className="rounded-lg border p-2.5 text-xs" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}>
            {maxSafeDbPods != null ? (
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-slate-300"><Database size={13} style={{ color: '#f59e0b' }} />Max safe pods (ref {DB_POOL_BUDGET_REF} conns):</span>
                <strong className="tabular-nums text-white">{maxSafeDbPods} pods</strong>
              </div>
            ) : (
              <span className="text-slate-400">Disabled (no DB connection cap)</span>
            )}
          </div>
        </section>

        {error && <p role="alert" className="text-xs text-rose-300">{error.message}</p>}
        {saved.isSuccess && !isDirty && <p role="status" className="text-xs text-emerald-300">Policy saved successfully.</p>}

        {/* Sticky Unsaved-Changes Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4" style={{ borderColor: 'var(--tp-border)' }}>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={saved.isPending || removed.isPending} className="tp-button tp-button-primary min-h-9 px-4 text-xs">
              {saved.isPending ? 'Saving…' : 'Save policy'}
            </button>
            {isDirty && (
              <button type="button" onClick={() => setPolicy(initial)} className="tp-button min-h-9 px-3 text-xs">
                Discard changes
              </button>
            )}
          </div>
          {exists && (
            <button
              type="button"
              disabled={saved.isPending || removed.isPending}
              onClick={() => { if (window.confirm(`Remove scaling policy for ${workload.name}?`)) removed.mutate(); }}
              className="text-xs font-medium text-rose-300 hover:underline disabled:opacity-50"
            >
              Remove policy
            </button>
          )}
        </div>
      </form>

      {/* Right Column: Live Preview | What-If Simulator + Signal-First Recent Decisions */}
      <div className="space-y-4">
        <section className={panel + ' space-y-3'}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">Decision studio</h2>
            <div className="tp-topo-segmented" role="tablist">
              <button type="button" role="tab" aria-selected={rightTab === 'preview'} onClick={() => setRightTab('preview')}>Live Preview</button>
              <button type="button" role="tab" aria-selected={rightTab === 'sim'} onClick={() => setRightTab('sim')}>
                <Sliders size={12} aria-hidden="true" /> What-If
              </button>
            </div>
          </div>

          {rightTab === 'preview' ? (
            <>
              {preview.data && <DecisionPreview decision={preview.data} policy={policy} liveCpu={liveCpu} />}
              {preview.error && <p role="alert" className="text-xs text-rose-300">{preview.error.message}</p>}
              {preview.isPending && <PanelSkeleton rows={2} label="Evaluating policy…" />}
            </>
          ) : (
            <WhatIfSimulator policy={policy} currentReplicas={workload.readyReplicas || 1} />
          )}
        </section>

        <section className={panel + ' space-y-3'}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">Recent decisions</h2>
            <div className="tp-topo-segmented" role="group">
              <button type="button" aria-pressed={decisionFilter === 'all'} onClick={() => setDecisionFilter('all')}>All</button>
              <button type="button" aria-pressed={decisionFilter === 'actions'} onClick={() => setDecisionFilter('actions')}>Actions only</button>
            </div>
          </div>

          {decisions.error && <p role="alert" className="text-xs text-rose-300">{decisions.error.message}</p>}
          {groupedDecisions.length === 0 && <p className="text-xs text-slate-400">{decisionFilter === 'actions' ? 'No scale actions recorded yet.' : 'No decisions recorded.'}</p>}

          <ul className="divide-y text-xs" style={{ borderColor: 'var(--tp-border)' }}>
            {groupedDecisions.slice(0, 8).map((group) => {
              const isOpen = expandedHold === group.key;
              const rowContent = (
                <>
                  <span className="flex items-center gap-1.5">
                    {group.count > 1 && (isOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />)}
                    <StatusBadge dot tone={actionTone(group.action)}>
                      <span className="capitalize">{actionText(group.action)}</span>
                    </StatusBadge>
                    <span className="tabular-nums text-white">{group.currentReplicas} → {group.desiredReplicas}</span>
                    {group.count > 1 && <span className="text-[11px] text-slate-400">×{group.count}</span>}
                  </span>
                  <time className="shrink-0 tabular-nums text-[11px] text-slate-400" dateTime={group.latestAt} title={new Date(group.latestAt).toLocaleString()}>
                    {formatRelative(group.latestAt)}
                  </time>
                </>
              );
              return (
                <li key={group.key} className="py-2">
                  {group.count > 1 ? (
                    <>
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setExpandedHold(isOpen ? null : group.key)}
                        className="flex w-full items-center justify-between gap-2 text-left"
                      >
                        {rowContent}
                      </button>
                      {isOpen && (
                        <ul className="mt-2 space-y-1 border-s pl-3 text-[11px] text-slate-400" style={{ borderColor: 'var(--tp-border)' }}>
                          {group.items.map((item, idx) => (
                            <li key={`${item.evaluatedAt}-${idx}`} className="flex items-center justify-between gap-2">
                              <span className="truncate">{new Date(item.evaluatedAt).toLocaleString()}</span>
                              <span className="shrink-0 tabular-nums">{item.currentReplicas} → {item.desiredReplicas}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  ) : (
                    <div className="flex w-full items-center justify-between gap-2 text-left">
                      {rowContent}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}

function PolicyWindow({ saved }: { saved: StoredScalingPolicy }) {
  const cache = useQueryClient();
  const [pause, setPause] = useState(true);
  const [formError, setFormError] = useState('');
  const current = saved.window;
  const change = useMutation({
    mutationFn: (body: StoredScalingPolicy['window']) => request<void>(
      '/api/v1/scaling-policies/' + saved.workloadId + '/window',
      body ? { method: 'PUT', body: JSON.stringify(body) } : { method: 'DELETE' },
    ),
    onSuccess: async () => {
      setFormError('');
      await cache.invalidateQueries({ queryKey: ['scaling-policies'] });
      await cache.invalidateQueries({ queryKey: ['scaling-preview', saved.workloadId] });
      await cache.invalidateQueries({ queryKey: ['audit-logs'] });
    },
  });

  return (
    <form className={panel + ' space-y-3 text-sm'} onSubmit={e => {
      e.preventDefault();
      setFormError('');
      const form = new FormData(e.currentTarget);
      const startMs = Date.parse(String(form.get('start')));
      const endMs = Date.parse(String(form.get('end')));
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
        setFormError('Enter valid start and end times.');
        return;
      }
      if (endMs <= startMs) {
        setFormError('Window end time must be after the start time.');
        return;
      }
      const start = new Date(startMs).toISOString();
      const end = new Date(endMs).toISOString();
      if (window.confirm('Apply this window to the saved policy? It will replace any previous window.')) {
        change.mutate({ start, end, minimum: pause ? null : Number(form.get('minimum')) });
      }
    }}>
      <h2 className="font-semibold">Scaling window</h2>
      <p>Times use your local time zone. Maintenance pauses automatic scaling only. A temporary minimum follows the saved policy mode, limits and safety checks.</p>
      {current && <p role="status">
        {current.minimum == null ? 'Maintenance' : 'Minimum replicas: ' + current.minimum}
        {' · '}{new Date(current.start).toLocaleString()} – {new Date(current.end).toLocaleString()}
        {Date.parse(current.end) <= Date.now() && ' (ended)'}
      </p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <label>Action<select className={input} value={pause ? 'hold' : 'floor'} onChange={e => setPause(e.target.value === 'hold')}>
          <option value="hold">Maintenance</option><option value="floor">Temporary minimum</option>
        </select></label>
        <label>Window starts<input className={input} type="datetime-local" name="start" required /></label>
        <label>Window ends<input className={input} type="datetime-local" name="end" required /></label>
        {!pause && <label>Minimum replicas<input className={input} name="minimum" type="number" required
          min={saved.policy.minReplicas} max={saved.policy.maxReplicas} /></label>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="tp-button" disabled={change.isPending}>Save window</button>
        {current && <button type="button" className="tp-button" disabled={change.isPending}
          onClick={() => { if (window.confirm('Remove this window and resume normal policy evaluation?')) change.mutate(null); }}>
          Remove window
        </button>}
      </div>
      {(formError || change.error) && <p role="alert" style={{ color: 'var(--tp-danger-text)' }}>{formError || change.error?.message}</p>}
    </form>
  );
}

export function ScalingPoliciesView({
  serverManaged,
  workloads,
  loading,
  error,
  onNavigate,
}: {
  serverManaged: boolean;
  workloads: Workload[];
  loading: boolean;
  error?: string;
  onNavigate?: (tab: 'simulation' | 'forecast') => void;
}) {
  const [selectedId, select] = useState('');
  const [viewMode, setViewMode] = useState<'editor' | 'matrix'>('editor');
  const [presetOverride, setPresetOverride] = useState<Partial<ScalingPolicy> | null>(null);

  const current = workloads.find((workload) => workload.id === selectedId) ?? workloads[0];
  const policies = useQuery({ queryKey: ['scaling-policies'], queryFn: api.listPolicies });
  const stored = policies.data?.find((item) => item.workloadId === current?.id);

  const policyMap = useMemo(() => new Map((policies.data ?? []).map((p) => [p.workloadId, p.policy])), [policies.data]);
  const appWorkloads = workloads.filter((w) => !isSystemWorkload(w.name));
  const sysWorkloads = workloads.filter((w) => isSystemWorkload(w.name));

  const coveredCount = workloads.filter((w) => policyMap.has(w.id)).length;
  const modeCounts = useMemo(() => {
    const counts = { AUTOMATIC: 0, RECOMMEND: 0, MONITOR: 0, PAUSED: 0 };
    for (const p of policies.data ?? []) counts[p.policy.mode] = (counts[p.policy.mode] ?? 0) + 1;
    return counts;
  }, [policies.data]);
  const guardrailCount = (policies.data ?? []).filter((p) => p.policy.connectionsPerPod > 0 || p.policy.maxPodsPerMinute <= 2).length;

  return (
    <div className="space-y-4">
      {/* Unified Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="tp-page-heading">
          <h1>Scaling policies</h1>
          <p>Configure replica bounds, triggers, and database safety caps.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Apply policy preset"
            className="tp-input rounded-lg border px-2.5 py-1 text-xs"
            style={{ minBlockSize: '36px' }}
            defaultValue=""
            onChange={(e) => {
              const preset = PRESETS[e.target.value];
              if (preset) {
                setPresetOverride({ ...preset.policy });
                setViewMode('editor');
              }
              e.target.value = '';
            }}
          >
            <option value="" disabled>Apply preset…</option>
            {Object.entries(PRESETS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>

          <div className="tp-topo-segmented" role="group" aria-label="View mode">
            <button type="button" aria-pressed={viewMode === 'editor'} onClick={() => setViewMode('editor')}>
              <LayoutGrid size={13} aria-hidden="true" /> Editor
            </button>
            <button type="button" aria-pressed={viewMode === 'matrix'} onClick={() => setViewMode('matrix')}>
              <Table2 size={13} aria-hidden="true" /> Fleet Matrix
            </button>
          </div>

          {onNavigate && (
            <>
              <button type="button" className="tp-button min-h-9 px-2.5 text-xs" onClick={() => onNavigate('simulation')}>
                <History size={13} aria-hidden="true" /> Time Machine
              </button>
              <button type="button" className="tp-button min-h-9 px-2.5 text-xs" onClick={() => onNavigate('forecast')}>
                <TrendingUp size={13} aria-hidden="true" /> Forecast
              </button>
            </>
          )}
        </div>
      </div>

      {/* Fleet Summary Strip */}
      {workloads.length > 0 && (
        <section aria-label="Fleet scaling summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="tp-panel p-3.5">
            <p className="text-xs text-slate-400">Covered deployments</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-white">{coveredCount} / {workloads.length}</p>
          </div>
          <div className="tp-panel p-3.5">
            <p className="text-xs text-slate-400">Operating modes</p>
            <p className="mt-1 text-xs font-semibold tabular-nums text-white">
              {modeCounts.AUTOMATIC} Auto · {modeCounts.RECOMMEND} Rec · {modeCounts.MONITOR} Mon · {modeCounts.PAUSED} Paused
            </p>
          </div>
          <div className="tp-panel p-3.5">
            <p className="text-xs text-slate-400">Active guardrails</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-white">{guardrailCount}</p>
          </div>
          <div className="tp-panel p-3.5">
            <p className="text-xs text-slate-400">Database safety</p>
            <p className="mt-1 text-sm font-semibold" style={{ color: 'var(--tp-signal-text)' }}>
              {(policies.data ?? []).some((p) => p.policy.connectionsPerPod > 0) ? 'Pool caps active' : 'Optional'}
            </p>
          </div>
        </section>
      )}

      {policies.error && <p role="alert" className="text-sm text-rose-300">{policies.error.message}</p>}
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      {loading && <PanelSkeleton rows={4} label="Discovering deployments…" />}

      {!loading && current && viewMode === 'matrix' && (
        <div tabIndex={0} role="region" aria-label="Fleet policy matrix" className="table-wrapper tp-panel rounded-lg">
          <table className="tp-table text-left text-sm">
            <thead>
              <tr className="border-b text-xs uppercase tracking-wider" style={{ borderColor: 'var(--tp-border)' }}>
                {['Deployment', 'Mode', 'Replicas (Cur / Min–Max)', 'CPU Target', 'DB Cap', 'Action'].map((h) => (
                  <th key={h} scope="col" className="px-4 py-3 font-semibold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--tp-border)' }}>
              {workloads.map((w) => {
                const p = policyMap.get(w.id);
                const meta = MODE_META.find((m) => m.value === p?.mode);
                return (
                  <tr key={w.id}>
                    <th scope="row" className="px-4 py-3 font-medium text-white">
                      {w.name}
                      <span className="ml-2 text-xs font-normal text-slate-400">{w.namespace}</span>
                    </th>
                    <td data-label="Mode" className="px-4 py-3">
                      <StatusBadge dot tone={meta?.tone ?? 'neutral'}>{meta?.label ?? 'None'}</StatusBadge>
                    </td>
                    <td data-label="Replicas" className="px-4 py-3 text-xs tabular-nums">
                      {w.readyReplicas} / {p ? `${p.minReplicas}–${p.maxReplicas}` : '—'}
                    </td>
                    <td data-label="CPU Target" className="px-4 py-3 text-xs tabular-nums">{p?.targetCpuPercent != null ? `${p.targetCpuPercent}%` : '—'}</td>
                    <td data-label="DB Cap" className="px-4 py-3 text-xs tabular-nums">{p?.connectionsPerPod ? `${p.connectionsPerPod}/pod` : 'Off'}</td>
                    <td data-label="Action" className="px-4 py-3">
                      <button type="button" className="tp-button min-h-8 px-2.5 text-xs" onClick={() => { select(w.id); setViewMode('editor'); }}>
                        Edit
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!loading && current && viewMode === 'editor' && (
        <>
          <label className="block max-w-md text-xs font-medium text-slate-300">
            Deployment
            <select className={input} value={current.id} onChange={(e) => { setPresetOverride(null); select(e.target.value); }}>
              {appWorkloads.length > 0 && (
                <optgroup label="Application Services">
                  {appWorkloads.map((item) => {
                    const p = policyMap.get(item.id);
                    return (
                      <option value={item.id} key={item.id}>
                        {item.name} ({p ? `${p.mode.toLowerCase()} · ${p.minReplicas}–${p.maxReplicas}` : 'no policy'})
                      </option>
                    );
                  })}
                </optgroup>
              )}
              {sysWorkloads.length > 0 && (
                <optgroup label="Observability / System">
                  {sysWorkloads.map((item) => {
                    const p = policyMap.get(item.id);
                    return (
                      <option value={item.id} key={item.id}>
                        {item.name} ({p ? `${p.mode.toLowerCase()} · ${p.minReplicas}–${p.maxReplicas}` : 'no policy'})
                      </option>
                    );
                  })}
                </optgroup>
              )}
            </select>
          </label>
          {serverManaged && stored && <PolicyWindow key={current.id} saved={stored} />}
          {policies.data && (
            <PolicyEditor
              key={current.id}
              workload={current}
              initial={stored?.policy ?? defaultPolicy}
              exists={Boolean(stored)}
              presetOverride={presetOverride}
            />
          )}
        </>
      )}

      {!loading && !error && !current && (
        <EmptyState
          icon={<Scale size={20} />}
          title="No deployments discovered"
          description="Connect a cluster or deploy a workload to configure scaling policies."
        />
      )}
    </div>
  );
}
