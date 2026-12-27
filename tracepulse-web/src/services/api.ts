import { useAuthStore } from '../stores/authStore';
import type {
  AuditLog,
  AuthResponse,
  Cluster,
  ClusterMode,
  DatabaseHealth,
  DatabaseTargetHealth,
  NotificationChannel,
  PodSummary,
  ScaleOutcome,
  ScalingEvent,
  Workload,
  WorkloadMetrics,
  Incident,
  ScalingDecision,
  ScalingPolicy,
  StoredScalingPolicy,
} from '../types/api';

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const sessionId = useAuthStore.getState().sessionId;
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (sessionId) headers.set('X-TracePulse-Session', sessionId);
  else if (path === '/api/v1/auth/login' || path === '/api/v1/auth/register') headers.set('X-TracePulse-Session', 'new');

  const response = await fetch(path, { ...init, headers, mode: 'same-origin', redirect: 'error', cache: 'no-store' });
  if (response.status === 401 && sessionId && useAuthStore.getState().sessionId === sessionId) {
    useAuthStore.getState().logout();
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: response.statusText }));
    throw new Error(body.message || `Request failed (${response.status})`);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

export const api = {
  databaseHealth(clusterId: string) {
    return request<DatabaseHealth>(`/api/v1/incidents/database-health/${encodeURIComponent(clusterId)}`);
  },
  databaseTargets(clusterId: string) {
    return request<DatabaseTargetHealth[]>(`/api/v1/incidents/database-health/${encodeURIComponent(clusterId)}/targets`);
  },
  login(email: string, password: string, code: string) {
    return request<AuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, code }),
    });
  },
  options() {
    return request<{ registration: boolean; codeRequired: boolean; direct: boolean }>('/api/v1/auth/options');
  },
  register(payload: { fullName: string; email: string; password: string; organizationName?: string; registrationCode?: string }) {
    return request<AuthResponse>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  listClusters() {
    return request<Cluster[]>('/api/v1/clusters');
  },
  registerCluster(payload: {
    name: string;
    mode: ClusterMode;
    agentUrl?: string;
    kubeconfigPath?: string;
    kubeContext?: string;
  }) {
    return request<Cluster>('/api/v1/clusters', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  testCluster(clusterId: string) {
    return request<{ connected: boolean; mode: ClusterMode; kubernetesVersion: string; message: string }>(
      `/api/v1/clusters/${clusterId}/test`,
      { method: 'POST' },
    );
  },
  issueAgentToken(clusterId: string) {
    return request<{ clusterId: string; token: string }>(`/api/v1/clusters/${clusterId}/agent-token`, { method: 'POST' });
  },
  listNamespaces(clusterId: string) {
    return request<string[]>(`/api/v1/clusters/${clusterId}/namespaces`);
  },
  listWorkloads(clusterId: string, namespace?: string) {
    const query = namespace ? `?namespace=${encodeURIComponent(namespace)}` : '';
    return request<Workload[]>(`/api/v1/clusters/${clusterId}/workloads${query}`);
  },
  listPods(workloadId: string) {
    return request<PodSummary[]>(`/api/v1/workloads/${workloadId}/pods`);
  },
  scaleWorkload(workloadId: string, desiredReplicas: number, reason: string) {
    return request<ScaleOutcome>(`/api/v1/workloads/${workloadId}/scale`, {
      method: 'POST',
      body: JSON.stringify({ desiredReplicas, reason }),
    });
  },
  listScalingEvents(workloadId: string) {
    return request<ScalingEvent[]>(`/api/v1/workloads/${workloadId}/scaling-events`);
  },
  listNotificationChannels() {
    return request<NotificationChannel[]>('/api/v1/notification-channels');
  },
  createNotificationChannel(payload: {
    name: string;
    smtpHost: string;
    smtpPort: number;
    smtpUsername?: string;
    fromAddress: string;
    recipients: string;
    enabled: boolean;
  }) {
    return request<NotificationChannel>('/api/v1/notification-channels', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  testNotificationChannel(channelId: string, smtpPassword?: string) {
    return request<{ message: string }>(`/api/v1/notification-channels/${channelId}/test`, {
      method: 'POST',
      body: JSON.stringify({ smtpPassword: smtpPassword ?? '' }),
    });
  },
  listAuditLogs() {
    return request<AuditLog[]>('/api/v1/audit-logs');
  },
  metricsHistory(workloadId: string) {
    return request<WorkloadMetrics[]>(`/api/v1/workloads/${workloadId}/metrics`);
  },
  listPolicies() {
    return request<StoredScalingPolicy[]>('/api/v1/scaling-policies');
  },
  savePolicy(workloadId: string, policy: ScalingPolicy) {
    return request<StoredScalingPolicy>(`/api/v1/scaling-policies/${workloadId}`, {
      method: 'PUT',
      body: JSON.stringify(policy),
    });
  },
  removePolicy(workloadId: string) {
    return request<void>(`/api/v1/scaling-policies/${workloadId}`, { method: 'DELETE' });
  },
  previewPolicy(workloadId: string, policy: ScalingPolicy) {
    return request<ScalingDecision>(`/api/v1/scaling-policies/${workloadId}/preview`, {
      method: 'POST',
      body: JSON.stringify(policy),
    });
  },
  scalingDecisions(workloadId: string) {
    return request<ScalingDecision[]>(`/api/v1/scaling-policies/${workloadId}/decisions`);
  },
  listIncidents() {
    return request<Incident[]>('/api/v1/incidents');
  },
  acknowledgeIncident(id: string) {
    return request<Incident>(`/api/v1/incidents/${id}/acknowledge`, { method: 'POST' });
  },
};
