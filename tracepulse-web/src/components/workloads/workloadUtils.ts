import type { PodSummary, Workload } from '../../types/api';

export type WorkloadKindTab = 'ALL' | 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'CronJob';
export type WorkloadStatusFilter = 'ALL' | 'HEALTHY' | 'DEGRADED' | 'RESTARTS' | 'AUTOSCALED';
export type WorkloadSortField = 'name' | 'namespace' | 'replicas' | 'cpu' | 'restarts' | 'image' | 'age';

export function normalizeKind(kind: string | null | undefined): string {
  if (!kind) return 'Deployment';
  const k = kind.toLowerCase();
  if (k === 'statefulset' || k === 'statefulsets') return 'StatefulSet';
  if (k === 'daemonset' || k === 'daemonsets') return 'DaemonSet';
  if (k === 'cronjob' || k === 'cronjobs') return 'CronJob';
  return 'Deployment';
}

export function shortKindLabel(kind: string): string {
  switch (normalizeKind(kind)) {
    case 'StatefulSet':
      return 'STS';
    case 'DaemonSet':
      return 'DS';
    case 'CronJob':
      return 'CJ';
    default:
      return 'DEP';
  }
}

export function formatRelativeAge(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const ms = Date.now() - new Date(isoDate).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

export function formatMemoryCompact(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} Gi`;
  if (mb >= 1) return `${Math.round(mb)} Mi`;
  return `${Math.round(bytes / 1024)} Ki`;
}

export function formatCpuCompact(percent: number | null | undefined): string {
  if (percent == null || !Number.isFinite(percent)) return '—';
  return `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}

export function shortenImage(image: string | null | undefined): string {
  if (!image) return 'n/a';
  const parts = image.split('/');
  return parts.length > 2 ? parts.slice(-2).join('/') : image;
}

export function isHealthy(w: Workload): boolean {
  if (w.desiredReplicas === 0) return true;
  return w.readyReplicas >= w.desiredReplicas;
}

export function buildWorkloadYaml(w: Workload, pods?: PodSummary[]): string {
  const kind = normalizeKind(w.kind);
  const apiVersion = kind === 'CronJob' ? 'batch/v1' : 'apps/v1';
  const image = w.image || 'unknown:latest';
  const lines = [
    `apiVersion: ${apiVersion}`,
    `kind: ${kind}`,
    `metadata:`,
    `  name: ${w.name}`,
    `  namespace: ${w.namespace}`,
    ...(w.uid ? [`  uid: ${w.uid}`] : []),
    `  labels:`,
    `    app.kubernetes.io/name: ${w.name}`,
    `    app.kubernetes.io/managed-by: tracepulse`,
    `  annotations:`,
    `    tracepulse.io/last-observed: "${w.updatedAt}"`,
    `spec:`,
    ...(kind === 'DaemonSet' || kind === 'CronJob' ? [] : [`  replicas: ${w.desiredReplicas}`]),
    `  selector:`,
    `    matchLabels:`,
    `      app: ${w.name}`,
    `  template:`,
    `    metadata:`,
    `      labels:`,
    `        app: ${w.name}`,
    `    spec:`,
    `      containers:`,
    `        - name: ${w.name}`,
    `          image: ${image}`,
    `          imagePullPolicy: IfNotPresent`,
    `status:`,
    `  replicas: ${w.desiredReplicas}`,
    `  readyReplicas: ${w.readyReplicas}`,
    `  availableReplicas: ${w.availableReplicas}`,
  ];
  if (pods && pods.length > 0) {
    lines.push(`  # Observed pods (${pods.length}):`);
    for (const p of pods.slice(0, 6)) {
      lines.push(`  # - ${p.name} (${p.phase}, restarts=${p.restarts}, node=${p.nodeName || 'pending'})`);
    }
  }
  return lines.join('\n');
}
