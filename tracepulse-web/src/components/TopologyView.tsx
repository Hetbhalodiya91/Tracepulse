import { averageCpu } from '../services/resourceDisplay';
import { preferences } from '../services/preferences';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Bell,
  Boxes,
  Check,
  Cloud,
  Database,
  Download,
  Flame,
  GitBranch,
  Globe2,
  Grid,
  Link2,
  Lock,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Network,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Square,
  Table2,
  Unlock,
  X,
  Zap,
} from 'lucide-react';
import { getTopology, type TopologyEdge, type TopologyNode } from '../services/intelligence';
import { api } from '../services/api';
import { useLiveHistory } from '../services/useLiveHistory';
import type { Workload } from '../types/api';
import { EmptyState, PanelSkeleton, StatusBadge, type StatusTone } from './ui';
import { PresetSwitcher, type SavedPreset } from './PresetSwitcher';

interface TopologyPresetData {
  layout: GroupingMode;
  overrides: Record<string, { x: number; y: number }>;
  zoom: number;
  pan: { x: number; y: number };
  namespace: string;
  overlay: OverlayMode;
  foldedLanes: SwimlaneId[];
  hideObsLinks: boolean;
}

const TOPO_PRESETS_KEY = 'tracepulse.topology.presets.v1';

const TOPO_BUILT_IN_PRESETS: SavedPreset<TopologyPresetData>[] = [
  {
    id: 'default-arch',
    name: 'Default Architecture',
    builtIn: true,
    data: { layout: 'hierarchical', overrides: {}, zoom: 0.85, pan: { x: 0, y: 0 }, namespace: '', overlay: 'health', foldedLanes: [], hideObsLinks: false },
  },
  {
    id: 'app-traffic-only',
    name: 'App Traffic Only',
    builtIn: true,
    data: { layout: 'swimlanes', overrides: {}, zoom: 0.85, pan: { x: 0, y: 0 }, namespace: '', overlay: 'throughput', foldedLanes: ['obs'], hideObsLinks: true },
  },
  {
    id: 'compact-fleet-grid',
    name: 'Compact Fleet Grid',
    builtIn: true,
    data: { layout: 'grid', overrides: {}, zoom: 0.85, pan: { x: 0, y: 0 }, namespace: '', overlay: 'health', foldedLanes: [], hideObsLinks: false },
  },
];

const NODE_W = 232;
const NODE_H = 64;
const COL_GAP = 88;
const ROW_GAP = 20;
const PAD_X = 36;
const PAD_TOP = 56;
const PAD_BOTTOM = 84;

type GroupingMode = 'hierarchical' | 'topdown' | 'swimlanes' | 'radial' | 'force' | 'grid';
type SwimlaneId = 'edge' | 'app' | 'data' | 'obs';

const GROUP_STORAGE_KEY = 'tracepulse-topo-layout';

const LAYOUT_OPTIONS: Array<{ value: GroupingMode; label: string }> = [
  { value: 'hierarchical', label: 'Hierarchical Flow (L→R)' },
  { value: 'topdown', label: 'Top-Down Tree' },
  { value: 'swimlanes', label: 'Architecture Swimlanes' },
  { value: 'radial', label: 'Radial / Hub-and-Spoke' },
  { value: 'force', label: 'Force-Directed' },
  { value: 'grid', label: 'Compact Grid' },
];

const SWIMLANES: Array<{ id: SwimlaneId; title: string; icon: typeof Boxes; color: string }> = [
  { id: 'edge', title: 'Edge & Ingress', icon: Globe2, color: '#38bdf8' },
  { id: 'app', title: 'Application Services', icon: Server, color: 'var(--tp-accent)' },
  { id: 'data', title: 'Data Stores', icon: Database, color: '#f59e0b' },
  { id: 'obs', title: 'Observability', icon: Activity, color: '#14b8a6' },
];

function loadGroupingMode(): GroupingMode {
  const valid: GroupingMode[] = ['hierarchical', 'topdown', 'swimlanes', 'radial', 'force', 'grid'];
  const urlVal = new URLSearchParams(window.location.search).get('layout') as GroupingMode | null;
  if (urlVal && valid.includes(urlVal)) return urlVal;
  try {
    const saved = preferences.getItem(GROUP_STORAGE_KEY) as GroupingMode | null;
    if (saved && valid.includes(saved)) return saved;
  } catch { /* ignore */ }
  return 'hierarchical';
}

function computeTopDownLayout(nodes: TopologyNode[], edges: TopologyEdge[]) {
  const dbTargets = new Set(edges.filter((e) => e.discoveredBy === 'DATABASE_CLIENT').map((e) => e.destination));
  const rankFor = (n: TopologyNode) => (dbTargets.has(n.id) ? 3 : n.kind === 'INGRESS' ? 0 : n.kind === 'SERVICE' ? 1 : 2);
  const ranks = [...new Set(nodes.map(rankFor))].sort((a, b) => a - b);
  const groups = new Map<number, TopologyNode[]>();
  for (const r of ranks) groups.set(r, []);
  for (const n of nodes) groups.get(rankFor(n))?.push(n);

  const maxCols = Math.max(1, ...[...groups.values()].map((g) => g.length));
  const innerW = maxCols * NODE_W + Math.max(0, maxCols - 1) * 28;
  const positions = new Map<string, { x: number; y: number }>();

  ranks.forEach((rank, rowIdx) => {
    const rowNodes = (groups.get(rank) ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));
    const rowW = rowNodes.length * NODE_W + Math.max(0, rowNodes.length - 1) * 28;
    const startX = PAD_X + (innerW - rowW) / 2;
    const y = PAD_TOP + rowIdx * (NODE_H + 56);
    rowNodes.forEach((n, colIdx) => {
      positions.set(n.id, { x: startX + colIdx * (NODE_W + 28), y });
    });
  });

  return {
    positions,
    hiddenIds: new Set<string>(),
    swimlanes: [] as SwimlaneBox[],
    columns: [] as Array<{ rank: number; x: number; title: string }>,
    width: Math.max(540, PAD_X * 2 + innerW),
    height: Math.max(300, PAD_TOP + ranks.length * (NODE_H + 56) + PAD_BOTTOM),
  };
}

function computeRadialLayout(nodes: TopologyNode[], edges: TopologyEdge[], selectedId: string) {
  const deg = new Map<string, number>();
  for (const e of edges) {
    deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
    deg.set(e.destination, (deg.get(e.destination) ?? 0) + 1);
  }
  const hub = nodes.find((n) => n.id === selectedId) ?? nodes.slice().sort((a, b) => (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0))[0];
  const rest = nodes.filter((n) => n.id !== hub?.id);
  const radius = Math.max(240, Math.min(420, 140 + rest.length * 16));
  const cx = radius + NODE_W / 2 + PAD_X;
  const cy = radius + NODE_H / 2 + PAD_TOP;
  const positions = new Map<string, { x: number; y: number }>();

  if (hub) positions.set(hub.id, { x: Math.round(cx - NODE_W / 2), y: Math.round(cy - NODE_H / 2) });
  rest.forEach((n, idx) => {
    const angle = (2 * Math.PI * idx) / Math.max(1, rest.length) - Math.PI / 2;
    positions.set(n.id, {
      x: Math.round(cx + radius * Math.cos(angle) - NODE_W / 2),
      y: Math.round(cy + radius * Math.sin(angle) - NODE_H / 2),
    });
  });

  return {
    positions,
    hiddenIds: new Set<string>(),
    swimlanes: [] as SwimlaneBox[],
    columns: [] as Array<{ rank: number; x: number; title: string }>,
    width: Math.max(600, Math.round(cx * 2)),
    height: Math.max(460, Math.round(cy * 2 + 24)),
  };
}

function computeForceLayout(nodes: TopologyNode[], edges: TopologyEdge[]) {
  const count = nodes.length;
  const cols = Math.max(2, Math.ceil(Math.sqrt(count)));
  const pos = nodes.map((n, i) => ({
    id: n.id,
    x: PAD_X + (i % cols) * (NODE_W + 72),
    y: PAD_TOP + Math.floor(i / cols) * (NODE_H + 64),
  }));
  const byId = new Map(pos.map((p) => [p.id, p]));

  // Lightweight deterministic relaxation for 28 iterations.
  for (let iter = 0; iter < 28; iter++) {
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        const dx = pos[j].x - pos[i].x || 1;
        const dy = pos[j].y - pos[i].y || 1;
        const dist = Math.hypot(dx, dy);
        if (dist < 285) {
          const push = (285 - dist) * 0.12;
          const nx = (dx / dist) * push;
          const ny = (dy / dist) * push;
          pos[i].x -= nx; pos[i].y -= ny;
          pos[j].x += nx; pos[j].y += ny;
        }
      }
    }
    for (const e of edges) {
      const a = byId.get(e.source);
      const b = byId.get(e.destination);
      if (!a || !b || a === b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      if (dist > 320) {
        const pull = (dist - 320) * 0.04;
        a.x += (dx / dist) * pull; a.y += (dy / dist) * pull;
        b.x -= (dx / dist) * pull; b.y -= (dy / dist) * pull;
      }
    }
  }

  const minX = Math.min(0, ...pos.map((p) => p.x));
  const minY = Math.min(0, ...pos.map((p) => p.y));
  const positions = new Map<string, { x: number; y: number }>();
  let maxX = 560;
  let maxY = 340;
  for (const p of pos) {
    const x = Math.round(p.x - minX + PAD_X);
    const y = Math.round(p.y - minY + PAD_TOP);
    positions.set(p.id, { x, y });
    maxX = Math.max(maxX, x + NODE_W + PAD_X);
    maxY = Math.max(maxY, y + NODE_H + PAD_BOTTOM);
  }
  return { positions, hiddenIds: new Set<string>(), swimlanes: [] as SwimlaneBox[], columns: [] as Array<{ rank: number; x: number; title: string }>, width: maxX, height: maxY };
}

function computeGridLayout(nodes: TopologyNode[]) {
  const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(nodes.length))));
  const sorted = nodes.slice().sort((a, b) => a.name.localeCompare(b.name));
  const positions = new Map<string, { x: number; y: number }>();
  sorted.forEach((n, idx) => {
    positions.set(n.id, {
      x: PAD_X + (idx % cols) * (NODE_W + 24),
      y: PAD_TOP + Math.floor(idx / cols) * (NODE_H + 22),
    });
  });
  const rows = Math.ceil(sorted.length / cols);
  return {
    positions,
    hiddenIds: new Set<string>(),
    swimlanes: [] as SwimlaneBox[],
    columns: [] as Array<{ rank: number; x: number; title: string }>,
    width: Math.max(540, PAD_X * 2 + cols * NODE_W + Math.max(0, cols - 1) * 24),
    height: Math.max(280, PAD_TOP + rows * NODE_H + Math.max(0, rows - 1) * 22 + PAD_BOTTOM),
  };
}

function detectSwimlane(node: TopologyNode): SwimlaneId {
  const n = node.name.toLowerCase();
  if (node.kind === 'OTEL_SERVICE' || /jaeger|prometheus|state-metrics|metrics-server|grafana|otel|exporter|tempo|loki/.test(n)) {
    return 'obs';
  }
  if (node.kind === 'STATEFULSET' || node.kind === 'DATABASE' || /-db$|postgres|pgbouncer|mysql|mariadb|mongo|redis|kafka|valkey|sqlite/.test(n)) {
    return 'data';
  }
  if (node.kind === 'INGRESS' || /gateway|ingress|edge|router|loadbalancer/.test(n)) {
    return 'edge';
  }
  return 'app';
}

interface SwimlaneBox {
  id: SwimlaneId;
  title: string;
  x: number;
  width: number;
  height: number;
  count: number;
  degraded: number;
  folded: boolean;
}

function computeArchitectureLayout(nodes: TopologyNode[], foldedLanes: Set<SwimlaneId>) {
  const groups = new Map<SwimlaneId, TopologyNode[]>();
  for (const lane of SWIMLANES) groups.set(lane.id, []);
  for (const node of nodes) {
    groups.get(detectSwimlane(node))?.push(node);
  }

  const activeLanes = SWIMLANES.filter((l) => (groups.get(l.id)?.length ?? 0) > 0);
  const LANE_PAD_X = 18;
  const LANE_HEADER_H = 44;
  const LANE_GAP = 36;
  const FOLDED_W = 46;

  const maxRows = Math.max(
    1,
    ...activeLanes.map((l) => (foldedLanes.has(l.id) ? 1 : (groups.get(l.id)?.length ?? 0))),
  );
  const innerH = maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP;
  const laneH = LANE_HEADER_H + innerH + 28;

  const positions = new Map<string, { x: number; y: number }>();
  const hiddenIds = new Set<string>();
  const swimlanes: SwimlaneBox[] = [];

  let cursorX = PAD_X;
  for (const lane of activeLanes) {
    const laneNodes = (groups.get(lane.id) ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));
    const folded = foldedLanes.has(lane.id);
    const degraded = laneNodes.filter((n) => n.health === 'DEGRADED').length;
    const width = folded ? FOLDED_W : NODE_W + LANE_PAD_X * 2;

    swimlanes.push({
      id: lane.id,
      title: lane.title,
      x: cursorX,
      width,
      height: laneH,
      count: laneNodes.length,
      degraded,
      folded,
    });

    if (folded) {
      for (const n of laneNodes) hiddenIds.add(n.id);
    } else {
      const colH = laneNodes.length * NODE_H + Math.max(0, laneNodes.length - 1) * ROW_GAP;
      const startY = 10 + LANE_HEADER_H + (innerH - colH) / 2;
      laneNodes.forEach((n, idx) => {
        positions.set(n.id, { x: cursorX + LANE_PAD_X, y: startY + idx * (NODE_H + ROW_GAP) });
      });
    }

    cursorX += width + LANE_GAP;
  }

  const width = Math.max(540, cursorX - LANE_GAP + PAD_X);
  const height = Math.max(300, laneH + 34);
  return { positions, hiddenIds, swimlanes, columns: [] as Array<{ rank: number; x: number; title: string }>, width, height };
}

type OverlayMode = 'health' | 'latency' | 'throughput' | 'error';
type TraceMode = 'direct' | 'upstream' | 'downstream' | 'blast';
type TimeRange = '15m' | '1h' | '6h' | '24h';

const TIME_RANGES: Array<{ value: TimeRange; label: string }> = [
  { value: '15m', label: 'Last 15m' },
  { value: '1h', label: 'Last 1h' },
  { value: '6h', label: 'Last 6h' },
  { value: '24h', label: 'Last 24h' },
];

const OVERLAY_MODES: Array<{ value: OverlayMode; label: string }> = [
  { value: 'health', label: 'Health' },
  { value: 'latency', label: 'Latency' },
  { value: 'throughput', label: 'Throughput' },
  { value: 'error', label: 'Error Rate' },
];

const REFRESH_OPTIONS = [
  { label: 'Off', ms: 0 },
  { label: '15s', ms: 15_000 },
  { label: '30s', ms: 30_000 },
  { label: '1m', ms: 60_000 },
] as const;

const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const readable = (value: string) =>
  value === 'STATEFULSET' ? 'StatefulSet' : value.toLowerCase().replaceAll('_', ' ');
const shortLabel = (id: string) => id.split('/').at(-1) ?? id;

type SemanticRole = 'gateway' | 'service' | 'microservice' | 'database' | 'messaging' | 'observability' | 'external';

const kindShort: Record<string, string> = {
  INGRESS: 'ing',
  SERVICE: 'svc',
  DEPLOYMENT: 'deploy',
  STATEFULSET: 'sts',
  OTEL_SERVICE: 'otel',
  EXTERNAL: 'ext',
  DATABASE: 'db',
};

const rolePalette: Record<SemanticRole, { color: string; bg: string; border: string }> = {
  gateway: { color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)', border: 'rgba(56, 189, 248, 0.35)' },
  service: { color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.12)', border: 'rgba(56, 189, 248, 0.32)' },
  microservice: { color: 'var(--tp-accent-text)', bg: 'var(--tp-accent-soft)', border: 'var(--tp-accent-border)' },
  database: { color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.14)', border: 'rgba(245, 158, 11, 0.38)' },
  messaging: { color: '#c084fc', bg: 'rgba(168, 85, 247, 0.14)', border: 'rgba(168, 85, 247, 0.38)' },
  observability: { color: '#2dd4bf', bg: 'rgba(20, 184, 166, 0.14)', border: 'rgba(20, 184, 166, 0.38)' },
  external: { color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.14)', border: 'rgba(148, 163, 184, 0.34)' },
};

/**
 * Auto-detects semantic system-design role, icon, and accent style from node name & Kubernetes kind.
 */
function detectNodeRole(node: TopologyNode): { role: SemanticRole; label: string; icon: typeof Boxes } {
  const n = node.name.toLowerCase();

  // Databases & Caches
  if (node.kind === 'STATEFULSET' || node.kind === 'DATABASE' || /-db$|postgres|pgbouncer|mysql|mariadb|mongo|redis|valkey|sqlite/.test(n)) {
    const label = /postgres|pgbouncer/.test(n)
      ? 'PostgreSQL'
      : /redis|valkey|cache/.test(n)
        ? 'Cache'
        : /mongo/.test(n)
          ? 'MongoDB'
          : /mysql|mariadb/.test(n)
            ? 'MySQL'
            : 'Database';
    return { role: 'database', label, icon: Database };
  }

  // Observability & Telemetry
  if (node.kind === 'OTEL_SERVICE' || /jaeger|tempo|zipkin|trace/.test(n)) {
    return { role: 'observability', label: 'Tracing', icon: GitBranch };
  }
  if (/prometheus/.test(n)) {
    return { role: 'observability', label: 'Metrics', icon: Flame };
  }
  if (/state-metrics|metrics-server|exporter|grafana|otel/.test(n)) {
    return { role: 'observability', label: /grafana/.test(n) ? 'Dashboard' : 'Exporter', icon: BarChart3 };
  }

  // Messaging, Notifications & Workers
  if (/notif|queue|kafka|rabbit|worker|mail|smtp|broker|pubsub|sqs/.test(n)) {
    const label = /notif|mail|smtp/.test(n) ? 'Notifier' : /worker/.test(n) ? 'Worker' : 'Message Queue';
    return { role: 'messaging', label, icon: Bell };
  }

  // External
  if (node.kind === 'EXTERNAL') {
    return { role: 'external', label: 'External', icon: Cloud };
  }

  // Ingress / API Gateway / Service Proxy
  if (node.kind === 'INGRESS' || /gateway|ingress|edge|router/.test(n)) {
    return { role: 'gateway', label: 'API Gateway', icon: Globe2 };
  }
  if (node.kind === 'SERVICE') {
    return { role: 'service', label: 'Service Proxy', icon: Network };
  }

  // Default application workload
  return { role: 'microservice', label: 'Microservice', icon: Server };
}

/** Smart middle-truncation so suffixes like `-db` or `-api` remain visible without double ellipsis. */
function middleTruncate(text: string, maxLen = 22): string {
  if (text.length <= maxLen) return text;
  const keepStart = Math.ceil((maxLen - 1) * 0.56);
  const keepEnd = Math.floor((maxLen - 1) * 0.44);
  return `${text.slice(0, keepStart)}…${text.slice(text.length - keepEnd)}`;
}

/** Deterministic pseudo-random helper for repeatable synthetic test-traffic previews. */
function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const healthTone = (health: string): StatusTone =>
  health === 'DEGRADED' ? 'danger' : health === 'HEALTHY' ? 'success' : 'neutral';

const healthColor = (health: string) =>
  health === 'DEGRADED'
    ? 'var(--tp-danger)'
    : health === 'HEALTHY'
      ? 'var(--tp-signal)'
      : 'var(--tp-muted)';

function edgeSemanticState(edge: TopologyEdge, overlay: OverlayMode): 'danger' | 'warning' | 'success' | 'muted' {
  if (edge.relationship !== 'OBSERVED') return 'muted';
  if (overlay === 'latency') {
    if (edge.p95LatencyMs == null) return 'muted';
    if (edge.p95LatencyMs >= 300) return 'danger';
    if (edge.p95LatencyMs >= 120) return 'warning';
    return 'success';
  }
  if (overlay === 'error') {
    if (edge.errorRatio == null) return 'muted';
    if (edge.errorRatio >= 0.05) return 'danger';
    if (edge.errorRatio >= 0.01) return 'warning';
    return 'success';
  }
  if (overlay === 'throughput') {
    if (edge.requestsPerSecond == null) return 'muted';
    return edge.requestsPerSecond >= 1 ? 'success' : 'warning';
  }
  if (edge.health === 'DEGRADED' || (edge.errorRatio != null && edge.errorRatio >= 0.05)) return 'danger';
  if ((edge.errorRatio != null && edge.errorRatio >= 0.01) || (edge.p95LatencyMs != null && edge.p95LatencyMs >= 250)) {
    return 'warning';
  }
  return 'success';
}

function edgeColorForState(state: ReturnType<typeof edgeSemanticState>) {
  if (state === 'danger') return 'var(--tp-danger)';
  if (state === 'warning') return 'var(--tp-warning)';
  if (state === 'success') return 'var(--tp-signal)';
  return 'var(--tp-muted)';
}

const kindMeta: Record<string, { label: string; icon: typeof Boxes; rank: number }> = {
  INGRESS: { label: 'Ingress', icon: Globe2, rank: 0 },
  SERVICE: { label: 'Services', icon: Network, rank: 1 },
  DEPLOYMENT: { label: 'Workloads', icon: Boxes, rank: 2 },
  OTEL_SERVICE: { label: 'Telemetry', icon: Activity, rank: 2 },
  STATEFULSET: { label: 'Stateful', icon: Database, rank: 3 },
  EXTERNAL: { label: 'External', icon: Cloud, rank: 3 },
  DATABASE: { label: 'Data Stores', icon: Database, rank: 4 },
};

function columnNameForRank(rank: number): string {
  if (rank === 0) return 'Ingress';
  if (rank === 1) return 'Services';
  if (rank === 2) return 'Workloads';
  if (rank === 3) return 'External / Stateful';
  return 'Data Stores';
}

function edgeKey(edge: TopologyEdge) {
  return `${edge.source}->${edge.destination}:${edge.relationship}`;
}

function computeLayout(nodes: TopologyNode[], edges: TopologyEdge[]) {
  const dbTargets = new Set(
    edges.filter((edge) => edge.discoveredBy === 'DATABASE_CLIENT').map((edge) => edge.destination),
  );
  const rankFor = (node: TopologyNode) => {
    if (dbTargets.has(node.id)) return 4;
    return kindMeta[node.kind]?.rank ?? 2;
  };

  const ranks = [...new Set(nodes.map(rankFor))].sort((a, b) => a - b);
  const groups = new Map<number, TopologyNode[]>();
  for (const r of ranks) groups.set(r, []);
  for (const node of nodes) {
    groups.get(rankFor(node))?.push(node);
  }

  const maxRows = Math.max(1, ...[...groups.values()].map((list) => list.length));
  const innerHeight = maxRows * NODE_H + (maxRows - 1) * ROW_GAP;
  const positions = new Map<string, { x: number; y: number }>();
  const columns: Array<{ rank: number; x: number; title: string }> = [];

  ranks.forEach((rank, colIndex) => {
    const colNodes = groups.get(rank) ?? [];
    const x = PAD_X + colIndex * (NODE_W + COL_GAP);
    columns.push({ rank, x, title: columnNameForRank(rank) });

    const colHeight = colNodes.length * NODE_H + Math.max(0, colNodes.length - 1) * ROW_GAP;
    const startY = PAD_TOP + (innerHeight - colHeight) / 2;

    colNodes
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((node, rowIndex) => {
        positions.set(node.id, { x, y: startY + rowIndex * (NODE_H + ROW_GAP) });
      });
  });

  const width = Math.max(540, PAD_X * 2 + ranks.length * NODE_W + Math.max(0, ranks.length - 1) * COL_GAP);
  const height = Math.max(280, PAD_TOP + innerHeight + PAD_BOTTOM);
  return { positions, columns, width, height };
}

function getEdgePath(from: { x: number; y: number }, to: { x: number; y: number }) {
  if (from.x === to.x && from.y === to.y) return null;

  const vertical = Math.abs(to.x - from.x) < 12;
  if (vertical) {
    const startX = from.x + NODE_W;
    const startY = from.y + NODE_H / 2;
    const endX = to.x + NODE_W;
    const endY = to.y + NODE_H / 2;
    const bend = startX + 52;
    return {
      d: `M${startX} ${startY} C${bend} ${startY} ${bend} ${endY} ${endX} ${endY}`,
      midX: (startX + bend) * 0.5 + 14,
      midY: (startY + endY) / 2,
    };
  }

  const leftToRight = to.x > from.x;
  const startX = from.x + (leftToRight ? NODE_W : 0);
  const endX = to.x + (leftToRight ? 0 : NODE_W);
  const startY = from.y + NODE_H / 2;
  const endY = to.y + NODE_H / 2;
  const ctrlOffset = Math.max(40, Math.abs(endX - startX) * 0.45);
  const c1x = leftToRight ? startX + ctrlOffset : startX - ctrlOffset;
  const c2x = leftToRight ? endX - ctrlOffset : endX + ctrlOffset;

  return {
    d: `M${startX} ${startY} C${c1x} ${startY} ${c2x} ${endY} ${endX} ${endY}`,
    midX: (startX + endX) / 2,
    midY: (startY + endY) / 2,
  };
}

/** Multi-hop dependency traversal supporting direct, upstream, downstream, and full blast radius. */
function tracePaths(id: string, edges: TopologyEdge[], mode: TraceMode) {
  const connectedNodes = new Set<string>([id]);
  const connectedEdges = new Set<string>();
  const upstreamNodes = new Set<string>();
  const downstreamNodes = new Set<string>();

  if (mode === 'direct') {
    for (const edge of edges) {
      if (edge.source === id) {
        connectedNodes.add(edge.destination);
        downstreamNodes.add(edge.destination);
        connectedEdges.add(edgeKey(edge));
      } else if (edge.destination === id) {
        connectedNodes.add(edge.source);
        upstreamNodes.add(edge.source);
        connectedEdges.add(edgeKey(edge));
      }
    }
    return { connectedNodes, connectedEdges, upstreamCount: upstreamNodes.size, downstreamCount: downstreamNodes.size };
  }

  if (mode === 'upstream' || mode === 'blast') {
    const queue = [id];
    const seen = new Set([id]);
    for (const current of queue) {
      for (const edge of edges) {
        if (edge.destination === current) {
          connectedEdges.add(edgeKey(edge));
          if (!seen.has(edge.source)) {
            seen.add(edge.source);
            upstreamNodes.add(edge.source);
            connectedNodes.add(edge.source);
            queue.push(edge.source);
          }
        }
      }
    }
  }

  if (mode === 'downstream' || mode === 'blast') {
    const queue = [id];
    const seen = new Set([id]);
    for (const current of queue) {
      for (const edge of edges) {
        if (edge.source === current) {
          connectedEdges.add(edgeKey(edge));
          if (!seen.has(edge.destination)) {
            seen.add(edge.destination);
            downstreamNodes.add(edge.destination);
            connectedNodes.add(edge.destination);
            queue.push(edge.destination);
          }
        }
      }
    }
  }

  return { connectedNodes, connectedEdges, upstreamCount: upstreamNodes.size, downstreamCount: downstreamNodes.size };
}

function NodeInspector({
  node,
  edges,
  cluster,
  workloads,
  traceMode,
  setTraceMode,
  onSelectNode,
  onSelectEdge,
  onClose,
}: {
  node: TopologyNode;
  edges: TopologyEdge[];
  cluster: string;
  workloads: Workload[];
  traceMode: TraceMode;
  setTraceMode: (mode: TraceMode) => void;
  onSelectNode: (id: string) => void;
  onSelectEdge: (key: string) => void;
  onClose: () => void;
}) {
  const deployment =
    node.kind === 'DEPLOYMENT'
      ? workloads.find((w) => w.namespace === node.namespace && w.name === node.name)
      : undefined;

  const decisions = useQuery({
    queryKey: ['scaling-decisions', deployment?.id],
    queryFn: () => api.scalingDecisions(deployment!.id),
    enabled: Boolean(deployment),
  });
  const metrics = useLiveHistory(deployment);
  const incidents = useQuery({ queryKey: ['incidents'], queryFn: api.listIncidents });

  const current = metrics.data?.at(-1);
  const cpu = metrics.data?.length ? averageCpu(metrics.data, metrics.data.length - 1) : null;
  const fresh = current && Date.now() - Date.parse(current.timestamp) < 60_000;
  const incoming = edges.filter((edge) => edge.destination === node.id);
  const outgoing = edges.filter((edge) => edge.source === node.id);
  const activeIncidents = incidents.data?.filter((item) => item.clusterId === cluster && !item.resolvedAt) ?? [];

  const blast = useMemo(() => tracePaths(node.id, edges, 'blast'), [node.id, edges]);

  const meta = kindMeta[node.kind] ?? { label: readable(node.kind), icon: Boxes, rank: 2 };
  const Icon = meta.icon;

  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg border"
            style={{
              borderColor: 'var(--tp-accent-border)',
              background: 'var(--tp-accent-soft)',
              color: 'var(--tp-accent-text)',
            }}
          >
            <Icon size={17} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="break-all text-base font-semibold text-white">{node.name}</h2>
            <p className="text-xs capitalize text-slate-400">
              {readable(node.kind)} · {node.namespace || 'cluster'}
            </p>
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close inspector" className="tp-icon-button h-8 w-8 shrink-0">
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <StatusBadge dot tone={healthTone(node.health)}>
        <span className="capitalize">{readable(node.health)}</span>
      </StatusBadge>

      {/* Blast Radius & Dependency Path Mode */}
      <div className="space-y-2 rounded-lg border p-2.5" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface-elevated)' }}>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Path trace mode</p>
        <div className="grid grid-cols-2 gap-1.5">
          {([
            ['direct', 'Direct'],
            ['upstream', 'Trace Upstream'],
            ['downstream', 'Trace Downstream'],
            ['blast', 'Blast Radius'],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={traceMode === value}
              onClick={() => setTraceMode(value)}
              className={`tp-button min-h-8 px-2 text-[11px] ${traceMode === value ? 'tp-button-primary' : ''}`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-[11px] tabular-nums text-slate-400">
          Blast radius: <strong className="text-white">{blast.upstreamCount}</strong> upstream ·{' '}
          <strong className="text-white">{blast.downstreamCount}</strong> downstream workloads affected
        </p>
      </div>

      {deployment && (
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface-elevated)' }}>
            <p className="text-[11px] font-medium text-slate-400">CPU usage (5s avg)</p>
            <p className="mt-0.5 text-sm font-semibold tabular-nums text-white">
              {fresh && cpu != null ? `${format.format(cpu)}%` : 'No sample'}
            </p>
          </div>
          <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface-elevated)' }}>
            <p className="text-[11px] font-medium text-slate-400">Traffic</p>
            <p className="mt-0.5 text-sm font-semibold tabular-nums text-white">
              {fresh && current?.requestsPerSecond != null ? `${format.format(current.requestsPerSecond)}/s` : 'No traffic'}
            </p>
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
          <ArrowDownLeft size={13} aria-hidden="true" />
          Upstream callers ({incoming.length})
        </h3>
        {incoming.length ? (
          <ul className="space-y-1.5">
            {incoming.map((edge) => (
              <li key={edgeKey(edge)}>
                <div
                  className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
                  style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}
                >
                  <button type="button" className="truncate font-medium text-white hover:underline" onClick={() => onSelectNode(edge.source)} title={edge.source}>
                    {middleTruncate(shortLabel(edge.source), 22)}
                  </button>
                  <button type="button" className="shrink-0 tabular-nums text-slate-400 hover:text-white" onClick={() => onSelectEdge(edgeKey(edge))}>
                    {edge.relationship === 'OBSERVED' && edge.requestsPerSecond != null ? `${format.format(edge.requestsPerSecond)}/s` : readable(edge.relationship)}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-400">No incoming calls discovered.</p>
        )}
      </div>

      <div className="space-y-1.5">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
          <ArrowUpRight size={13} aria-hidden="true" />
          Downstream targets ({outgoing.length})
        </h3>
        {outgoing.length ? (
          <ul className="space-y-1.5">
            {outgoing.map((edge) => (
              <li key={edgeKey(edge)}>
                <div
                  className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
                  style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}
                >
                  <button type="button" className="truncate font-medium text-white hover:underline" onClick={() => onSelectNode(edge.destination)} title={edge.destination}>
                    {middleTruncate(shortLabel(edge.destination), 22)}
                  </button>
                  <button type="button" className="shrink-0 tabular-nums text-slate-400 hover:text-white" onClick={() => onSelectEdge(edgeKey(edge))}>
                    {edge.relationship === 'OBSERVED' && edge.p95LatencyMs != null ? `${format.format(edge.p95LatencyMs)} ms` : readable(edge.relationship)}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-400">No downstream dependencies.</p>
        )}
      </div>

      {decisions.data && decisions.data.length > 0 && (
        <div className="space-y-1.5 border-t pt-3" style={{ borderColor: 'var(--tp-border)' }}>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Recent scaling</h3>
          {decisions.data.slice(0, 3).map((item, index) => (
            <p key={item.evaluatedAt + index} className="text-xs capitalize text-slate-300">
              {readable(item.action)} · <span className="tabular-nums">{item.currentReplicas} → {item.desiredReplicas} replicas</span>
            </p>
          ))}
        </div>
      )}

      <div className="space-y-1.5 border-t pt-3" style={{ borderColor: 'var(--tp-border)' }}>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Active cluster incidents</h3>
        {incidents.isPending && <p role="status" className="text-xs text-slate-400">Loading incidents…</p>}
        {incidents.data &&
          (activeIncidents.length > 0 ? (
            activeIncidents.slice(0, 4).map((item) => <p key={item.id} className="text-xs text-amber-200">{item.summary}</p>)
          ) : (
            <p className="text-xs text-slate-400">No active database incidents.</p>
          ))}
      </div>
    </div>
  );
}

function EdgeInspector({ edge, onSelectNode, onClose }: { edge: TopologyEdge; onSelectNode: (id: string) => void; onClose: () => void }) {
  const state = edgeSemanticState(edge, 'health');
  const tone: StatusTone = state === 'danger' ? 'danger' : state === 'warning' ? 'warning' : state === 'success' ? 'success' : 'neutral';

  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Connection flow</p>
          <h2 className="mt-1 flex flex-wrap items-center gap-1.5 text-sm font-semibold text-white">
            <span>{shortLabel(edge.source)}</span>
            <ArrowRight size={14} className="text-slate-400" aria-hidden="true" />
            <span>{shortLabel(edge.destination)}</span>
          </h2>
        </div>
        <button type="button" onClick={onClose} aria-label="Close inspector" className="tp-icon-button h-8 w-8 shrink-0">
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <StatusBadge dot tone={tone}>
        <span className="capitalize">{readable(edge.relationship)} · {readable(edge.discoveredBy)}</span>
      </StatusBadge>

      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface-elevated)' }}>
          <p className="text-[11px] text-slate-400">RPS</p>
          <p className="mt-0.5 text-sm font-semibold tabular-nums text-white">
            {edge.requestsPerSecond != null ? format.format(edge.requestsPerSecond) : 'No data'}
          </p>
        </div>
        <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface-elevated)' }}>
          <p className="text-[11px] text-slate-400">Errors</p>
          <p className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: state === 'danger' ? 'var(--tp-danger-text)' : 'var(--tp-text)' }}>
            {edge.errorRatio != null ? `${format.format(edge.errorRatio * 100)}%` : 'No data'}
          </p>
        </div>
        <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface-elevated)' }}>
          <p className="text-[11px] text-slate-400">P95</p>
          <p className="mt-0.5 text-sm font-semibold tabular-nums text-white">
            {edge.p95LatencyMs != null ? `${format.format(edge.p95LatencyMs)}ms` : 'No data'}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <button type="button" className="tp-button justify-between text-xs" onClick={() => onSelectNode(edge.source)}>
          <span>Inspect source: {shortLabel(edge.source)}</span>
          <ArrowRight size={13} aria-hidden="true" />
        </button>
        <button type="button" className="tp-button justify-between text-xs" onClick={() => onSelectNode(edge.destination)}>
          <span>Inspect target: {shortLabel(edge.destination)}</span>
          <ArrowRight size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export default function TopologyView({ clusterId, workloads }: { clusterId: string; workloads: Workload[] }) {
  const [namespace, setNamespace] = useState('');
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('');
  const [viewMode, setViewMode] = useState<'map' | 'table'>('map');
  const [groupMode, setGroupMode] = useState<GroupingMode>(() => loadGroupingMode());
  const [foldedLanes, setFoldedLanes] = useState<Set<SwimlaneId>>(() => new Set());
  const [hideObsLinks, setHideObsLinks] = useState(false);
  const [timeRange, setTimeRange] = useState<TimeRange>('15m');

  // Persist layout mode in URL and localStorage.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('layout', groupMode);
    window.history.replaceState(null, '', url.toString());
    try { preferences.setItem(GROUP_STORAGE_KEY, groupMode); } catch { /* ignore */ }
  }, [groupMode]);

  function toggleFoldLane(id: SwimlaneId) {
    setFoldedLanes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const [overlay, setOverlay] = useState<OverlayMode>('health');
  const [refreshMs, setRefreshMs] = useState<number>(30_000);
  const [animateFlow, setAnimateFlow] = useState(true);
  const [simulateTraffic, setSimulateTraffic] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [onlyUnhealthy, setOnlyUnhealthy] = useState(false);
  const [onlyIsolated, setOnlyIsolated] = useState(false);
  const [traceMode, setTraceMode] = useState<TraceMode>('direct');
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [selectedEdgeKey, setSelectedEdgeKey] = useState('');
  const [hoveredNodeId, setHoveredNodeId] = useState('');
  const [zoom, setZoom] = useState(0.85);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hasAutoCentered, setHasAutoCentered] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [snapToGrid, setSnapToGrid] = useState(false);
  const [lockPositions, setLockPositions] = useState(false);
  const [activePresetId, setActivePresetId] = useState('default-arch');
  const [overrides, setOverrides] = useState<Map<string, { x: number; y: number }>>(() => new Map());
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  const [pendingFocusEdgeKey, setPendingFocusEdgeKey] = useState('');

  const shellRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const dragState = useRef<{
    id: string;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const panState = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const query = useQuery({
    queryKey: ['topology', clusterId, namespace, timeRange],
    queryFn: () => getTopology(clusterId, namespace),
    enabled: Boolean(clusterId),
    refetchInterval: refreshMs > 0 ? refreshMs : false,
  });

  const data = query.data;

  // Enrich edges with deterministic synthetic live telemetry when user activates "Preview simulated traffic".
  const effectiveEdges = useMemo(() => {
    const raw = data?.relationships ?? [];
    if (!simulateTraffic) return raw;
    return raw.map((edge) => {
      if (edge.relationship === 'OBSERVED' && edge.requestsPerSecond != null) return edge;
      const h = hashString(`${edge.source}->${edge.destination}`);
      const rps = Number((4 + (h % 46) + (h % 10) * 0.1).toFixed(1));
      const latency = 18 + (h % 290);
      const errPct = h % 9 === 0 ? 0.062 : h % 5 === 0 ? 0.018 : 0.002;
      return {
        ...edge,
        relationship: 'OBSERVED',
        discoveredBy: 'SIMULATED_FLOW',
        health: errPct >= 0.05 ? 'DEGRADED' : 'HEALTHY',
        requestsPerSecond: rps,
        p95LatencyMs: latency,
        errorRatio: errPct,
      };
    });
  }, [data?.relationships, simulateTraffic]);

  const degreeMap = useMemo(() => {
    const deg = new Map<string, number>();
    for (const edge of effectiveEdges) {
      deg.set(edge.source, (deg.get(edge.source) ?? 0) + 1);
      deg.set(edge.destination, (deg.get(edge.destination) ?? 0) + 1);
    }
    return deg;
  }, [effectiveEdges]);

  const filteredNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.nodes ?? []).filter((item) => {
      if (q && !item.id.toLowerCase().includes(q) && !item.name.toLowerCase().includes(q)) return false;
      if (onlyUnhealthy && item.health !== 'DEGRADED') return false;
      if (onlyIsolated && (degreeMap.get(item.id) ?? 0) > 0) return false;
      return true;
    });
  }, [data, search, onlyUnhealthy, onlyIsolated, degreeMap]);

  const nodeIds = useMemo(() => new Set(filteredNodes.map((item) => item.id)), [filteredNodes]);
  const obsNodeIds = useMemo(() => new Set((data?.nodes ?? []).filter((n) => detectSwimlane(n) === 'obs').map((n) => n.id)), [data?.nodes]);

  const edges = useMemo(
    () =>
      effectiveEdges.filter(
        (edge) =>
          (!source || source === edge.relationship) &&
          (!hideObsLinks || (!obsNodeIds.has(edge.source) && !obsNodeIds.has(edge.destination))) &&
          (nodeIds.has(edge.source) || nodeIds.has(edge.destination)),
      ),
    [effectiveEdges, source, hideObsLinks, obsNodeIds, nodeIds],
  );
  const graphIds = useMemo(
    () => new Set([...nodeIds, ...edges.flatMap((edge) => [edge.source, edge.destination])]),
    [nodeIds, edges],
  );
  const graphNodes = useMemo(
    () => (data?.nodes ?? []).filter((node) => graphIds.has(node.id)).slice(0, 60),
    [data, graphIds],
  );

  const base = useMemo(() => {
    if (groupMode === 'swimlanes') return computeArchitectureLayout(graphNodes, foldedLanes);
    if (groupMode === 'topdown') return computeTopDownLayout(graphNodes, edges);
    if (groupMode === 'radial') return computeRadialLayout(graphNodes, edges, selectedNodeId);
    if (groupMode === 'force') return computeForceLayout(graphNodes, edges);
    if (groupMode === 'grid') return computeGridLayout(graphNodes);
    const k8s = computeLayout(graphNodes, edges);
    return { ...k8s, hiddenIds: new Set<string>(), swimlanes: [] as SwimlaneBox[] };
  }, [groupMode, graphNodes, edges, foldedLanes, selectedNodeId]);

  const positions = useMemo(() => {
    const merged = new Map(base.positions);
    for (const [id, pos] of overrides.entries()) {
      if (merged.has(id)) merged.set(id, pos);
    }
    return merged;
  }, [base.positions, overrides]);

  const canvasSize = useMemo(() => {
    let maxX = base.width;
    let maxY = base.height;
    for (const pos of positions.values()) {
      maxX = Math.max(maxX, pos.x + NODE_W + PAD_X);
      maxY = Math.max(maxY, pos.y + NODE_H + PAD_BOTTOM);
    }
    return { width: maxX, height: maxY };
  }, [base.width, base.height, positions]);

  const maxRps = useMemo(() => Math.max(1, ...edges.map((e) => e.requestsPerSecond ?? 0)), [edges]);

  const nodeMetrics = useMemo(() => {
    const map = new Map<string, { rps: number | null; p95: number | null; err: number | null }>();
    for (const edge of edges) {
      if (edge.relationship !== 'OBSERVED') continue;
      for (const id of [edge.source, edge.destination]) {
        const cur = map.get(id) ?? { rps: null, p95: null, err: null };
        if (edge.requestsPerSecond != null) cur.rps = Math.max(cur.rps ?? 0, edge.requestsPerSecond);
        if (edge.p95LatencyMs != null) cur.p95 = Math.max(cur.p95 ?? 0, edge.p95LatencyMs);
        if (edge.errorRatio != null) cur.err = Math.max(cur.err ?? 0, edge.errorRatio);
        map.set(id, cur);
      }
    }
    return map;
  }, [edges]);

  const stats = useMemo(() => {
    const observed = edges.filter((e) => e.relationship === 'OBSERVED');
    const degraded = graphNodes.filter((n) => n.health === 'DEGRADED').length;
    const totalRps = observed.reduce((sum, e) => sum + (e.requestsPerSecond ?? 0), 0);
    return {
      nodes: graphNodes.length,
      links: edges.length,
      observedCount: observed.length,
      degraded,
      totalRps,
    };
  }, [graphNodes, edges]);

  const selectedNode = data?.nodes.find((item) => item.id === selectedNodeId) ?? null;
  const selectedEdge = edges.find((edge) => edgeKey(edge) === selectedEdgeKey) ?? null;
  const drawerOpen = Boolean(selectedNode || selectedEdge);

  const focusNodeId = hoveredNodeId || selectedNodeId;
  const focus = useMemo(() => {
    if (selectedEdge && !hoveredNodeId) {
      return {
        connectedNodes: new Set([selectedEdge.source, selectedEdge.destination]),
        connectedEdges: new Set([edgeKey(selectedEdge)]),
      };
    }
    return focusNodeId ? tracePaths(focusNodeId, edges, hoveredNodeId ? 'direct' : traceMode) : null;
  }, [focusNodeId, selectedEdge, hoveredNodeId, edges, traceMode]);

  const clearSelection = useCallback(() => {
    setSelectedNodeId('');
    setSelectedEdgeKey('');
  }, []);

  const fitAndCenter = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    const padTopClearance = 56;
    const padBottomClearance = 76;
    const availW = Math.max(300, el.clientWidth - 48);
    const availH = Math.max(220, el.clientHeight - padTopClearance - padBottomClearance);
    const nextZoom = Math.min(1.05, Math.max(0.58, Math.min(availW / canvasSize.width, availH / canvasSize.height)));
    const rounded = Math.round(nextZoom * 20) / 20;
    setZoom(rounded);
    setPan({
      x: Math.round((el.clientWidth - canvasSize.width * rounded) / 2),
      y: Math.round(padTopClearance + (availH - canvasSize.height * rounded) / 2),
    });
  }, [canvasSize.width, canvasSize.height]);

  // Auto-center horizontally & vertically on initial load / namespace switch.
  useEffect(() => {
    if (data && viewMode === 'map' && graphNodes.length > 0 && !hasAutoCentered) {
      const id = window.requestAnimationFrame(() => {
        fitAndCenter();
        setHasAutoCentered(true);
      });
      return () => window.cancelAnimationFrame(id);
    }
  }, [data, viewMode, graphNodes.length, hasAutoCentered, fitAndCenter]);

  const focusEdgeOnMap = useCallback(
    (edge: TopologyEdge) => {
      const from = positions.get(edge.source);
      const to = positions.get(edge.destination);
      const el = canvasRef.current;
      if (!from || !to || !el) return;
      const targetZoom = 1;
      setZoom(targetZoom);
      const centerX = (from.x + to.x) / 2 + NODE_W / 2;
      const centerY = (from.y + to.y) / 2 + NODE_H / 2;
      setPan({
        x: Math.round(el.clientWidth / 2 - centerX * targetZoom),
        y: Math.round(el.clientHeight / 2 - centerY * targetZoom),
      });
    },
    [positions],
  );

  useEffect(() => {
    if (viewMode === 'map' && pendingFocusEdgeKey) {
      const target = edges.find((e) => edgeKey(e) === pendingFocusEdgeKey);
      if (target) {
        const timer = window.setTimeout(() => focusEdgeOnMap(target), 60);
        setPendingFocusEdgeKey('');
        return () => window.clearTimeout(timer);
      }
      setPendingFocusEdgeKey('');
    }
  }, [viewMode, pendingFocusEdgeKey, edges, focusEdgeOnMap]);

  // Keyboard shortcuts
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.key === 'Escape') {
        clearSelection();
        return;
      }
      if (isTyping) return;
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        fitAndCenter();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoom((z) => Math.min(2, Math.round((z + 0.15) * 100) / 100));
      } else if (e.key === '-') {
        e.preventDefault();
        setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100));
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clearSelection, fitAndCenter]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  function toggleFullscreen() {
    if (!shellRef.current) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void shellRef.current.requestFullscreen?.();
  }

  function handleExportSvg() {
    const w = canvasSize.width;
    const h = canvasSize.height;
    const edgeLines = edges
      .map((edge) => {
        const from = positions.get(edge.source);
        const to = positions.get(edge.destination);
        if (!from || !to) return '';
        const geom = getEdgePath(from, to);
        if (!geom) return '';
        const dash = edge.relationship === 'OBSERVED' ? '' : 'stroke-dasharray="5 5"';
        const color = edge.relationship === 'OBSERVED' ? '#10b981' : '#94a3b8';
        return `<path d="${geom.d}" fill="none" stroke="${color}" stroke-width="2" ${dash} />`;
      })
      .join('\n');
    const nodeRects = graphNodes
      .map((node) => {
        const p = positions.get(node.id);
        if (!p) return '';
        return `<g transform="translate(${p.x},${p.y})"><rect width="${NODE_W}" height="${NODE_H}" rx="10" fill="#141727" stroke="#343a58" /><text x="14" y="28" fill="#f3f4fb" font-family="Inter,sans-serif" font-size="13" font-weight="600">${node.name}</text><text x="14" y="46" fill="#9aa1be" font-family="Inter,sans-serif" font-size="11">${readable(node.kind)}</text></g>`;
      })
      .join('\n');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#0b0d17" />${edgeLines}${nodeRects}</svg>`;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tracepulse-topology-${namespace || 'all'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleCopyShareLink() {
    const url = new URL(window.location.href);
    if (namespace) url.searchParams.set('ns', namespace);
    if (search) url.searchParams.set('q', search);
    url.searchParams.set('range', timeRange);
    url.searchParams.set('overlay', overlay);
    void navigator.clipboard?.writeText(url.toString());
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  }

  function handleWheel(e: React.WheelEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoom((z) => Math.min(2, Math.max(0.5, Math.round((z + delta) * 100) / 100)));
    } else {
      setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
    }
  }

  function handleCanvasPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    if (target.closest('button') || target.closest('.tp-topo-edge-pill')) return;
    panState.current = { startX: e.clientX, startY: e.clientY, originX: pan.x, originY: pan.y };
    setPanning(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleCanvasPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (dragState.current) {
      const ds = dragState.current;
      const dx = (e.clientX - ds.startX) / zoom;
      const dy = (e.clientY - ds.startY) / zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) ds.moved = true;
      setOverrides((prev) => {
        const next = new Map(prev);
        const rawX = ds.originX + dx;
        const rawY = ds.originY + dy;
        next.set(ds.id, {
          x: snapToGrid ? Math.round(rawX / 20) * 20 : Math.round(rawX),
          y: snapToGrid ? Math.round(rawY / 20) * 20 : Math.round(rawY),
        });
        return next;
      });
      return;
    }
    if (panState.current) {
      const ps = panState.current;
      setPan({ x: ps.originX + (e.clientX - ps.startX), y: ps.originY + (e.clientY - ps.startY) });
    }
  }

  function handleCanvasPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (dragState.current) {
      const ds = dragState.current;
      dragState.current = null;
      setDraggingId(null);
      if (!ds.moved) {
        setSelectedEdgeKey('');
        setSelectedNodeId(ds.id);
      }
      return;
    }
    if (panState.current) {
      const ps = panState.current;
      const moved = Math.abs(e.clientX - ps.startX) > 4 || Math.abs(e.clientY - ps.startY) > 4;
      panState.current = null;
      setPanning(false);
      if (!moved) clearSelection();
    }
  }

  function handleNodePointerDown(e: React.PointerEvent<HTMLButtonElement>, nodeId: string) {
    if (e.button !== 0 || lockPositions) return;
    const pos = positions.get(nodeId);
    if (!pos) return;
    e.stopPropagation();
    dragState.current = { id: nodeId, startX: e.clientX, startY: e.clientY, originX: pos.x, originY: pos.y, moved: false };
    setDraggingId(nodeId);
    canvasRef.current?.setPointerCapture(e.pointerId);
  }

  function nodeOverlayBadge(nodeId: string) {
    const m = nodeMetrics.get(nodeId);
    if (!m) return null;
    if (overlay === 'latency' && m.p95 != null) return `${format.format(m.p95)}ms`;
    if (overlay === 'throughput' && m.rps != null) return `${format.format(m.rps)}/s`;
    if (overlay === 'error' && m.err != null) return `${format.format(m.err * 100)}%`;
    return null;
  }

  const displayMetric = (value: number | null, unit: string) =>
    value == null ? 'No data' : `${format.format(value)}${unit}`;

  const miniW = 148;
  const miniH = 84;
  const miniScale = Math.min(miniW / canvasSize.width, miniH / canvasSize.height);
  const showNoTrafficBanner = data && stats.observedCount === 0 && !simulateTraffic && !bannerDismissed;

  return (
    <div ref={shellRef} className="tp-topo-shell">
      {/* Compact single-row toolbar */}
      <div className="tp-topo-toolbar">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-1 text-base font-semibold tracking-tight text-white">Service Topology</h1>
          {data && (
            <>
              <span className="tp-topo-kpi-chip"><strong>{stats.nodes}</strong> nodes</span>
              <span className="tp-topo-kpi-chip"><strong>{stats.links}</strong> links</span>
              {stats.degraded > 0 && <StatusBadge dot tone="danger">{stats.degraded} degraded</StatusBadge>}
              {stats.observedCount > 0 && (
                <StatusBadge dot tone={simulateTraffic ? 'primary' : 'success'}>
                  {format.format(stats.totalRps)} req/s{simulateTraffic ? ' (sim)' : ''}
                </StatusBadge>
              )}
              <button
                type="button"
                aria-pressed={onlyUnhealthy}
                onClick={() => setOnlyUnhealthy((v) => !v)}
                className="tp-topo-chip-toggle"
              >
                Unhealthy only
              </button>
              <button
                type="button"
                aria-pressed={onlyIsolated}
                onClick={() => setOnlyIsolated((v) => !v)}
                className="tp-topo-chip-toggle"
              >
                Isolated
              </button>
              <button
                type="button"
                aria-pressed={hideObsLinks}
                onClick={() => setHideObsLinks((v) => !v)}
                className="tp-topo-chip-toggle"
              >
                Hide obs links
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data && (
            <>
              <select
                aria-label="Namespace"
                className="tp-input rounded-lg border px-2.5 py-1 text-xs"
                style={{ minBlockSize: '34px' }}
                value={data.namespace ?? ''}
                onChange={(event) => {
                  clearSelection();
                  setOverrides(new Map());
                  setHasAutoCentered(false);
                  setNamespace(event.target.value);
                }}
              >
                {data.namespaces.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>

              <span className="tp-search w-60 sm:w-64" style={{ minHeight: '34px' }}>
                <Search size={14} aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="search"
                  placeholder="Service or workload name"
                  aria-label="Filter services"
                  style={{ minHeight: '32px', fontSize: '0.78rem' }}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </span>

              <select
                aria-label="Relationship filter"
                className="tp-input rounded-lg border px-2 py-1 text-xs"
                style={{ minBlockSize: '34px' }}
                value={source}
                onChange={(event) => setSource(event.target.value)}
              >
                <option value="">All links</option>
                <option value="CONFIGURED">Configured</option>
                <option value="OBSERVED">Observed</option>
              </select>

              <select
                aria-label="Metric overlay"
                className="tp-input rounded-lg border px-2 py-1 text-xs"
                style={{ minBlockSize: '34px' }}
                value={overlay}
                onChange={(e) => setOverlay(e.target.value as OverlayMode)}
              >
                {OVERLAY_MODES.map((m) => <option key={m.value} value={m.value}>Overlay: {m.label}</option>)}
              </select>

              <select
                aria-label="Time range"
                className="tp-input rounded-lg border px-2 py-1 text-xs"
                style={{ minBlockSize: '34px' }}
                value={timeRange}
                onChange={(e) => setTimeRange(e.target.value as TimeRange)}
              >
                {TIME_RANGES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>

              <PresetSwitcher<TopologyPresetData>
                storageKey={TOPO_PRESETS_KEY}
                builtIns={TOPO_BUILT_IN_PRESETS}
                activeId={activePresetId}
                dirty={overrides.size > 0}
                getCurrentData={() => ({
                  layout: groupMode,
                  overrides: Object.fromEntries(overrides.entries()),
                  zoom,
                  pan,
                  namespace,
                  overlay,
                  foldedLanes: [...foldedLanes],
                  hideObsLinks,
                })}
                onApply={(preset) => {
                  setActivePresetId(preset.id);
                  setGroupMode(preset.data.layout);
                  setOverrides(new Map(Object.entries(preset.data.overrides ?? {})));
                  setNamespace(preset.data.namespace ?? '');
                  setOverlay(preset.data.overlay ?? 'health');
                  setFoldedLanes(new Set(preset.data.foldedLanes ?? []));
                  setHideObsLinks(Boolean(preset.data.hideObsLinks));
                  if (preset.data.zoom) setZoom(preset.data.zoom);
                  if (Object.keys(preset.data.overrides ?? {}).length > 0 && preset.data.pan) {
                    setPan(preset.data.pan);
                  } else {
                    setHasAutoCentered(false);
                  }
                }}
              />
              <select
                aria-label="Graph layout"
                className="tp-input rounded-lg border px-2 py-1 text-xs"
                style={{ minBlockSize: '34px' }}
                value={groupMode}
                onChange={(e) => {
                  setOverrides(new Map());
                  setHasAutoCentered(false);
                  setGroupMode(e.target.value as GroupingMode);
                }}
              >
                {LAYOUT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>Layout: {opt.label}</option>
                ))}
              </select>
              {overrides.size > 0 && <StatusBadge dot tone="warning">Modified</StatusBadge>}

              <div className="tp-topo-segmented" role="group" aria-label="View mode">
                <button type="button" aria-pressed={viewMode === 'map'} onClick={() => setViewMode('map')}>
                  <MapIcon size={13} aria-hidden="true" />
                  Map
                </button>
                <button type="button" aria-pressed={viewMode === 'table'} onClick={() => setViewMode('table')}>
                  <Table2 size={13} aria-hidden="true" />
                  Table
                </button>
              </div>

              <div className="tp-topo-split" role="group" aria-label="Refresh controls">
                <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()} title="Refresh topology">
                  <RefreshCw size={13} className={query.isFetching ? 'animate-spin' : ''} aria-hidden="true" />
                  Refresh
                </button>
                <select aria-label="Auto-refresh interval" value={refreshMs} onChange={(e) => setRefreshMs(Number(e.target.value))}>
                  {REFRESH_OPTIONS.map((opt) => <option key={opt.ms} value={opt.ms}>{opt.label}</option>)}
                </select>
              </div>

              <button
                type="button"
                className="tp-icon-button h-8 w-8"
                onClick={handleExportSvg}
                title="Export topology as SVG"
                aria-label="Export topology as SVG"
              >
                <Download size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="tp-icon-button h-8 w-8"
                onClick={handleCopyShareLink}
                title={copiedLink ? 'Link copied!' : 'Copy shareable link'}
                aria-label="Copy shareable link"
              >
                {copiedLink ? <Check size={14} style={{ color: 'var(--tp-signal)' }} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Docked warning / simulated-flow strip (never overlaps canvas column headers) */}
      {showNoTrafficBanner && (
        <div className="tp-topo-banner-strip" role="status">
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>No live traffic in the {TIME_RANGES.find((t) => t.value === timeRange)?.label.toLowerCase()} — check telemetry agent or preview animated request flow.</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="tp-button tp-button-primary min-h-7 px-2.5 text-xs"
              onClick={() => setSimulateTraffic(true)}
            >
              <Play size={12} aria-hidden="true" />
              Preview simulated traffic
            </button>
            <button
              type="button"
              aria-label="Dismiss notice"
              onClick={() => setBannerDismissed(true)}
              className="inline-flex h-6 w-6 items-center justify-center rounded hover:opacity-80"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {data && simulateTraffic && (
        <div className="tp-topo-banner-strip" data-simulated="true" role="status">
          <div className="flex items-center gap-2">
            <Zap size={14} aria-hidden="true" />
            <span>Showing simulated request flow preview (RPS, latency, and error overlays). Real telemetry will replace this when available.</span>
          </div>
          <button type="button" className="tp-button min-h-7 px-2.5 text-xs" onClick={() => setSimulateTraffic(false)}>
            <Square size={11} aria-hidden="true" />
            Stop simulation
          </button>
        </div>
      )}

      {!clusterId && (
        <EmptyState
          icon={<Network size={20} />}
          title="No cluster selected"
          description="Select a cluster in the top bar to explore its service topology and request flow."
        />
      )}

      {clusterId && (query.isPending || (query.isFetching && !data)) && (
        <PanelSkeleton rows={6} label="Discovering topology…" />
      )}

      {query.error && (
        <div role="alert" className="tp-notice border-rose-500/30 bg-rose-950/30 text-rose-200">
          <span>{query.error.message}</span>
          <button type="button" className="tp-button" onClick={() => void query.refetch()}>Retry</button>
        </div>
      )}

      {data && viewMode === 'map' && (
        graphNodes.length > 0 ? (
          <div className="tp-topo-stage">
            {/* Semantic system-design legend (shifts left cleanly when inspector drawer opens) */}
            <div
              className="tp-topo-legend"
              aria-hidden="true"
              style={{
                right: drawerOpen ? 'calc(min(23rem, 92%) + 0.85rem)' : '0.85rem',
                transition: 'right 240ms var(--tp-ease)',
              }}
            >
              <span className="inline-flex items-center gap-1"><span className="h-2.5 w-1 rounded-sm" style={{ background: '#38bdf8' }} />Gateway / Service</span>
              <span className="inline-flex items-center gap-1"><span className="h-2.5 w-1 rounded-sm" style={{ background: 'var(--tp-accent)' }} />Microservice</span>
              <span className="inline-flex items-center gap-1"><span className="h-2.5 w-1 rounded-sm" style={{ background: '#f59e0b' }} />Database</span>
              <span className="inline-flex items-center gap-1"><span className="h-2.5 w-1 rounded-sm" style={{ background: '#a855f7' }} />Messaging</span>
              <span className="inline-flex items-center gap-1"><span className="h-2.5 w-1 rounded-sm" style={{ background: '#14b8a6' }} />Observability</span>
              <span className="opacity-40">|</span>
              <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: 'var(--tp-signal)' }} />Healthy</span>
              <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: 'var(--tp-warning)' }} />Warn</span>
              <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: 'var(--tp-danger)' }} />Error</span>
            </div>

            <div
              ref={canvasRef}
              role="region"
              aria-label="Scrollable service graph"
              tabIndex={0}
              data-panning={panning}
              className="tp-topo-canvas"
              onWheel={handleWheel}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onMouseLeave={() => setHoveredNodeId('')}
            >
              <div
                className="tp-topo-world"
                style={{
                  width: canvasSize.width,
                  height: canvasSize.height,
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                }}
              >
                {/* Architecture Swimlane Containers */}
                {groupMode === 'swimlanes' &&
                  base.swimlanes.map((lane) => {
                    const meta = SWIMLANES.find((l) => l.id === lane.id)!;
                    const LaneIcon = meta.icon;
                    return (
                      <div
                        key={lane.id}
                        data-lane={lane.id}
                        className="tp-topo-swimlane"
                        style={{ left: lane.x, width: lane.width, height: lane.height }}
                      >
                        {lane.folded ? (
                          <div className="tp-topo-swimlane-folded">
                            <button
                              type="button"
                              aria-label={`Expand ${lane.title}`}
                              onClick={() => toggleFoldLane(lane.id)}
                              className="inline-flex h-6 w-6 items-center justify-center rounded border text-slate-300 hover:text-white"
                              style={{ borderColor: 'var(--tp-border-strong)', background: 'var(--tp-surface)' }}
                            >
                              +
                            </button>
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: lane.degraded > 0 ? 'var(--tp-danger)' : 'var(--tp-signal)' }}
                            />
                            <span className="tp-vertical-label">{lane.title} ({lane.count})</span>
                          </div>
                        ) : (
                          <div className="tp-topo-swimlane-header">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <LaneIcon size={12} style={{ color: meta.color }} aria-hidden="true" />
                              <span className="truncate">{lane.title}</span>
                              <span
                                className="rounded-full px-1.5 py-px text-[10px] tabular-nums"
                                style={{ background: 'var(--tp-surface)', color: 'var(--tp-text)' }}
                              >
                                {lane.count}
                              </span>
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: lane.degraded > 0 ? 'var(--tp-danger)' : 'var(--tp-signal)' }}
                                title={lane.degraded > 0 ? `${lane.degraded} degraded` : 'All healthy'}
                              />
                            </span>
                            <button
                              type="button"
                              aria-label={`Collapse ${lane.title}`}
                              onClick={() => toggleFoldLane(lane.id)}
                              className="inline-flex h-5 w-5 items-center justify-center rounded border text-xs leading-none text-slate-300 hover:text-white"
                              style={{ borderColor: 'var(--tp-border-strong)', background: 'var(--tp-surface)' }}
                            >
                              −
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}

                {groupMode === 'hierarchical' &&
                  base.columns.map((col) => (
                    <div key={col.rank} className="tp-topo-column-label" style={{ left: col.x }}>
                      {col.title}
                    </div>
                  ))}

                <svg width={canvasSize.width} height={canvasSize.height} className="pointer-events-none absolute inset-0" aria-hidden="true">
                  <defs>
                    <marker id="tp-arrow-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 L9 5 L0 9 Z" fill="var(--tp-accent)" /></marker>
                    <marker id="tp-arrow-success" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 L9 5 L0 9 Z" fill="var(--tp-signal)" /></marker>
                    <marker id="tp-arrow-warning" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 L9 5 L0 9 Z" fill="var(--tp-warning)" /></marker>
                    <marker id="tp-arrow-danger" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 L9 5 L0 9 Z" fill="var(--tp-danger)" /></marker>
                    <marker id="tp-arrow-muted" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 L9 5 L0 9 Z" fill="var(--tp-muted)" /></marker>
                  </defs>

                  {edges.map((edge) => {
                    const from = positions.get(edge.source);
                    const to = positions.get(edge.destination);
                    if (!from || !to || edge.source === edge.destination) return null;
                    const geom = getEdgePath(from, to);
                    if (!geom) return null;

                    const key = edgeKey(edge);
                    const isObserved = edge.relationship === 'OBSERVED';
                    const isConnected = focus ? focus.connectedEdges.has(key) : false;
                    const isDimmed = Boolean(focus && !isConnected);
                    const state = edgeSemanticState(edge, overlay);
                    const rpsRatio = isObserved && edge.requestsPerSecond != null ? edge.requestsPerSecond / maxRps : 0.25;
                    const strokeWidth = isConnected ? Math.max(2.6, 2 + rpsRatio * 2.4) : isObserved ? Math.max(1.8, 1.4 + rpsRatio * 2.2) : 1.4;
                    const flowDuration = `${Math.max(0.7, 2.2 - rpsRatio * 1.3).toFixed(2)}s`;

                    const stroke = isConnected && state === 'muted' ? 'var(--tp-accent)' : edgeColorForState(state);
                    const marker = isConnected && state === 'muted' ? 'url(#tp-arrow-accent)' : state === 'danger' ? 'url(#tp-arrow-danger)' : state === 'warning' ? 'url(#tp-arrow-warning)' : state === 'success' ? 'url(#tp-arrow-success)' : 'url(#tp-arrow-muted)';

                    const isObsEdge = obsNodeIds.has(edge.source) || obsNodeIds.has(edge.destination);
                    const hideForGrid = groupMode === 'grid' && !isConnected;
                    const baseOpacity = hideForGrid ? 0 : isDimmed ? 0.2 : isObsEdge && !isConnected ? 0.42 : 1;

                    return (
                      <g key={key} opacity={baseOpacity} style={{ transition: 'opacity 180ms ease' }}>
                        <path d={geom.d} fill="none" stroke={stroke} strokeWidth={strokeWidth} strokeDasharray={isObserved ? undefined : '5 5'} strokeOpacity={isObserved ? 0.35 : 0.55} markerEnd={marker} />
                        {animateFlow && (isObserved || isConnected) && (
                          <>
                            <path d={geom.d} fill="none" stroke={stroke} strokeWidth={Math.max(1.8, strokeWidth - 0.3)} strokeLinecap="round" className="tp-topo-edge-flow" style={{ '--tp-flow-duration': flowDuration } as React.CSSProperties} />
                            <circle r={isConnected ? 4 : 3} fill={stroke}>
                              <animateMotion dur={flowDuration} repeatCount="indefinite" path={geom.d} />
                            </circle>
                          </>
                        )}
                      </g>
                    );
                  })}
                </svg>

                {edges.map((edge) => {
                  if (edge.relationship !== 'OBSERVED') return null;
                  const from = positions.get(edge.source);
                  const to = positions.get(edge.destination);
                  if (!from || !to || edge.source === edge.destination) return null;
                  const geom = getEdgePath(from, to);
                  if (!geom) return null;

                  const key = edgeKey(edge);
                  const state = edgeSemanticState(edge, overlay);
                  const isConnected = focus ? focus.connectedEdges.has(key) : false;
                  const isDimmed = Boolean(focus && !isConnected);
                  const pillText =
                    overlay === 'latency' && edge.p95LatencyMs != null
                      ? `${format.format(edge.p95LatencyMs)}ms`
                      : overlay === 'error' && edge.errorRatio != null
                        ? `${format.format(edge.errorRatio * 100)}% err`
                        : edge.requestsPerSecond != null
                          ? `${format.format(edge.requestsPerSecond)}/s`
                          : null;
                  if (!pillText) return null;

                  return (
                    <button
                      type="button"
                      key={`pill-${key}`}
                      className="tp-topo-edge-pill"
                      data-highlighted={isConnected}
                      data-dimmed={isDimmed}
                      data-tone={state === 'danger' ? 'danger' : state === 'warning' ? 'warning' : undefined}
                      style={{ left: geom.midX, top: geom.midY }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedNodeId('');
                        setSelectedEdgeKey(key);
                      }}
                    >
                      {pillText}
                    </button>
                  );
                })}

                {graphNodes.map((node) => {
                  if (base.hiddenIds.has(node.id)) return null;
                  const position = positions.get(node.id);
                  if (!position) return null;
                  const semantic = detectNodeRole(node);
                  const Icon = semantic.icon;
                  const palette = rolePalette[semantic.role];
                  const k8sTag = kindShort[node.kind] ?? node.kind.toLowerCase().slice(0, 4);
                  const isSelected = node.id === selectedNodeId;
                  const isConnected = focus ? focus.connectedNodes.has(node.id) && !isSelected : false;
                  const isDimmed = Boolean(focus && !focus.connectedNodes.has(node.id));
                  const badge = nodeOverlayBadge(node.id);

                  return (
                    <button
                      type="button"
                      key={node.id}
                      aria-pressed={isSelected}
                      aria-label={`${node.name}, ${semantic.label}, ${readable(node.health)}`}
                      data-kind={node.kind}
                      data-role={semantic.role}
                      data-selected={isSelected}
                      data-connected={isConnected}
                      data-dimmed={isDimmed}
                      data-dragging={draggingId === node.id}
                      className="tp-topo-node"
                      style={{ left: position.x, top: position.y }}
                      onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                      onMouseEnter={() => { if (!draggingId) setHoveredNodeId(node.id); }}
                      onMouseLeave={() => setHoveredNodeId('')}
                      title={`${node.name} — ${semantic.label} (${readable(node.kind)}${node.namespace ? ` · ${node.namespace}` : ''})`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className="inline-grid h-[30px] w-[30px] shrink-0 place-items-center rounded-lg border"
                            style={{ borderColor: palette.border, background: palette.bg, color: palette.color }}
                          >
                            <Icon size={15} aria-hidden="true" />
                          </span>
                          <div className="min-w-0">
                            <strong className="block whitespace-nowrap text-[13px] font-semibold leading-tight text-white">
                              {middleTruncate(node.name, 20)}
                            </strong>
                            <small className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap text-[11px] text-slate-400">
                              <span>{semantic.label}</span>
                              <span
                                className="rounded px-1 py-px font-mono text-[9px] uppercase tracking-wide"
                                style={{ background: 'var(--tp-surface-elevated)', color: 'var(--tp-muted)' }}
                              >
                                {k8sTag}
                              </span>
                            </small>
                          </div>
                        </div>
                        {badge ? (
                          <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums" style={{ background: 'var(--tp-surface-elevated)', color: 'var(--tp-text)' }}>
                            {badge}
                          </span>
                        ) : (
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: healthColor(node.health) }} />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Bottom-left zoom & canvas controls */}
            <div className="tp-topo-controls-overlay" aria-label="Map controls">
              <button type="button" className="tp-button min-h-8 px-2.5 text-xs" aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100))}>−</button>
              <button type="button" className="tp-button min-h-8 px-2.5 text-xs tabular-nums" aria-label="Reset zoom" onClick={fitAndCenter}>{Math.round(zoom * 100)}%</button>
              <button type="button" className="tp-button min-h-8 px-2.5 text-xs" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.15) * 100) / 100))}>+</button>
              <button type="button" className="tp-button min-h-8 px-2.5 text-xs" title="Fit & center (F)" onClick={fitAndCenter}>Fit</button>
              <button
                type="button"
                className={`tp-button min-h-8 px-2.5 text-xs ${snapToGrid ? 'tp-button-primary' : ''}`}
                aria-pressed={snapToGrid}
                title="Snap dragged nodes to 20px grid"
                onClick={() => setSnapToGrid((v) => !v)}
              >
                <Grid size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`tp-button min-h-8 px-2.5 text-xs ${lockPositions ? 'tp-button-primary' : ''}`}
                aria-pressed={lockPositions}
                title={lockPositions ? 'Unlock node positions' : 'Lock node positions'}
                onClick={() => setLockPositions((v) => !v)}
              >
                {lockPositions ? <Lock size={13} aria-hidden="true" /> : <Unlock size={13} aria-hidden="true" />}
              </button>
              <button
                type="button"
                className={`tp-button min-h-8 px-2.5 text-xs ${animateFlow ? 'tp-button-primary' : ''}`}
                aria-pressed={animateFlow}
                onClick={() => setAnimateFlow((v) => !v)}
              >
                <Zap size={13} aria-hidden="true" />
                Flow
              </button>
              {overrides.size > 0 && (
                <button type="button" className="tp-button min-h-8 px-2.5 text-xs" title="Reset node positions" onClick={() => setOverrides(new Map())}>
                  <RotateCcw size={13} aria-hidden="true" />
                </button>
              )}
              <button type="button" className="tp-button min-h-8 px-2.5 text-xs" aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} onClick={toggleFullscreen}>
                {isFullscreen ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
              </button>
            </div>

            {/* Bottom-right minimap */}
            <div className="tp-topo-minimap" aria-hidden="true">
              <svg width={miniW} height={miniH} style={{ display: 'block' }}>
                {edges.map((edge) => {
                  const from = positions.get(edge.source);
                  const to = positions.get(edge.destination);
                  if (!from || !to) return null;
                  return (
                    <line
                      key={`mm-${edgeKey(edge)}`}
                      x1={(from.x + NODE_W / 2) * miniScale}
                      y1={(from.y + NODE_H / 2) * miniScale}
                      x2={(to.x + NODE_W / 2) * miniScale}
                      y2={(to.y + NODE_H / 2) * miniScale}
                      stroke="var(--tp-border-strong)"
                      strokeWidth={1}
                    />
                  );
                })}
                {graphNodes.map((node) => {
                  const pos = positions.get(node.id);
                  if (!pos) return null;
                  return (
                    <rect
                      key={`mm-n-${node.id}`}
                      x={pos.x * miniScale}
                      y={pos.y * miniScale}
                      width={Math.max(4, NODE_W * miniScale)}
                      height={Math.max(3, NODE_H * miniScale)}
                      rx={1.5}
                      fill={node.id === selectedNodeId ? 'var(--tp-accent)' : healthColor(node.health)}
                      opacity={focus && !focus.connectedNodes.has(node.id) ? 0.25 : 0.9}
                    />
                  );
                })}
              </svg>
            </div>

            {/* Slide-over Inspector Drawer */}
            <aside className="tp-topo-drawer" data-open={drawerOpen} aria-label="Service inspector" aria-hidden={!drawerOpen}>
              {selectedNode && (
                <NodeInspector
                  node={selectedNode}
                  edges={effectiveEdges}
                  cluster={clusterId}
                  workloads={workloads}
                  traceMode={traceMode}
                  setTraceMode={setTraceMode}
                  onSelectNode={(id) => {
                    setSelectedEdgeKey('');
                    setSelectedNodeId(id);
                  }}
                  onSelectEdge={(key) => {
                    setSelectedNodeId('');
                    setSelectedEdgeKey(key);
                  }}
                  onClose={clearSelection}
                />
              )}
              {selectedEdge && !selectedNode && (
                <EdgeInspector
                  edge={selectedEdge}
                  onSelectNode={(id) => {
                    setSelectedEdgeKey('');
                    setSelectedNodeId(id);
                  }}
                  onClose={clearSelection}
                />
              )}
            </aside>
          </div>
        ) : (
          <EmptyState
            icon={<Network size={20} />}
            title="No matching topology nodes"
            description="Try clearing your search or status filter chips."
            action={
              <button
                type="button"
                className="tp-button"
                onClick={() => { setSearch(''); setOnlyUnhealthy(false); setOnlyIsolated(false); }}
              >
                Clear filters
              </button>
            }
          />
        )
      )}

      {data && viewMode === 'table' && (
        <section className="tp-panel space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-white">Service relationships</h2>
            <span className="text-xs text-slate-400">Click any row to pan, zoom, and highlight it on the map</span>
          </div>
          {edges.length ? (
            <div tabIndex={0} role="region" aria-label="Service relationships table" className="table-wrapper rounded-lg border" style={{ borderColor: 'var(--tp-border)' }}>
              <table className="tp-table text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase tracking-wider" style={{ borderColor: 'var(--tp-border)' }}>
                    {['Source', 'Destination', 'Discovery', 'Requests/s', 'Errors', 'P95 latency'].map((name) => (
                      <th key={name} scope="col" className="px-4 py-3 font-semibold">{name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--tp-border)' }}>
                  {edges.map((edge) => {
                    const key = edgeKey(edge);
                    const state = edgeSemanticState(edge, overlay);
                    const errPct = edge.errorRatio == null ? null : edge.errorRatio * 100;
                    return (
                      <tr
                        key={key}
                        className="cursor-pointer transition-colors"
                        onClick={() => {
                          setSelectedNodeId('');
                          setSelectedEdgeKey(key);
                          setPendingFocusEdgeKey(key);
                          setViewMode('map');
                        }}
                      >
                        <th scope="row" className="px-4 py-3 font-medium text-white">{shortLabel(edge.source)}</th>
                        <td data-label="Destination" className="px-4 py-3">
                          <span className="inline-flex items-center gap-2 text-slate-300">
                            <ArrowRight size={13} className="shrink-0 text-slate-400" aria-hidden="true" />
                            {shortLabel(edge.destination)}
                          </span>
                        </td>
                        <td data-label="Discovery" className="px-4 py-3">
                          <StatusBadge tone={edge.relationship === 'OBSERVED' ? 'success' : 'neutral'}>
                            <span className="capitalize">{readable(edge.discoveredBy)}</span>
                          </StatusBadge>
                        </td>
                        <td data-label="Requests/s" className="px-4 py-3 tabular-nums text-slate-300">
                          {edge.relationship === 'CONFIGURED' ? 'No traffic' : displayMetric(edge.requestsPerSecond, '')}
                        </td>
                        <td
                          data-label="Errors"
                          className="px-4 py-3 tabular-nums font-medium"
                          style={{ color: state === 'danger' ? 'var(--tp-danger-text)' : state === 'warning' ? 'var(--tp-warning-text)' : undefined }}
                        >
                          {edge.relationship === 'CONFIGURED' ? 'No traffic' : displayMetric(errPct, '%')}
                        </td>
                        <td data-label="P95 latency" className="px-4 py-3 tabular-nums text-slate-300">
                          {edge.relationship === 'CONFIGURED' ? 'No traffic' : displayMetric(edge.p95LatencyMs, ' ms')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState icon={<Network size={20} />} title="No matching dependency relationships" description="Adjust your filters or check that telemetry is enabled." />
          )}
        </section>
      )}
    </div>
  );
}
