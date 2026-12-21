import { preferences } from '../services/preferences';
import { useEffect, useId, useMemo, useState } from 'react';
import { csvCell } from '../services/csv';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Download,
  Eye,
  EyeOff,
  GripVertical,
  History,
  LayoutGrid,
  Maximize2,
  MemoryStick,
  Minimize2,
  Pause,
  Pin,
  Play,
  Rows3,
  ScanSearch,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquareKanban,
  Timer,
  Zap,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../services/api';
import { readMetricsStream } from '../services/metricsStream';
import type { ClusterMode, MetricsSnapshot, Workload, WorkloadMetrics } from '../types/api';
import { EmptyState, StatusBadge } from './ui';
import { PresetSwitcher, type SavedPreset } from './PresetSwitcher';

type ChartId = 'replicas' | 'cpu' | 'memory' | 'traffic';
interface OverviewPresetData {
  chartLayout: ChartLayoutMode;
  chartOrder: ChartId[];
  hiddenCharts: ChartId[];
  heroChartId: ChartId;
  hideEfficiency: boolean;
}

const OVERVIEW_PRESETS_KEY = 'tracepulse.overview.presets.v1';
const DEFAULT_CHART_ORDER: ChartId[] = ['replicas', 'cpu', 'memory', 'traffic'];

const OVERVIEW_BUILT_IN_PRESETS: SavedPreset<OverviewPresetData>[] = [
  {
    id: 'default-ops',
    name: 'Default Ops',
    builtIn: true,
    data: { chartLayout: 'grid', chartOrder: DEFAULT_CHART_ORDER, hiddenCharts: [], heroChartId: 'cpu', hideEfficiency: false },
  },
  {
    id: 'incident-triage',
    name: 'Incident Triage',
    builtIn: true,
    data: { chartLayout: 'focus', chartOrder: ['cpu', 'traffic', 'replicas', 'memory'], hiddenCharts: [], heroChartId: 'cpu', hideEfficiency: true },
  },
  {
    id: 'noc-wallboard',
    name: 'NOC Wallboard',
    builtIn: true,
    data: { chartLayout: 'dense', chartOrder: DEFAULT_CHART_ORDER, hiddenCharts: [], heroChartId: 'cpu', hideEfficiency: false },
  },
];

type NavTarget = 'workloads' | 'topology' | 'investigation' | 'incidents' | 'optimization' | 'websites' | 'simulation' | 'policies';
type TimeRange = '1m' | '15m' | '1h' | '6h' | '24h';
type CompareMode = 'off' | '30s' | '1h' | '24h';
type ChartLayoutMode = 'grid' | 'stack' | 'focus' | 'dense';

const CHART_LAYOUT_STORAGE_KEY = 'tracepulse-chart-layout';

function loadChartLayout(): ChartLayoutMode {
  const urlVal = new URLSearchParams(window.location.search).get('chartLayout');
  if (urlVal === 'grid' || urlVal === 'stack' || urlVal === 'focus' || urlVal === 'dense') return urlVal;
  try {
    const saved = preferences.getItem(CHART_LAYOUT_STORAGE_KEY);
    if (saved === 'grid' || saved === 'stack' || saved === 'focus' || saved === 'dense') return saved;
  } catch { /* ignore */ }
  return 'grid';
}

const TIME_RANGES: Array<{ value: TimeRange; label: string }> = [
  { value: '1m', label: 'Live 1m' },
  { value: '15m', label: '15m' },
  { value: '1h', label: '1h' },
  { value: '6h', label: '6h' },
  { value: '24h', label: '24h' },
];

const COMPARE_OPTIONS: Array<{ value: CompareMode; label: string }> = [
  { value: 'off', label: 'Compare: Off' },
  { value: '30s', label: 'vs. 30s ago' },
  { value: '1h', label: 'vs. 1h ago' },
  { value: '24h', label: 'vs. 24h ago' },
];

const SYNC_ID = 'tracepulse-overview-metrics';
const SOFT_MEMORY_CAP_MIB = 4096;
const THRESHOLD_STORAGE_KEY = 'tracepulse-chart-thresholds';
const COLLAPSE_STORAGE_KEY = 'tracepulse-overview-collapsed';

const num0 = Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const num1 = Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const num2 = Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const timeFmt = Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const colors = {
  traffic: '#38bdf8',
  cpu: 'var(--tp-accent)',
  desired: 'var(--tp-muted)',
  ready: 'var(--tp-signal)',
  latency: '#f59e0b',
  memory: '#14b8a6',
};

function summarize(snapshot: MetricsSnapshot, allowedIds?: Set<string>): WorkloadMetrics {
  const samples = snapshot.workloads
    .filter((row) => !allowedIds || allowedIds.has(row.workloadId))
    .map((row) => row.sample);
  const present = (key: keyof WorkloadMetrics) =>
    samples.map((sample) => sample[key]).filter((value): value is number => typeof value === 'number');
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const cpu = present('cpuPercent');
  const memory = present('memoryBytes');
  const traffic = present('requestsPerSecond');
  const latency = present('p95LatencyMs');
  return {
    timestamp: snapshot.timestamp,
    cpuPercent: cpu.length ? sum(cpu) / cpu.length : null,
    memoryBytes: memory.length ? sum(memory) : null,
    requestsPerSecond: traffic.length ? sum(traffic) : null,
    p95LatencyMs: latency.length ? Math.max(...latency) : null,
    desiredReplicas: sum(present('desiredReplicas')),
    readyReplicas: sum(present('readyReplicas')),
  };
}

function formatAxisTick(value: number, unit?: string): string {
  if (unit === ' MiB') return value >= 1024 ? `${num1.format(value / 1024)}G` : `${num0.format(value)}M`;
  if (unit === '%') return `${num0.format(value)}%`;
  return num0.format(value);
}

function formatDurationCompact(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return mins < 60 ? (rem ? `${mins}m ${rem}s` : `${mins}m`) : `${Math.floor(mins / 60)}h`;
}

function formatRelative(timestamp: string | number | null | undefined): string {
  if (!timestamp) return '—';
  const epoch = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  if (!Number.isFinite(epoch)) return '—';
  const seconds = Math.max(0, Math.floor((Date.now() - epoch) / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function computeDelta(current: number | null | undefined, prev: number | null | undefined, unit = ''): { label: string; tone: 'neutral' | 'success' | 'warning' } {
  if (current == null || prev == null) return { label: '—', tone: 'neutral' };
  const diff = current - prev;
  if (Math.abs(diff) < 0.05) return { label: 'Stable', tone: 'neutral' };
  const sign = diff > 0 ? '+' : '';
  return {
    label: `${sign}${num1.format(diff)}${unit}`,
    tone: diff > 0 && unit === '%' ? 'warning' : 'success',
  };
}

function loadThresholds(): Record<string, number> {
  try {
    const raw = preferences.getItem(THRESHOLD_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : { cpu: 80 };
  } catch {
    return { cpu: 80 };
  }
}

function loadCollapsed(): { kpis: boolean; efficiency: boolean } {
  try {
    const raw = preferences.getItem(COLLAPSE_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as { kpis: boolean; efficiency: boolean }) : { kpis: false, efficiency: false };
  } catch {
    return { kpis: false, efficiency: false };
  }
}

function deduplicateTicks(epochs: number[], maxTicks = 5): number[] {
  if (epochs.length <= 1) return epochs;
  const seen = new Set<string>();
  const unique: number[] = [];
  for (const e of epochs) {
    const formatted = timeFmt.format(e);
    if (!seen.has(formatted)) {
      seen.add(formatted);
      unique.push(e);
    }
  }
  if (unique.length <= maxTicks) return unique;
  const step = Math.ceil(unique.length / maxTicks);
  return unique.filter((_, i) => i % step === 0 || i === unique.length - 1);
}

interface EventMarker {
  epoch: number;
  label: string;
  color: string;
}

type DataKey = 'cpuPercent' | 'requestsPerSecond' | 'desiredReplicas' | 'readyReplicas' | 'memoryMiB' | 'latencyMs';
type Series = { key: DataKey; name: string; color: string };
type ChartPoint = WorkloadMetrics & {
  memoryMiB: number | null;
  latencyMs: number | null;
  epoch: number;
  baseline_cpuPercent?: number | null;
  baseline_memoryMiB?: number | null;
  baseline_requestsPerSecond?: number | null;
  baseline_latencyMs?: number | null;
  baseline_readyReplicas?: number | null;
};

function downloadCsv(title: string, data: ChartPoint[], series: Series[]) {
  const header = ['timestamp', ...series.map((s) => s.key)].join(',');
  const rows = data.map((row) => [row.timestamp, ...series.map((s) => row[s.key])].map(csvCell).join(','));
  const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tracepulse-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function UpdateAge({ lastReceivedAt, visible }: { lastReceivedAt: number | null; visible: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!visible) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [lastReceivedAt, visible]);
  if (lastReceivedAt == null) return <span>Awaiting stream</span>;
  const seconds = Math.max(0, Math.floor((now - lastReceivedAt) / 1000));
  return (
    <time className="tabular-nums" dateTime={new Date(lastReceivedAt).toISOString()}>Last update {seconds}s ago
      {seconds >= 30 ? ' · stream may be stale' : ''}
    </time>
  );
}

function Sparkline({ data, dataKey, color }: { data: ChartPoint[]; dataKey: DataKey; color: string }) {
  const gradId = useId();
  const hasValues = data.some((d) => d[dataKey] != null);
  if (!hasValues) return <div className="h-6 w-full rounded opacity-30" style={{ background: 'var(--tp-surface-elevated)' }} aria-hidden="true" />;
  return (
    <div className="my-0.5 h-6 w-full overflow-hidden rounded px-0.5" aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 2, right: 2, bottom: 2, left: 2 }}>
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.32} />
              <stop offset="100%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <Area type="monotone" dataKey={dataKey} stroke={color} strokeWidth={1.6} fill={`url(#${gradId})`} isAnimationActive={false} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function MetricPlot({
  title,
  data,
  series,
  unit,
  discrete = false,
  compare = 'off',
  threshold,
  thresholdLabel,
  onSaveThreshold,
  events = [],
  onInvestigate,
  expanded,
  onToggleExpand,
  onBrushZoom,
  isHero = false,
  onPinHero,
  className = '',
  compact = false,
}: {
  title: string;
  data: ChartPoint[];
  series: Series[];
  unit?: string;
  discrete?: boolean;
  compare?: CompareMode;
  threshold?: number;
  thresholdLabel?: string;
  onSaveThreshold?: (value: number | null) => void;
  events?: EventMarker[];
  onInvestigate?: () => void;
  expanded?: boolean;
  onToggleExpand?: () => void;
  onBrushZoom?: (start: number, end: number) => void;
  isHero?: boolean;
  onPinHero?: () => void;
  className?: string;
  compact?: boolean;
}) {
  const gradientId = useId();
  const [alertOpen, setAlertOpen] = useState(false);
  const [draftThreshold, setDraftThreshold] = useState(threshold != null ? String(threshold) : '');
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(() => new Set());
  const [brushStart, setBrushStart] = useState<number | null>(null);
  const [brushEnd, setBrushEnd] = useState<number | null>(null);

  useEffect(() => {
    setDraftThreshold(threshold != null ? String(threshold) : '');
  }, [threshold]);

  const visibleSeries = series.filter((s) => !hiddenKeys.has(s.key));
  const hasData = data.some((point) => visibleSeries.some(({ key }) => point[key] != null));
  const area = visibleSeries.length === 1 ? visibleSeries[0] : undefined;
  const ticks = useMemo(() => deduplicateTicks(data.map((d) => d.epoch)), [data]);

  function toggleSeries(key: string) {
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else if (series.length - next.size > 1) next.add(key);
      return next;
    });
  }

  return (
    <section
      className={`tp-panel tp-chart-card relative flex flex-col ${expanded ? 'md:col-span-2' : ''} ${className}`}
      style={{ minHeight: expanded ? '26rem' : isHero ? '22rem' : compact ? '14.5rem' : '19rem' }}
    >
      {/* Single-row title + action icons */}
      <div className="mb-1 flex items-center justify-between gap-2">
        <h2 className="truncate text-sm font-semibold text-white">{title}</h2>
        <div className="relative flex shrink-0 items-center gap-1">
          {onPinHero && (
            <button
              type="button"
              onClick={onPinHero}
              className="tp-icon-button h-7 w-7"
              title={isHero ? 'Pinned as hero chart' : 'Pin as hero chart'}
              aria-label={`Pin ${title} as hero`}
              style={isHero ? { color: 'var(--tp-accent)', borderColor: 'var(--tp-accent-border)' } : undefined}
            >
              <Pin size={12} aria-hidden="true" />
            </button>
          )}
          {onSaveThreshold && (
            <button
              type="button"
              onClick={() => setAlertOpen((o) => !o)}
              className="tp-icon-button h-7 w-7"
              title={threshold != null ? `Alert threshold: ${threshold}${unit ?? ''} (click to edit)` : 'Set alert threshold'}
              aria-label={`Set alert threshold for ${title}`}
              style={threshold != null ? { color: 'var(--tp-warning-text)', borderColor: 'var(--tp-warning-border)' } : undefined}
            >
              <Bell size={13} aria-hidden="true" />
            </button>
          )}
          {alertOpen && onSaveThreshold && (
            <div
              className="absolute right-0 top-9 z-20 w-56 space-y-2 rounded-lg border p-3 text-xs"
              style={{ borderColor: 'var(--tp-border-strong)', background: 'var(--tp-surface)', boxShadow: 'var(--tp-shadow-md)' }}
            >
              <p className="font-semibold text-white">Warning threshold{unit ? ` (${unit.trim()})` : ''}</p>
              <input
                type="number"
                step="any"
                value={draftThreshold}
                onChange={(e) => setDraftThreshold(e.target.value)}
                placeholder="e.g. 80"
                className="tp-input w-full rounded border px-2 py-1 text-xs"
                style={{ minBlockSize: '32px' }}
              />
              <div className="flex items-center justify-between gap-2">
                <button type="button" className="text-slate-400 hover:text-white" onClick={() => { onSaveThreshold(null); setAlertOpen(false); }}>Clear</button>
                <button
                  type="button"
                  className="tp-button tp-button-primary min-h-7 px-2.5 text-[11px]"
                  onClick={() => {
                    const parsed = Number(draftThreshold);
                    onSaveThreshold(Number.isFinite(parsed) && draftThreshold !== '' ? parsed : null);
                    setAlertOpen(false);
                  }}
                >
                  Save
                </button>
              </div>
            </div>
          )}
          {onInvestigate && (
            <button type="button" onClick={onInvestigate} className="tp-icon-button h-7 w-7" title="Open Root Cause Analysis" aria-label={`Investigate ${title}`}>
              <ScanSearch size={13} aria-hidden="true" />
            </button>
          )}
          <button type="button" disabled={!hasData} onClick={() => downloadCsv(title, data, series)} className="tp-icon-button h-7 w-7" title="Download CSV" aria-label={`Download ${title} CSV`}>
            <Download size={13} aria-hidden="true" />
          </button>
          {onToggleExpand && (
            <button type="button" onClick={onToggleExpand} className="tp-icon-button h-7 w-7" title={expanded ? 'Collapse chart' : 'Expand chart'} aria-label={expanded ? `Collapse ${title}` : `Expand ${title}`}>
              {expanded ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
            </button>
          )}
        </div>
      </div>

      {/* Interactive clickable legend underneath title for crisp alignment */}
      <div className="mb-2 flex min-h-5 flex-wrap items-center gap-2 text-[11px]">
        {series.map(({ key, name, color }) => {
          const hidden = hiddenKeys.has(key);
          return (
            <button
              key={key}
              type="button"
              onClick={() => toggleSeries(key)}
              aria-pressed={!hidden}
              className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 transition-opacity hover:opacity-100"
              style={{ opacity: hidden ? 0.35 : 0.9, textDecoration: hidden ? 'line-through' : 'none', color: 'var(--tp-muted)' }}
              title={`Toggle ${name}`}
            >
              <span className="tp-dot" style={{ color }} />
              {name}
            </button>
          );
        })}
        {compare !== 'off' && (
          <span className="inline-flex items-center gap-1.5 text-slate-400 opacity-75">
            <span className="inline-block h-0 w-3 border-t border-dashed" style={{ borderColor: 'var(--tp-muted)' }} />
            vs. {compare} ago
          </span>
        )}
      </div>

      {hasData ? (
        <div
          className="w-full min-w-0"
          style={{
            height: expanded ? '20rem' : isHero ? '17rem' : compact ? '11.5rem' : '14rem',
            cursor: onBrushZoom ? 'crosshair' : undefined,
          }}
        >
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={data}
              syncId={SYNC_ID}
              accessibilityLayer
              margin={{ top: 8, right: 16, bottom: 0, left: 0 }}
              onMouseDown={(state) => {
                if (onBrushZoom && typeof state?.activeLabel === 'number') {
                  setBrushStart(state.activeLabel);
                  setBrushEnd(state.activeLabel);
                }
              }}
              onMouseMove={(state) => {
                if (brushStart != null && typeof state?.activeLabel === 'number') {
                  setBrushEnd(state.activeLabel);
                }
              }}
              onMouseUp={() => {
                if (onBrushZoom && brushStart != null && brushEnd != null && brushStart !== brushEnd) {
                  onBrushZoom(Math.min(brushStart, brushEnd), Math.max(brushStart, brushEnd));
                }
                setBrushStart(null);
                setBrushEnd(null);
              }}
            >
              {area && (
                <defs>
                  <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={area.color} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={area.color} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
              )}
              <CartesianGrid stroke="var(--tp-border)" strokeDasharray="3 5" vertical={false} />
              <XAxis
                dataKey="epoch"
                type="number"
                domain={['dataMin', 'dataMax']}
                ticks={ticks}
                tickFormatter={(stamp) => timeFmt.format(Number(stamp))}
                tick={{ fill: 'var(--tp-muted)', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                width={56}
                allowDecimals={!discrete}
                tickFormatter={(v) => formatAxisTick(Number(v), unit)}
                tick={{ fill: 'var(--tp-muted)', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={{ stroke: 'var(--tp-accent)', strokeWidth: 1, strokeDasharray: '4 4' }}
                labelFormatter={(stamp) => timeFmt.format(Number(stamp))}
                formatter={(value) => (typeof value === 'number' ? `${num2.format(value)}${unit ?? ''}` : '—')}
                labelStyle={{ color: 'var(--tp-text)', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
                contentStyle={{
                  background: 'var(--tp-surface)',
                  border: '1px solid var(--tp-border-strong)',
                  borderRadius: 10,
                  boxShadow: 'var(--tp-shadow-md)',
                  color: 'var(--tp-text)',
                  fontSize: '0.78rem',
                  fontVariantNumeric: 'tabular-nums',
                }}
              />
              {threshold != null && (
                <ReferenceLine
                  y={threshold}
                  stroke="var(--tp-warning)"
                  strokeDasharray="4 4"
                  strokeOpacity={0.75}
                  label={{ value: thresholdLabel ?? `${threshold}${unit ?? ''}`, position: 'insideTopRight', fill: 'var(--tp-warning-text)', fontSize: 10 }}
                />
              )}
              {events.map((evt, idx) => (
                <ReferenceLine
                  key={`${evt.epoch}-${idx}`}
                  x={evt.epoch}
                  stroke={evt.color}
                  strokeDasharray="3 3"
                  strokeOpacity={0.65}
                  label={{ value: evt.label, position: 'top', fill: evt.color, fontSize: 9 }}
                />
              ))}
              {brushStart != null && brushEnd != null && brushStart !== brushEnd && (
                <ReferenceArea
                  x1={Math.min(brushStart, brushEnd)}
                  x2={Math.max(brushStart, brushEnd)}
                  fill="var(--tp-accent)"
                  fillOpacity={0.18}
                  stroke="var(--tp-accent)"
                  strokeOpacity={0.5}
                />
              )}
              {area ? (
                <Area
                  type="monotone"
                  dataKey={area.key}
                  name={area.name}
                  stroke={area.color}
                  fill={`url(#${gradientId})`}
                  strokeWidth={2}
                  dot={data.filter((point) => point[area.key] != null).length === 1}
                  isAnimationActive={false}
                />
              ) : (
                visibleSeries.map(({ key, name, color }) => (
                  <Line
                    key={key}
                    type={discrete ? 'stepAfter' : 'monotone'}
                    dataKey={key}
                    name={name}
                    stroke={color}
                    strokeWidth={2}
                    dot={data.length === 1}
                    isAnimationActive={false}
                  />
                ))
              )}
              {compare !== 'off' && visibleSeries[0] && (
                <Line
                  type="monotone"
                  dataKey={`baseline_${visibleSeries[0].key}`}
                  name={`${visibleSeries[0].name} (${compare} ago)`}
                  stroke="var(--tp-muted)"
                  strokeWidth={1.4}
                  strokeDasharray="4 4"
                  dot={false}
                  isAnimationActive={false}
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div
          className="tp-chart-empty w-full"
          style={{ height: expanded ? '20rem' : isHero ? '17rem' : compact ? '11.5rem' : '14rem' }}
        >
          <span>
            <Activity size={15} aria-hidden="true" />
            {data.length ? 'No readings reported yet' : 'Waiting for live samples'}
          </span>
        </div>
      )}
    </section>
  );
}

export default function MetricsView({
  clusterId,
  clusterMode,
  clusterLoading,
  namespaceFilter = '',
  workload,
  onBack,
  onViewWorkloads,
  onNavigate,
}: {
  clusterId: string;
  clusterMode?: ClusterMode;
  clusterLoading?: boolean;
  namespaceFilter?: string;
  workload?: Workload;
  onBack?: () => void;
  onViewWorkloads?: () => void;
  onNavigate?: (tab: NavTarget) => void;
}) {
  const [snapshots, setSnapshots] = useState<MetricsSnapshot[]>([]);
  const [connection, setConnection] = useState<'Connecting' | 'Live metrics' | 'Reconnecting' | 'Waiting for fresh data' | 'Paused'>('Connecting');
  const [deliveryDelayMs, setDeliveryDelayMs] = useState<number | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  const [streamPaused, setStreamPaused] = useState(false);
  const [reconnectTick, setReconnectTick] = useState(0);
  const [timeRange, setTimeRange] = useState<TimeRange>(() => {
    const p = new URLSearchParams(window.location.search).get('range');
    return (['1m', '15m', '1h', '6h', '24h'].includes(p ?? '') ? p : '15m') as TimeRange;
  });
  const [compare, setCompare] = useState<CompareMode>(() => {
    const c = new URLSearchParams(window.location.search).get('compare');
    return (['off', '30s', '1h', '24h'].includes(c ?? '') ? c : 'off') as CompareMode;
  });
  const [zoomDomain, setZoomDomain] = useState<[number, number] | null>(null);
  const [expandedChart, setExpandedChart] = useState<string | null>(null);
  const [chartLayout, setChartLayout] = useState<ChartLayoutMode>(() => loadChartLayout());
  const [heroChartId, setHeroChartId] = useState<ChartId>('cpu');
  const [chartOrder, setChartOrder] = useState<ChartId[]>(DEFAULT_CHART_ORDER);
  const [hiddenCharts, setHiddenCharts] = useState<ChartId[]>([]);
  const [customizing, setCustomizing] = useState(false);
  const [draggingChart, setDraggingChart] = useState<ChartId | null>(null);
  const [dragOverChart, setDragOverChart] = useState<ChartId | null>(null);
  const [activePresetId, setActivePresetId] = useState('default-ops');
  const [consumerMetric, setConsumerMetric] = useState<'cpu' | 'memory'>('cpu');
  const [lastReceivedAt, setLastReceivedAt] = useState<number | null>(null);
  const [thresholds, setThresholds] = useState<Record<string, number>>(() => loadThresholds());
  const [collapsed, setCollapsed] = useState<{ kpis: boolean; efficiency: boolean }>(() => loadCollapsed());
  const [briefingDismissed, setBriefingDismissed] = useState(false);

  // Sync key view parameters into URL for shareable views.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (clusterId) url.searchParams.set('cluster', clusterId);
    if (namespaceFilter) url.searchParams.set('ns', namespaceFilter);
    else url.searchParams.delete('ns');
    url.searchParams.set('range', timeRange);
    url.searchParams.set('chartLayout', chartLayout);
    if (compare !== 'off') url.searchParams.set('compare', compare);
    else url.searchParams.delete('compare');
    window.history.replaceState(null, '', url.toString());
    try { preferences.setItem(CHART_LAYOUT_STORAGE_KEY, chartLayout); } catch { /* ignore */ }
  }, [clusterId, namespaceFilter, timeRange, compare, chartLayout]);

  // Keyboard shortcuts: Space (pause/resume), R (refresh), 1-4 (time range).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === ' ') {
        e.preventDefault();
        setStreamPaused((p) => !p);
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        setReconnectTick((t) => t + 1);
      } else if (e.key === '1') setTimeRange('15m');
      else if (e.key === '2') setTimeRange('1h');
      else if (e.key === '3') setTimeRange('6h');
      else if (e.key === '4') setTimeRange('24h');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function toggleCollapse(key: 'kpis' | 'efficiency') {
    setCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try { preferences.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }

  function saveThreshold(key: string, val: number | null) {
    setThresholds((prev) => {
      const next = { ...prev };
      if (val == null) delete next[key];
      else next[key] = val;
      try { preferences.setItem(THRESHOLD_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }

  const workloadId = workload?.id;
  const history = useQuery({
    queryKey: ['metrics-history', workload?.id],
    queryFn: () => api.metricsHistory(workload!.id),
    enabled: Boolean(workload),
  });

  const incidentsQuery = useQuery({
    queryKey: ['incidents'],
    queryFn: api.listIncidents,
    enabled: Boolean(clusterId) && !workload,
    // DashboardPage refreshes the shared incidents query.
  });

  const workloadsQuery = useQuery({
    queryKey: ['workloads', clusterId, ''],
    queryFn: () => api.listWorkloads(clusterId),
    enabled: Boolean(clusterId) && !workload,
  });

  useEffect(() => {
    const onVisibilityChange = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  useEffect(() => {
    setSnapshots([]);
    setDeliveryDelayMs(null);
    setLastReceivedAt(null);
    setZoomDomain(null);
  }, [clusterId]);

  useEffect(() => {
    if (!visible || streamPaused) {
      setConnection('Paused');
      return;
    }
    setConnection('Connecting');
    if (!clusterId) return;
    const controller = new AbortController();
    let attempt: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout>;
    let watchdog: ReturnType<typeof setTimeout>;
    const silenceMs = clusterMode === 'AGENT' ? 35000 : 8000;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let pending: MetricsSnapshot[] = [];
    let pendingDelay: number | null = null;
    let receivedAt = 0;

    async function connect() {
      attempt = new AbortController();
      const resetWatchdog = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => attempt?.abort(), silenceMs);
      };
      resetWatchdog();
      try {
        await readMetricsStream(clusterId, attempt.signal, (snapshot) => {
          resetWatchdog();
          const sentAt = Date.parse(snapshot.timestamp);
          receivedAt = Date.now();
          const rows = workloadId ? snapshot.workloads.filter((row) => row.workloadId === workloadId) : snapshot.workloads;
          const sampleTimes = rows.map((row) => Date.parse(row.sample.timestamp)).filter(Number.isFinite);
          const latestSample = sampleTimes.length ? sampleTimes.reduce((latest, value) => Math.max(latest, value), -Infinity) : null;
          const stale = (workloadId != null && rows.length === 0) || (latestSample != null && receivedAt - latestSample > silenceMs);
          setConnection(stale ? 'Waiting for fresh data' : 'Live metrics');
          const delay = receivedAt - sentAt;
          pendingDelay = Number.isFinite(delay) && delay >= 0 ? delay : null;
          pending.push(workloadId ? { ...snapshot, workloads: rows } : snapshot);
          if (pending.length > 120) pending.shift();
          if (flushTimer === undefined) {
            flushTimer = setTimeout(() => {
              const batch = pending;
              pending = [];
              flushTimer = undefined;
              setSnapshots((previous) => [...previous, ...batch].slice(workloadId ? -3600 : -120));
              setDeliveryDelayMs(pendingDelay);
              setLastReceivedAt(receivedAt);
            }, 50);
          }
        });
      } catch {
        // Retry silently while status indicator updates.
      }
      clearTimeout(watchdog);
      if (!controller.signal.aborted) {
        setConnection('Reconnecting');
        retry = setTimeout(connect, 1000);
      }
    }

    void connect();
    return () => {
      clearTimeout(retry);
      clearTimeout(watchdog);
      if (flushTimer !== undefined) clearTimeout(flushTimer);
      controller.abort();
      attempt?.abort();
    };
  }, [clusterId, clusterMode, visible, streamPaused, workloadId, reconnectTick]);

  const allowedIds = useMemo(() => {
    if (!namespaceFilter || !workloadsQuery.data) return undefined;
    return new Set(workloadsQuery.data.filter((w) => w.namespace === namespaceFilter).map((w) => w.id));
  }, [namespaceFilter, workloadsQuery.data]);

  const rangeMs = { '1m': 60, '15m': 900, '1h': 3600, '6h': 21600, '24h': 86400 }[timeRange] * 1000;
  useEffect(() => setZoomDomain(null), [timeRange, namespaceFilter]);

  const allPoints: ChartPoint[] = useMemo(() => {
    const samples = workload
      ? [...(history.data ?? []), ...snapshots.flatMap((snapshot) =>
          snapshot.workloads.filter((row) => row.workloadId === workload.id).map((row) => row.sample))]
      : snapshots.map((snapshot) => summarize(snapshot, allowedIds));
    const offset = { off: 0, '30s': 30000, '1h': 3600000, '24h': 86400000 }[compare];
    const sorted = [...new Map(samples.map(point => [Date.parse(point.timestamp), point])).entries()]
      .filter(([epoch]) => Number.isFinite(epoch))
      .sort(([a], [b]) => a - b);
    const start = (sorted.at(-1)?.[0] ?? 0) - rangeMs;
    let prior = 0;
    return sorted.filter(([epoch]) => epoch >= start)
      .map(([epoch, point]) => {
        const target = epoch - offset;
        while (prior + 1 < sorted.length && sorted[prior + 1][0] <= target) prior++;
        const age = target - sorted[prior][0];
        const baseline = offset && age >= 0 && age <= 5000 ? sorted[prior][1] : undefined;
        const mem = point.memoryBytes == null ? null : point.memoryBytes / (1024 * 1024);
        const lat = point.p95LatencyMs == null ? null : point.p95LatencyMs;
        return {
          ...point,
          memoryMiB: mem,
          latencyMs: lat,
          epoch,
          baseline_cpuPercent: baseline?.cpuPercent ?? null,
          baseline_memoryMiB: baseline?.memoryBytes == null ? null : baseline.memoryBytes / (1024 * 1024),
          baseline_requestsPerSecond: baseline?.requestsPerSecond ?? null,
          baseline_latencyMs: baseline?.p95LatencyMs ?? null,
          baseline_readyReplicas: baseline?.readyReplicas ?? null,
        };
      });
  }, [workload, history.data, snapshots, allowedIds, compare, rangeMs]);

  const points = useMemo(() => {
    if (!zoomDomain) return allPoints;
    const filtered = allPoints.filter((p) => p.epoch >= zoomDomain[0] && p.epoch <= zoomDomain[1]);
    return filtered.length >= 2 ? filtered : allPoints;
  }, [allPoints, zoomDomain]);

  const bufferDurationSec = useMemo(() => {
    if (allPoints.length < 2) return 0;
    return Math.max(0, Math.round((allPoints[allPoints.length - 1].epoch - allPoints[0].epoch) / 1000));
  }, [allPoints]);

  const eventMarkers: EventMarker[] = useMemo(() => {
    const list: EventMarker[] = [];
    for (let i = 1; i < points.length; i++) {
      if (points[i].desiredReplicas !== points[i - 1].desiredReplicas) {
        list.push({ epoch: points[i].epoch, label: `Scale ${points[i].desiredReplicas}`, color: 'var(--tp-accent)' });
      }
    }
    return list.slice(-4);
  }, [points]);

  const latest = allPoints.at(-1);
  const previous = allPoints.length > 1 ? allPoints[Math.max(0, allPoints.length - 6)] : undefined;
  const collectionDurationMs = snapshots.at(-1)?.collectionDurationMs;

  const activeIncidents = useMemo(
    () => (incidentsQuery.data ?? []).filter((i) => i.clusterId === clusterId && !i.resolvedAt),
    [incidentsQuery.data, clusterId],
  );

  const hasAnomaly = activeIncidents.length > 0 || (latest?.cpuPercent != null && latest.cpuPercent >= (thresholds.cpu ?? 80));

  const topConsumers = useMemo(() => {
    const latestSnapshot = snapshots.at(-1);
    const catalog = new Map((workloadsQuery.data ?? []).map((w) => [w.id, w]));
    if (!latestSnapshot) return [];
    return latestSnapshot.workloads
      .filter((row) => !allowedIds || allowedIds.has(row.workloadId))
      .filter(({ sample }) => consumerMetric === "cpu" ? sample.cpuPercent != null : sample.memoryBytes != null)
      .map((row) => {
        const meta = catalog.get(row.workloadId);
        return {
          id: row.workloadId,
          name: meta?.name ?? row.workloadId.split('/').at(-1) ?? row.workloadId,
          namespace: meta?.namespace ?? '',
          cpu: row.sample.cpuPercent ?? 0,
          memMiB: row.sample.memoryBytes != null ? row.sample.memoryBytes / (1024 * 1024) : 0,
          ready: row.sample.readyReplicas,
          desired: row.sample.desiredReplicas,
        };
      })
      .sort((a, b) => (consumerMetric === 'cpu' ? b.cpu - a.cpu : b.memMiB - a.memMiB))
      .slice(0, 5);
  }, [snapshots, workloadsQuery.data, consumerMetric, allowedIds]);

  const maxConsumerValue = useMemo(() => {
    if (!topConsumers.length) return 1;
    return Math.max(1, ...topConsumers.map((c) => (consumerMetric === 'cpu' ? c.cpu : c.memMiB)));
  }, [topConsumers, consumerMetric]);

  const totalPods = latest?.readyReplicas ?? 0;

  const cards: Array<{
    label: string;
    reading: string | null;
    icon: typeof Boxes;
    color: string;
    detail: string;
    delta: { label: string; tone: 'neutral' | 'success' | 'warning' };
    sparkKey: DataKey;
    progress?: number;
    target?: NavTarget;
    helper?: { text: string; target: NavTarget };
  }> = [
    {
      label: 'Replicas',
      reading: latest ? `${num0.format(latest.readyReplicas)} / ${num0.format(latest.desiredReplicas)}` : null,
      icon: Boxes,
      color: colors.ready,
      detail: 'Ready / desired',
      delta: latest && latest.readyReplicas === latest.desiredReplicas ? { label: 'Healthy', tone: 'success' } : { label: 'Scaling', tone: 'warning' },
      sparkKey: 'readyReplicas',
      progress: latest && latest.desiredReplicas > 0 ? Math.min(100, (latest.readyReplicas / latest.desiredReplicas) * 100) : 0,
      target: 'workloads',
    },
    {
      label: 'Avg CPU',
      reading: latest?.cpuPercent != null ? `${num1.format(latest.cpuPercent)}%` : null,
      icon: Cpu,
      color: colors.cpu,
      detail: 'Active replicas',
      delta: computeDelta(latest?.cpuPercent, previous?.cpuPercent, '%'),
      sparkKey: 'cpuPercent',
      progress: latest?.cpuPercent != null ? Math.min(100, latest.cpuPercent) : 0,
      target: 'optimization',
    },
    {
      label: 'Memory',
      reading: latest?.memoryMiB != null ? `${num1.format(latest.memoryMiB)} MiB` : null,
      icon: MemoryStick,
      color: colors.memory,
      detail: latest?.memoryMiB != null ? `${num1.format(latest.memoryMiB)}M / 4.0G ref` : 'Working set',
      delta: computeDelta(latest?.memoryMiB, previous?.memoryMiB, 'M'),
      sparkKey: 'memoryMiB',
      progress: latest?.memoryMiB != null ? Math.min(100, (latest.memoryMiB / SOFT_MEMORY_CAP_MIB) * 100) : 0,
      target: 'optimization',
    },
    {
      label: 'Req rate',
      reading: latest?.requestsPerSecond != null ? `${num1.format(latest.requestsPerSecond)}/s` : null,
      icon: Activity,
      color: colors.traffic,
      detail: 'Requests per second',
      delta: computeDelta(latest?.requestsPerSecond, previous?.requestsPerSecond),
      sparkKey: 'requestsPerSecond',
      target: 'topology',
      helper: latest?.requestsPerSecond === 0 || latest?.requestsPerSecond == null ? { text: 'Inspect topology →', target: 'topology' } : undefined,
    },
    {
      label: 'p95 latency',
      reading: latest?.latencyMs != null ? `${num1.format(latest.latencyMs)} ms` : null,
      icon: Timer,
      color: colors.latency,
      detail: 'Highest workload p95',
      delta: computeDelta(latest?.latencyMs, previous?.latencyMs, ' ms'),
      sparkKey: 'latencyMs',
      target: 'topology',
      helper: latest?.latencyMs == null ? { text: 'Configure ingress →', target: 'websites' } : undefined,
    },
  ];

  const isLive = connection === 'Live metrics';
  const incidentsKnown = incidentsQuery.isSuccess && Boolean(clusterId);

  return (
    <div className="space-y-4">
      {/* Compact Header with Golden Signal SLO Pill & Compare Dropdown */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          {onBack && (
            <button type="button" className="tp-back mb-1" onClick={onBack}>
              <ArrowLeft size={15} aria-hidden="true" /> Back
            </button>
          )}
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-white">
              {workload ? 'Workload metrics' : 'Cluster overview'}
            </h1>
            <StatusBadge dot tone={!incidentsKnown ? 'neutral' : activeIncidents.length ? 'warning' : 'success'}>
              <ShieldCheck size={12} aria-hidden="true" />
              {incidentsKnown ? activeIncidents.length + ' open database incidents' : 'Incident status unavailable'}
            </StatusBadge>
          </div>
        </div>

        {clusterId && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Compare period"
              className="tp-input rounded-lg border px-2 py-1 text-xs"
              style={{ minBlockSize: '36px' }}
              value={compare}
              onChange={(e) => setCompare(e.target.value as CompareMode)}
            >
              {COMPARE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>

            <select
              aria-label="Time range"
              className="tp-input rounded-lg border px-2.5 py-1 text-xs"
              style={{ minBlockSize: '36px' }}
              value={timeRange}
              onChange={(e) => setTimeRange(e.target.value as TimeRange)}
            >
              {TIME_RANGES.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </select>

            <button type="button" className="tp-button min-h-9 px-3 text-xs" onClick={() => setStreamPaused((p) => !p)} aria-pressed={streamPaused} title="Pause/Resume (Space)">
              {streamPaused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
              {streamPaused ? 'Resume' : 'Pause'}
            </button>

            {onViewWorkloads && (
              <button type="button" className="tp-button tp-button-primary min-h-9 px-3 text-xs" onClick={onViewWorkloads}>
                View workloads <ArrowRight size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Slim Telemetry Status Strip */}
      {clusterId && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs text-slate-400"
          style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface)' }}
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span role="status" className="inline-flex items-center gap-1.5 font-medium" data-live={isLive} style={{ color: isLive ? 'var(--tp-signal-text)' : 'var(--tp-warning-text)' }}>
              <span className="tp-dot" aria-hidden="true" />
              {connection}
            </span>
            {isLive && deliveryDelayMs != null && <span className="tabular-nums">Delay ~{num0.format(deliveryDelayMs)} ms</span>}
            {isLive && collectionDurationMs != null && <span className="tabular-nums">Collection {num0.format(collectionDurationMs)} ms</span>}
            <UpdateAge lastReceivedAt={lastReceivedAt} visible={visible && !streamPaused} />
          </div>
          <span className="hidden text-[11px] opacity-70 sm:inline">Space: pause · R: refresh · 1–4: window</span>
        </div>
      )}

      {/* AI Health Briefing & Anomaly Strip */}
      {clusterId && !workload && !briefingDismissed && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
          style={{
            borderColor: hasAnomaly ? 'var(--tp-warning-border)' : 'var(--tp-signal-border)',
            background: hasAnomaly ? 'var(--tp-warning-soft)' : 'var(--tp-signal-soft)',
            color: hasAnomaly ? 'var(--tp-warning-text)' : 'var(--tp-signal-text)',
          }}
        >
          <div className="flex items-center gap-2">
            {hasAnomaly ? <AlertTriangle size={14} aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
            <span>
              {hasAnomaly
                ? `Attention: ${activeIncidents.length > 0 ? `${activeIncidents.length} active database incident(s)` : 'CPU crossed warning threshold'}.`
                : `Last sample: ${latest ? totalPods : '—'} ready replicas · CPU ${latest?.cpuPercent == null ? "unavailable" : "below warning threshold"}`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {hasAnomaly && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('investigation')}
                className="font-semibold underline hover:opacity-80"
              >
                Diagnose in Root Cause Analysis →
              </button>
            )}
            <button type="button" onClick={() => setBriefingDismissed(true)} className="opacity-70 hover:opacity-100" aria-label="Dismiss briefing">
              ×
            </button>
          </div>
        </div>
      )}

      {!clusterId && (
        <EmptyState icon={<Activity size={20} />} title={clusterLoading ? 'Loading clusters…' : 'No cluster selected'} description="Connect or select a cluster to view live metrics and operational health." />
      )}

      {history.error && <p role="alert" className="text-sm text-rose-300">{history.error.message}</p>}

      {clusterId && (
        <>
          {/* Collapsible Latest Readings (KPI Cards) */}
          <section aria-labelledby="metrics-readings-title" className="space-y-2">
            <button
              type="button"
              onClick={() => toggleCollapse('kpis')}
              className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400 hover:text-white"
            >
              {collapsed.kpis ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
              <span id="metrics-readings-title">Latest readings</span>
            </button>
            {!collapsed.kpis && (
              <div className="tp-stats">
                {cards.map(({ label, reading, icon: Icon, color, detail, delta, sparkKey, progress, target, helper }) => (
                  <button
                    type="button"
                    key={label}
                    onClick={() => target && onNavigate?.(target)}
                    className="tp-panel tp-metric-card group flex flex-col justify-between gap-2 text-left transition-all hover:-translate-y-0.5 hover:border-[var(--tp-accent-border)]"
                  >
                    <div className="flex w-full min-w-0 items-center justify-between gap-1.5">
                      <span className="tp-metric-label min-w-0 flex-1 whitespace-nowrap">
                        <span className="tp-stat-icon h-7 w-7 shrink-0 rounded-md" style={{ color }}>
                          <Icon size={14} aria-hidden="true" />
                        </span>
                        <span className="font-semibold">{label}</span>
                      </span>
                      {delta.label !== '—' && (
                        <span className="tp-badge shrink-0 px-1.5 py-0.5 text-[10px]" data-tone={delta.tone === 'warning' ? 'warning' : delta.tone === 'success' ? 'success' : 'neutral'}>
                          {delta.label}
                        </span>
                      )}
                    </div>

                    <p className="tp-metric-value whitespace-nowrap">{reading ?? '—'}</p>

                    <Sparkline data={points} dataKey={sparkKey} color={color} />

                    {progress != null ? (
                      <div className="w-full space-y-1">
                        <div className="h-[3px] w-full overflow-hidden rounded-full" style={{ background: 'var(--tp-surface-elevated)' }}>
                          <div className="h-full rounded-full transition-all duration-300" style={{ width: `${Math.max(0, Math.min(100, progress))}%`, backgroundColor: color }} />
                        </div>
                        <p className="truncate text-[11px] text-slate-400">{detail}</p>
                      </div>
                    ) : (
                      <p className="truncate text-[11px] text-slate-400">
                        {helper ? <span style={{ color: 'var(--tp-accent-text)' }}>{helper.text}</span> : detail}
                      </p>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Collapsible Cluster Efficiency & Capacity Strip */}
          {!workload && latest && (
            <section aria-label="Cluster efficiency" className="space-y-1.5">
              <div className="tp-panel flex flex-wrap items-center justify-between gap-3 px-4 py-2 text-xs">
                <button
                  type="button"
                  onClick={() => toggleCollapse('efficiency')}
                  className="inline-flex items-center gap-1.5 font-semibold text-white"
                >
                  {collapsed.efficiency ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                  Cluster efficiency
                </button>
                {!collapsed.efficiency && (
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-1 tabular-nums text-slate-400">
                    <span>CPU used: <strong className="text-white">{latest.cpuPercent != null ? `${num1.format(latest.cpuPercent)}%` : '—'}</strong></span>
                    <span>Memory used: <strong className="text-white">{latest.memoryMiB != null ? `${num1.format(latest.memoryMiB)} MiB` : '—'}</strong> / 4.0 GiB ref</span>
                    <span>Idle headroom: <strong style={{ color: 'var(--tp-signal-text)' }}>{latest.cpuPercent != null ? `${num1.format(Math.max(0, 100 - latest.cpuPercent))}%` : '—'}</strong></span>
                  </div>
                )}
                {onNavigate && (
                  <button type="button" onClick={() => onNavigate('optimization')} className="font-medium hover:underline" style={{ color: 'var(--tp-accent-text)' }}>
                    Optimize resources →
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Synchronized Chart Grid with 4 Predefined Layouts */}
          <section aria-labelledby="metrics-trends-title">
            <div className="tp-section-heading mb-2 items-center">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="metrics-trends-title">Metric trends</h2>
                {namespaceFilter && <StatusBadge tone="primary">{namespaceFilter}</StatusBadge>}
                {bufferDurationSec > 0 && bufferDurationSec * 1000 < rangeMs && (
                  <StatusBadge tone="neutral">Available · {formatDurationCompact(bufferDurationSec)} / {timeRange}</StatusBadge>
                )}
                {compare !== 'off' && !allPoints.some(point => point.baseline_readyReplicas != null) && (
                  <span role="status">No retained samples from {compare} ago.</span>
                )}
                {zoomDomain && (
                  <button type="button" onClick={() => setZoomDomain(null)} className="tp-button tp-button-primary min-h-6 px-2 text-[11px]">
                    Reset zoom
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <PresetSwitcher<OverviewPresetData>
                  storageKey={OVERVIEW_PRESETS_KEY}
                  builtIns={OVERVIEW_BUILT_IN_PRESETS}
                  activeId={activePresetId}
                  dirty={customizing}
                  getCurrentData={() => ({
                    chartLayout,
                    chartOrder,
                    hiddenCharts,
                    heroChartId,
                    hideEfficiency: collapsed.efficiency,
                  })}
                  onApply={(preset) => {
                    setActivePresetId(preset.id);
                    setChartLayout(preset.data.chartLayout);
                    setChartOrder(preset.data.chartOrder?.length ? preset.data.chartOrder : DEFAULT_CHART_ORDER);
                    setHiddenCharts(preset.data.hiddenCharts ?? []);
                    setHeroChartId(preset.data.heroChartId ?? 'cpu');
                    setCollapsed((prev) => ({ ...prev, efficiency: Boolean(preset.data.hideEfficiency) }));
                  }}
                />
                <button
                  type="button"
                  aria-pressed={customizing}
                  onClick={() => setCustomizing((v) => !v)}
                  className={`tp-button min-h-9 gap-1.5 px-2.5 text-xs ${customizing ? 'tp-button-primary' : ''}`}
                  title="Reorder or hide dashboard panels"
                >
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  {customizing ? 'Done' : 'Customize'}
                </button>
                <div className="tp-topo-segmented" role="group" aria-label="Chart layout">
                  {([
                    { id: 'grid', label: 'Balanced 2×2', icon: LayoutGrid },
                    { id: 'stack', label: 'Wide Forensics', icon: Rows3 },
                    { id: 'focus', label: 'Focus Hero', icon: SquareKanban },
                    { id: 'dense', label: 'Dense Wallboard', icon: Activity },
                  ] as const).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      title={label}
                      aria-label={label}
                      aria-pressed={chartLayout === id}
                      onClick={() => { setExpandedChart(null); setChartLayout(id); }}
                    >
                      <Icon size={13} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {customizing && (
              <div
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                style={{ borderColor: 'var(--tp-accent-border)', background: 'var(--tp-accent-soft)', color: 'var(--tp-accent-text)' }}
              >
                <span>Editing layout · Drag any chart handle to reorder, or toggle eye icons to hide panels.</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="tp-button min-h-7 px-2.5 text-[11px]"
                    onClick={() => {
                      setChartOrder(DEFAULT_CHART_ORDER);
                      setHiddenCharts([]);
                      setHeroChartId('cpu');
                    }}
                  >
                    Reset to default
                  </button>
                  <button type="button" className="tp-button tp-button-primary min-h-7 px-2.5 text-[11px]" onClick={() => setCustomizing(false)}>
                    Done
                  </button>
                </div>
              </div>
            )}

            {(() => {
              const chartDefs: Array<{
                id: ChartId;
                title: string;
                unit?: string;
                discrete?: boolean;
                thresholdKey: string;
                thresholdLabel?: string;
                investigate: NavTarget;
                series: Series[];
              }> = [
                {
                  id: 'replicas',
                  title: 'Replicas',
                  discrete: true,
                  thresholdKey: 'replicas',
                  thresholdLabel: thresholds.replicas != null ? `${thresholds.replicas} warn` : undefined,
                  investigate: 'investigation',
                  series: [
                    { key: 'desiredReplicas', name: 'Desired', color: colors.desired },
                    { key: 'readyReplicas', name: 'Ready (actual)', color: colors.ready },
                  ],
                },
                {
                  id: 'cpu',
                  title: 'CPU utilization',
                  unit: '%',
                  thresholdKey: 'cpu',
                  thresholdLabel: thresholds.cpu != null ? `${thresholds.cpu}% warn` : undefined,
                  investigate: 'investigation',
                  series: [{ key: 'cpuPercent', name: 'CPU %', color: colors.cpu }],
                },
                {
                  id: 'memory',
                  title: 'Memory working set',
                  unit: ' MiB',
                  thresholdKey: 'memory',
                  thresholdLabel: thresholds.memory != null ? `${thresholds.memory}M warn` : undefined,
                  investigate: 'investigation',
                  series: [{ key: 'memoryMiB', name: 'Memory', color: colors.memory }],
                },
                {
                  id: 'traffic',
                  title: 'Traffic & p95 latency',
                  thresholdKey: 'traffic',
                  thresholdLabel: thresholds.traffic != null ? `${thresholds.traffic} warn` : undefined,
                  investigate: 'topology',
                  series: [
                    { key: 'requestsPerSecond', name: 'req/s', color: colors.traffic },
                    { key: 'latencyMs', name: 'p95 (ms)', color: colors.latency },
                  ],
                },
              ];

              const byOrder = chartOrder
                .map((id) => chartDefs.find((c) => c.id === id))
                .filter((c): c is (typeof chartDefs)[number] => Boolean(c));
              for (const c of chartDefs) {
                if (!byOrder.some((x) => x.id === c.id)) byOrder.push(c);
              }

              const visibleDefs = customizing ? byOrder : byOrder.filter((c) => !hiddenCharts.includes(c.id));
              const ordered = chartLayout === 'focus'
                ? [...visibleDefs.filter((c) => c.id === heroChartId), ...visibleDefs.filter((c) => c.id !== heroChartId)]
                : visibleDefs;

              function handleDrop(targetId: ChartId) {
                if (!draggingChart || draggingChart === targetId) {
                  setDraggingChart(null);
                  setDragOverChart(null);
                  return;
                }
                const next = chartOrder.filter((id) => id !== draggingChart);
                const idx = next.indexOf(targetId);
                next.splice(idx >= 0 ? idx : next.length, 0, draggingChart);
                setChartOrder(next);
                if (chartLayout === 'focus' && targetId === heroChartId) {
                  setHeroChartId(draggingChart);
                }
                setDraggingChart(null);
                setDragOverChart(null);
              }

              const containerClass =
                chartLayout === 'stack'
                  ? 'grid grid-cols-1 gap-3.5'
                  : chartLayout === 'focus'
                    ? 'grid grid-cols-1 gap-3.5 lg:grid-cols-3'
                    : chartLayout === 'dense'
                      ? 'grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-4'
                      : 'grid grid-cols-1 gap-3.5 md:grid-cols-2';

              return (
                <div className={containerClass}>
                  {ordered.map((def, idx) => {
                    const isHero = chartLayout === 'focus' && idx === 0;
                    const compact = chartLayout === 'dense' || (chartLayout === 'focus' && idx > 0);
                    const isHidden = hiddenCharts.includes(def.id);
                    return (
                      <div
                        key={def.id}
                        draggable={customizing}
                        onDragStart={() => setDraggingChart(def.id)}
                        onDragOver={(e) => {
                          if (!customizing) return;
                          e.preventDefault();
                          setDragOverChart(def.id);
                        }}
                        onDragLeave={() => setDragOverChart(null)}
                        onDrop={(e) => {
                          if (!customizing) return;
                          e.preventDefault();
                          handleDrop(def.id);
                        }}
                        onDragEnd={() => { setDraggingChart(null); setDragOverChart(null); }}
                        className={`relative transition-all duration-200 ${isHero ? 'lg:col-span-3' : ''} ${isHidden ? 'opacity-45' : ''} ${draggingChart === def.id ? 'opacity-60' : ''}`}
                        style={
                          dragOverChart === def.id && draggingChart !== def.id
                            ? { outline: '2px dashed var(--tp-accent)', outlineOffset: '3px', borderRadius: '0.875rem' }
                            : undefined
                        }
                      >
                        {customizing && (
                          <div className="mb-1 flex items-center justify-between gap-2 px-1 text-[11px]">
                            <span className="inline-flex cursor-grab items-center gap-1 text-slate-400 active:cursor-grabbing">
                              <GripVertical size={13} aria-hidden="true" />
                              Drag {def.title}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setHiddenCharts((prev) =>
                                  prev.includes(def.id) ? prev.filter((id) => id !== def.id) : [...prev, def.id],
                                )
                              }
                              className="inline-flex items-center gap-1 text-slate-400 hover:text-white"
                            >
                              {isHidden ? <Eye size={12} /> : <EyeOff size={12} />}
                              {isHidden ? 'Show' : 'Hide'}
                            </button>
                          </div>
                        )}
                        <MetricPlot
                          title={def.title}
                          data={points}
                          unit={def.unit}
                          discrete={def.discrete}
                          compare={compare}
                          events={eventMarkers}
                          threshold={thresholds[def.thresholdKey]}
                          thresholdLabel={def.thresholdLabel}
                          onSaveThreshold={(v) => saveThreshold(def.thresholdKey, v)}
                          onBrushZoom={customizing ? undefined : (s, e) => setZoomDomain([s, e])}
                          expanded={expandedChart === def.id}
                          onToggleExpand={() => setExpandedChart((c) => (c === def.id ? null : def.id))}
                          onInvestigate={onNavigate ? () => onNavigate(def.investigate) : undefined}
                          series={def.series}
                          isHero={isHero}
                          compact={compact}
                          onPinHero={chartLayout === 'focus' ? () => setHeroChartId(def.id) : undefined}
                        />
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </section>

          {/* Operational Intelligence & Ecosystem Panels */}
          {!workload && (
            <section aria-label="Operational intelligence" className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
              {/* Top Resource Consumers */}
              <div className="tp-panel space-y-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-white">Top resource consumers</h2>
                  <div className="tp-topo-segmented" role="group" aria-label="Resource sort">
                    <button type="button" aria-pressed={consumerMetric === 'cpu'} onClick={() => setConsumerMetric('cpu')}>CPU</button>
                    <button type="button" aria-pressed={consumerMetric === 'memory'} onClick={() => setConsumerMetric('memory')}>Memory</button>
                  </div>
                </div>
                {topConsumers.length ? (
                  <ul className="space-y-2">
                    {topConsumers.map((item) => {
                      const val = consumerMetric === 'cpu' ? item.cpu : item.memMiB;
                      const pct = Math.min(100, (val / maxConsumerValue) * 100);
                      const healthy = item.ready >= item.desired;
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => onNavigate?.('workloads')}
                            className="w-full space-y-1.5 rounded-lg border p-2.5 text-left transition-colors hover:border-[var(--tp-accent-border)]"
                            style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="flex min-w-0 items-center gap-2">
                                <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: healthy ? 'var(--tp-signal)' : 'var(--tp-warning)' }} />
                                <strong className="truncate font-medium text-white">{item.name}</strong>
                              </span>
                              <span className="shrink-0 font-semibold tabular-nums text-white">
                                {consumerMetric === 'cpu' ? `${num1.format(item.cpu)}%` : `${num1.format(item.memMiB)} MiB`}
                              </span>
                            </div>
                            <div className="h-[3px] w-full overflow-hidden rounded-full" style={{ background: 'var(--tp-surface-elevated)' }}>
                              <div className="h-full rounded-full transition-all duration-300" style={{ width: `${pct}%`, backgroundColor: consumerMetric === 'cpu' ? colors.cpu : colors.memory }} />
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="py-6 text-center text-xs text-slate-400">Waiting for workload samples from the live stream…</p>
                )}
              </div>

              {/* Cluster Nodes Health Matrix */}
              <div className="tp-panel space-y-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Server size={14} style={{ color: 'var(--tp-accent)' }} aria-hidden="true" />
                    Workload resources
                  </h2>

                </div>
                <div className="space-y-2.5">
                  <div className="space-y-1.5 rounded-lg border p-3 text-xs" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-white">Last sample</span>
                      <span className="tabular-nums text-slate-400">{latest ? num0.format(totalPods) : '—'} ready replicas</span>
                    </div>
                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <div>
                        <p className="mb-1 flex justify-between text-[11px] text-slate-400">
                          <span>CPU</span>
                          <span className="tabular-nums text-white">{latest?.cpuPercent != null ? `${num1.format(latest.cpuPercent)}%` : '—'}</span>
                        </p>
                        <div className="h-[3px] overflow-hidden rounded-full" style={{ background: 'var(--tp-surface-elevated)' }}>
                          <div className="h-full rounded-full" style={{ width: `${Math.min(100, latest?.cpuPercent ?? 0)}%`, backgroundColor: colors.cpu }} />
                        </div>
                      </div>
                      <div>
                        <p className="mb-1 flex justify-between text-[11px] text-slate-400">
                          <span>Memory</span>
                          <span className="tabular-nums text-white">{latest?.memoryMiB != null ? `${num0.format(latest.memoryMiB)}M` : '—'}</span>
                        </p>
                        <div className="h-[3px] overflow-hidden rounded-full" style={{ background: 'var(--tp-surface-elevated)' }}>
                          <div className="h-full rounded-full" style={{ width: `${Math.min(100, ((latest?.memoryMiB ?? 0) / SOFT_MEMORY_CAP_MIB) * 100)}%`, backgroundColor: colors.memory }} />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Active Automations & Self-Healing Pulse */}
              <div className="tp-panel space-y-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Zap size={14} style={{ color: 'var(--tp-accent)' }} aria-hidden="true" />
                    Workload inventory
                  </h2>
                  {onNavigate && (
                    <button type="button" className="inline-flex items-center gap-1 text-xs font-medium" style={{ color: 'var(--tp-accent-text)' }} onClick={() => onNavigate('simulation')}>
                      <History size={12} aria-hidden="true" />
                      Time Machine →
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-lg border p-3" style={{ borderColor: 'var(--tp-border)' }}>
                    <p className="text-slate-400">Registered</p>
                    <p className="mt-1 text-lg font-bold">{workloadsQuery.data?.length ?? '—'}</p>
                  </div>
                  <div className="rounded-lg border p-3" style={{ borderColor: 'var(--tp-border)' }}>
                    <p className="text-slate-400">Below desired replicas</p>
                    <p className="mt-1 text-lg font-bold">{workloadsQuery.data?.filter(w => w.readyReplicas < w.desiredReplicas).length ?? '—'}</p>
                  </div>
                </div>
              </div>

              {/* Recent Cluster Activity & Health */}
              <div className="tp-panel space-y-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-white">Recent cluster activity &amp; health</h2>
                  {onNavigate && (
                    <button type="button" className="text-xs font-medium" style={{ color: 'var(--tp-accent-text)' }} onClick={() => onNavigate('incidents')}>
                      View incidents →
                    </button>
                  )}
                </div>
                {activeIncidents.length > 0 ? (
                  <ul className="space-y-2">
                    {activeIncidents.slice(0, 4).map((incident) => (
                      <li
                        key={incident.id}
                        className="flex items-start justify-between gap-3 rounded-lg border p-2.5 text-xs"
                        style={{ borderColor: 'var(--tp-warning-border)', background: 'var(--tp-warning-soft)' }}
                      >
                        <div className="flex min-w-0 items-start gap-2">
                          <AlertTriangle size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--tp-warning-text)' }} aria-hidden="true" />
                          <div className="min-w-0">
                            <p className="font-semibold text-white">{incident.summary}</p>
                            <p className="mt-0.5 text-slate-400">{incident.ruleCode} · {incident.databaseTarget || 'default'}</p>
                          </div>
                        </div>
                        <span className="shrink-0 tabular-nums text-slate-400">{formatRelative(incident.lastSeenAt)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed py-6 text-center" style={{ borderColor: 'var(--tp-border-strong)' }}>
                    <CheckCircle2 size={20} style={{ color: 'var(--tp-signal)' }} aria-hidden="true" />
                    <p className="text-sm font-semibold text-white">{incidentsQuery.isError ? 'Incident status unavailable' : incidentsQuery.isPending ? 'Loading incidents…' : 'No active incidents reported'}</p>

                  </div>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
