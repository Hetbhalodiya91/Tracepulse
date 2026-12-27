export type ClusterMode = 'KUBERNETES' | 'SIMULATED' | 'AGENT';
export type ClusterStatus = 'CONNECTED' | 'DEGRADED' | 'DISCONNECTED';

export interface AuthenticatedUser {
  userId: string;
  email: string;
  fullName: string;
  organizationId: string;
  role: string;
}

export interface AuthResponse {
  sessionId: string;
  expiresAt: number;
  user: AuthenticatedUser;
  organizationName: string;
}

export interface Cluster {
  id: string;
  organizationId: string;
  name: string;
  mode: ClusterMode;
  status: ClusterStatus;
  agentUrl: string | null;
  kubeconfigPath: string | null;
  kubeContext: string | null;
  kubernetesVersion: string | null;
  lastHeartbeatAt: string | null;
  createdAt: string;
}

export interface Workload {
  id: string;
  clusterId: string;
  namespace: string;
  name: string;
  kind: string;
  uid: string | null;
  desiredReplicas: number;
  readyReplicas: number;
  availableReplicas: number;
  image: string | null;
  updatedAt: string;
}

export interface PodSummary {
  name: string;
  namespace: string;
  phase: string;
  ready: boolean;
  restarts: number;
  nodeName: string;
  podIp: string;
}

export interface ScalingEvent {
  id: string;
  workloadId: string;
  clusterId: string;
  namespace: string;
  workloadName: string;
  previousReplicas: number;
  desiredReplicas: number;
  triggerSource: string;
  reason: string | null;
  triggeredByEmail: string | null;
  createdAt: string;
}

export interface ScaleOutcome {
  workload: Workload;
  event: ScalingEvent;
  result: {
    namespace: string;
    workloadName: string;
    previousReplicas: number;
    desiredReplicas: number;
    readyReplicas: number;
    success: boolean;
    message: string;
    executedAt: string;
  };
}

export interface NotificationChannel {
  id: string;
  organizationId: string;
  name: string;
  channelType: string;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string | null;
  fromAddress: string;
  recipients: string;
  enabled: boolean;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  organizationId: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  details: string | null;
  createdAt: string;
}

export interface WorkloadMetrics {
  timestamp: string;
  cpuPercent: number | null;
  memoryBytes: number | null;
  requestsPerSecond: number | null;
  p95LatencyMs: number | null;
  desiredReplicas: number;
  readyReplicas: number;
  lastRequestCompletedAt?: string | null;
  requestScrapedAt?: string | null;
  cpuScrapedAt?: string | null;
  memoryScrapedAt?: string | null;
}

export interface MetricsSnapshot {
  clusterId: string;
  timestamp: string;
  collectionDurationMs?: number | null;
  workloads: { workloadId: string; namespace: string; name: string; sample: WorkloadMetrics }[];
}

export interface ScalingPolicy {
  mode: 'MONITOR' | 'RECOMMEND' | 'AUTOMATIC' | 'PAUSED';
  minReplicas: number;
  maxReplicas: number;
  targetCpuPercent: number | null;
  targetRequestsPerSecondPerPod: number | null;
  targetMemoryBytesPerPod: number | null;
  scaleUpStabilizationSeconds: number;
  scaleDownStabilizationSeconds: number;
  maxPodsPerMinute: number;
  connectionsPerPod: number;
}

export interface StoredScalingPolicy {
  window?: { start: string; end: string; minimum: number | null } | null;
  workloadId: string;
  policy: ScalingPolicy;
  updatedAt: string;
}

export interface ScalingDecision {
  currentReplicas: number;
  desiredReplicas: number;
  cpuReplicas: number | null;
  trafficReplicas: number | null;
  memoryReplicas: number | null;
  databaseCap: number | null;
  action: string;
  evaluatedAt: string;
}

export interface Incident {
  id: string;
  clusterId: string;
  databaseTarget: string;
  ruleCode: string;
  summary: string;
  recommendation: string;
  startedAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  occurrences: number;
}
export interface DatabaseHealth {
  activity?: {
    active: number; idle: number; slowQueries: number; lockWaits: number;
    longTransactions: number; idleTransactions: number; deadlocks: number; cacheHitPercent: number | null;
  } | null;
  status: 'UNCONFIGURED' | 'WAITING' | 'HEALTHY' | 'DEGRADED' | 'UNREACHABLE';
  observedAt: string | null;
  connections: { connectedClients: number; usableConnections: number; saturated: boolean } | null;
  findings: { code: string; summary: string; recommendation: string }[];
  unavailableRules: string[];
}
export interface DatabaseTargetHealth {
  name: string;
  namespace: string;
  workload: string;
  health: DatabaseHealth;
}
