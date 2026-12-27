export type Service = {
  source: string;
  name: string;
  state: string;
  health: string;
  restarts: number;
  ports: number[];
  image?: string;
  cpuPercent?: number;
  memoryMb?: number;
  memoryLimitMb?: number;
};

export type Check = {
  name: string;
  status: number;
  failures: number;
  target?: string;
  external?: boolean;
};

export type Host = {
  id: string;
  name: string;
  reportedAt: string | null;
  stale: boolean;
  snapshot: { services: Service[]; checks?: Check[] } | null;
};

export type Credential = { id: string; token: string };

export type HostEnvironment = 'prod' | 'staging' | 'dev';
export type RuntimeMode = 'systemd' | 'compose' | 'docker';
export type HostStatus = 'Online' | 'Degraded' | 'Offline';

export type HostMeta = {
  environment: HostEnvironment;
  runtime: RuntimeMode;
  os: string;
  kernel: string;
  ip: string;
  region: string;
  uptime: string;
  agentVersion: string;
  cpuPercent: number;
  memoryPercent: number;
  diskPercent: number;
  cpuHistory: number[];
  memoryHistory: number[];
  diskHistory: number[];
  loadAvg: string;
  networkRxMbps: number;
  networkTxMbps: number;
  isDemo?: boolean;
  logs?: { ts: string; level: 'INFO' | 'WARN' | 'ERROR'; unit: string; message: string }[];
};

export type EnrichedHost = Host & {
  meta: HostMeta;
  status: HostStatus;
  dockerRunning: number;
  dockerStopped: number;
  dockerUnhealthy: number;
  systemdActive: number;
  systemdFailed: number;
  heartbeatLabel: string;
};

export type DowntimeAlertSettings = {
  heartbeatMissing: boolean;
  heartbeatThresholdSec: number;
  containerUnhealthy: boolean;
  diskUsageHigh: boolean;
  diskThresholdPct: number;
  destination: string;
};

export const DEFAULT_ALERT_SETTINGS: DowntimeAlertSettings = {
  heartbeatMissing: true,
  heartbeatThresholdSec: 60,
  containerUnhealthy: true,
  diskUsageHigh: true,
  diskThresholdPct: 85,
  destination: 'default-smtp',
};

const ALERT_STORAGE_KEY = 'tracepulse_host_downtime_alerts';
const HOST_META_KEY = 'tracepulse_host_meta';

export function loadAlertSettings(): DowntimeAlertSettings {
  try {
    const raw = localStorage.getItem(ALERT_STORAGE_KEY);
    if (!raw) return DEFAULT_ALERT_SETTINGS;
    return { ...DEFAULT_ALERT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_ALERT_SETTINGS;
  }
}

export function saveAlertSettings(settings: DowntimeAlertSettings) {
  try {
    localStorage.setItem(ALERT_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export function loadHostTags(): Record<string, { environment?: HostEnvironment; runtime?: RuntimeMode }> {
  try {
    const raw = localStorage.getItem(HOST_META_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveHostTag(hostId: string, environment: HostEnvironment, runtime: RuntimeMode) {
  try {
    const current = loadHostTags();
    current[hostId] = { environment, runtime };
    localStorage.setItem(HOST_META_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
}

function sparkSeries(base: number, seed: number, spread = 12): number[] {
  const pts: number[] = [];
  for (let i = 0; i < 16; i++) {
    const wave = Math.sin((i + seed) * 0.65) * (spread * 0.55) + Math.cos((i * 1.3 + seed) * 0.4) * (spread * 0.35);
    pts.push(Math.max(4, Math.min(98, Math.round(base + wave))));
  }
  pts[pts.length - 1] = Math.max(2, Math.min(99, Math.round(base)));
  return pts;
}

export function relativeSeconds(iso: string | null, now: number): string {
  if (!iso) return 'Never';
  const diff = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (diff < 5) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function barTone(pct: number): 'success' | 'warning' | 'danger' {
  if (pct >= 80) return 'danger';
  if (pct >= 65) return 'warning';
  return 'success';
}

export function barColorClass(pct: number): string {
  if (pct >= 80) return 'bg-rose-500';
  if (pct >= 65) return 'bg-amber-400';
  return 'bg-emerald-400';
}

export function textColorForPct(pct: number): string {
  if (pct >= 80) return 'text-rose-300';
  if (pct >= 65) return 'text-amber-300';
  return 'text-emerald-300';
}

export function createDemoHosts(): EnrichedHost[] {
  const now = Date.now();
  const ts = (secsAgo: number) => new Date(now - secsAgo * 1000).toISOString();

  const prodServices: Service[] = [
    { source: 'COMPOSE', name: 'tracepulse-api', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [8080], image: 'ghcr.io/tracepulse/api:2.4.1', cpuPercent: 18.4, memoryMb: 642, memoryLimitMb: 2048 },
    { source: 'COMPOSE', name: 'tracepulse-web', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [80, 443], image: 'ghcr.io/tracepulse/web:2.4.1', cpuPercent: 4.2, memoryMb: 128, memoryLimitMb: 512 },
    { source: 'COMPOSE', name: 'postgres-primary', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [5432], image: 'postgres:16.4-alpine', cpuPercent: 11.7, memoryMb: 1420, memoryLimitMb: 4096 },
    { source: 'COMPOSE', name: 'redis-cache', state: 'RUNNING', health: 'HEALTHY', restarts: 1, ports: [6379], image: 'redis:7.4-alpine', cpuPercent: 2.1, memoryMb: 96, memoryLimitMb: 512 },
    { source: 'COMPOSE', name: 'otel-collector', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [4317, 4318], image: 'otel/opentelemetry-collector:0.112', cpuPercent: 6.8, memoryMb: 284, memoryLimitMb: 1024 },
    { source: 'COMPOSE', name: 'worker-ingest', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [], image: 'ghcr.io/tracepulse/worker:2.4.1', cpuPercent: 9.3, memoryMb: 412, memoryLimitMb: 1024 },
    { source: 'SYSTEMD', name: 'nginx.service', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [80, 443] },
    { source: 'SYSTEMD', name: 'docker.service', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [] },
    { source: 'SYSTEMD', name: 'ssh.service', state: 'RUNNING', health: 'UNCHECKED', restarts: 0, ports: [22] },
    { source: 'SYSTEMD', name: 'node_exporter.service', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [9100] },
    { source: 'SYSTEMD', name: 'cron.service', state: 'RUNNING', health: 'UNCHECKED', restarts: 0, ports: [] },
    { source: 'SYSTEMD', name: 'tracepulse-host.service', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [] },
  ];

  const stagingServices: Service[] = [
    { source: 'COMPOSE', name: 'api-staging', state: 'RUNNING', health: 'HEALTHY', restarts: 1, ports: [8080], image: 'ghcr.io/tracepulse/api:2.5.0-rc1', cpuPercent: 24.5, memoryMb: 810, memoryLimitMb: 2048 },
    { source: 'COMPOSE', name: 'worker-emails', state: 'RUNNING', health: 'UNHEALTHY', restarts: 4, ports: [], image: 'ghcr.io/tracepulse/mailer:1.8.2', cpuPercent: 31.2, memoryMb: 512, memoryLimitMb: 512 },
    { source: 'COMPOSE', name: 'postgres-staging', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [5432], image: 'postgres:16.4-alpine', cpuPercent: 8.4, memoryMb: 920, memoryLimitMb: 2048 },
    { source: 'COMPOSE', name: 'redis-staging', state: 'STOPPED', health: 'UNCHECKED', restarts: 2, ports: [6379], image: 'redis:7.4-alpine', cpuPercent: 0, memoryMb: 0, memoryLimitMb: 256 },
    { source: 'SYSTEMD', name: 'docker.service', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [] },
    { source: 'SYSTEMD', name: 'caddy.service', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [80, 443] },
    { source: 'SYSTEMD', name: 'backup-nightly.service', state: 'FAILED', health: 'UNHEALTHY', restarts: 3, ports: [] },
    { source: 'SYSTEMD', name: 'tracepulse-host.service', state: 'RUNNING', health: 'HEALTHY', restarts: 0, ports: [] },
  ];

  return [
    {
      id: 'demo-prod-web-01',
      name: 'production-web-01',
      reportedAt: ts(4),
      stale: false,
      snapshot: {
        services: prodServices,
        checks: [
          { name: 'api-readyz', status: 200, failures: 0, external: false },
          { name: 'public-site', status: 200, failures: 0, external: true },
        ],
      },
      meta: {
        environment: 'prod',
        runtime: 'compose',
        os: 'Ubuntu 24.04 LTS',
        kernel: '6.8.0-49-generic',
        ip: '10.0.14.22',
        region: 'us-east-1a',
        uptime: '42d 18h 12m',
        agentVersion: 'v1.4.2',
        cpuPercent: 34,
        memoryPercent: 61,
        diskPercent: 48,
        cpuHistory: sparkSeries(34, 3, 14),
        memoryHistory: sparkSeries(61, 7, 8),
        diskHistory: sparkSeries(48, 2, 4),
        loadAvg: '1.14 / 1.08 / 0.96',
        networkRxMbps: 42.6,
        networkTxMbps: 68.4,
        isDemo: true,
        logs: [
          { ts: '12:15:52', level: 'INFO', unit: 'tracepulse-api', message: 'GET /api/v1/hosts 200 OK (6.2ms)' },
          { ts: '12:15:48', level: 'INFO', unit: 'otel-collector', message: 'Flushed 184 spans batch to storage backend' },
          { ts: '12:15:40', level: 'INFO', unit: 'postgres-primary', message: 'checkpoint complete: wrote 42 buffers (0.3%)' },
          { ts: '12:15:31', level: 'INFO', unit: 'nginx.service', message: 'TLS session ticket rotated successfully' },
          { ts: '12:15:20', level: 'INFO', unit: 'tracepulse-host', message: 'Heartbeat delivered (payload 4.8KB, 11ms)' },
        ],
      },
      status: 'Online',
      dockerRunning: 6,
      dockerStopped: 0,
      dockerUnhealthy: 0,
      systemdActive: 6,
      systemdFailed: 0,
      heartbeatLabel: '4s ago',
    },
    {
      id: 'demo-staging-api-02',
      name: 'staging-api-02',
      reportedAt: ts(9),
      stale: false,
      snapshot: {
        services: stagingServices,
        checks: [
          { name: 'staging-readyz', status: 503, failures: 2, external: false },
        ],
      },
      meta: {
        environment: 'staging',
        runtime: 'compose',
        os: 'Debian 12 (Bookworm)',
        kernel: '6.1.0-26-amd64',
        ip: '10.0.22.104',
        region: 'eu-central-1b',
        uptime: '11d 4h 37m',
        agentVersion: 'v1.4.2',
        cpuPercent: 72,
        memoryPercent: 84,
        diskPercent: 81,
        cpuHistory: sparkSeries(72, 11, 18),
        memoryHistory: sparkSeries(84, 5, 9),
        diskHistory: sparkSeries(81, 1, 5),
        loadAvg: '3.42 / 2.89 / 2.15',
        networkRxMbps: 18.2,
        networkTxMbps: 24.9,
        isDemo: true,
        logs: [
          { ts: '12:15:50', level: 'ERROR', unit: 'worker-emails', message: 'OOM proximity warning: RSS 504MB / 512MB limit' },
          { ts: '12:15:44', level: 'WARN', unit: 'staging-readyz', message: 'Health check returned HTTP 503 (2 of 3 failures)' },
          { ts: '12:15:39', level: 'ERROR', unit: 'backup-nightly.service', message: 'Exited with status 1: /var/backups disk usage 81%' },
          { ts: '12:15:28', level: 'WARN', unit: 'redis-staging', message: 'Container stopped cleanly after SIGTERM' },
          { ts: '12:15:18', level: 'INFO', unit: 'tracepulse-host', message: 'Heartbeat delivered (payload 3.9KB, 19ms)' },
        ],
      },
      status: 'Degraded',
      dockerRunning: 3,
      dockerStopped: 1,
      dockerUnhealthy: 1,
      systemdActive: 3,
      systemdFailed: 1,
      heartbeatLabel: '9s ago',
    },
  ];
}

export function enrichHost(host: Host, unavailable: boolean, now: number): EnrichedHost {
  const tags = loadHostTags()[host.id];

  const services = host.snapshot?.services ?? [];
  const docker = services.filter((s) => s.source === 'COMPOSE');
  const systemd = services.filter((s) => s.source !== 'COMPOSE');

  const dockerRunning = docker.filter((s) => s.state === 'RUNNING').length;
  const dockerStopped = docker.filter((s) => s.state !== 'RUNNING').length;
  const dockerUnhealthy = docker.filter((s) => s.health === 'UNHEALTHY').length;
  const systemdActive = systemd.filter((s) => s.state === 'RUNNING').length;
  const systemdFailed = systemd.filter((s) => s.state === 'FAILED' || s.health === 'UNHEALTHY').length;

  const hasFailingCheck = (host.snapshot?.checks ?? []).some((c) => c.failures > 0);
  const isOffline = unavailable || !host.reportedAt || host.stale;
  const isDegraded = !isOffline && (dockerUnhealthy > 0 || dockerStopped > 0 || systemdFailed > 0 || hasFailingCheck);

  const runtime: RuntimeMode = tags?.runtime ?? (docker.length > 0 ? 'compose' : 'systemd');
  const environment: HostEnvironment =
    tags?.environment ??
    (host.name.toLowerCase().includes('stag')
      ? 'staging'
      : host.name.toLowerCase().includes('dev')
        ? 'dev'
        : 'prod');

  return {
    ...host,
    status: isOffline ? 'Offline' : isDegraded ? 'Degraded' : 'Online',
    dockerRunning,
    dockerStopped,
    dockerUnhealthy,
    systemdActive,
    systemdFailed,
    heartbeatLabel: relativeSeconds(host.reportedAt, now),
    meta: {
      environment,
      runtime,
      // The agent reports services and HTTP checks only. Resource charts are demo-only.
      os: '', kernel: '', ip: '', region: '', uptime: '', agentVersion: '',
      cpuPercent: NaN, memoryPercent: NaN, diskPercent: NaN,
      cpuHistory: [], memoryHistory: [], diskHistory: [],
      loadAvg: '', networkRxMbps: NaN, networkTxMbps: NaN,
    },
  };
}
