import { request } from './api';
import type { Incident, ScalingDecision, ScalingPolicy } from '../types/api';

export interface DeploymentAction {
  id: string;
  type: 'RESTART' | 'ROLLBACK';
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'DISPATCHING' | 'VERIFYING' | 'SUCCEEDED' | 'FAILED' | 'HELD' | 'REJECTED' | 'CANCELLED';
  reason: string;
  detail: string;
  requestedAt: string;
  updatedAt: string;
  rollbackRevision: number | null;
}

export const deploymentActions = (workloadId: string) => request<DeploymentAction[]>(
  '/api/v1/workloads/' + encodeURIComponent(workloadId) + '/deployment-actions',
);

export const requestDeploymentAction = (workloadId: string, reason: string, rollbackRevision?: number) =>
  request<DeploymentAction>('/api/v1/workloads/' + encodeURIComponent(workloadId) + '/deployment-actions', {
    method: 'POST', body: JSON.stringify({ reason, rollbackRevision }),
  });

export const decideDeploymentAction = (id: string, operation: 'approve' | 'reject' | 'cancel') =>
  request<DeploymentAction>('/api/v1/actions/' + encodeURIComponent(id) + '/' + operation, { method: 'POST' });

export interface HistoricalWindow { start: string; end: string; stepSeconds: number }
export interface AnalysisJob {
  id: string;
  workloadId: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'FAILED';
  createdAt: string;
  updatedAt: string;
  failure: string | null;
  configuration: unknown;
}

export interface Scenario {
  name: string;
  policy: ScalingPolicy;
  startupSeconds: number;
  schedule: { start: string; end: string; minReplicas: number } | null;
  predictionHorizonMinutes?: number | null;
}

export interface Replay {
  scenario: string;
  status: 'UNAVAILABLE' | 'ESTIMATED';
  summary: {
    scaleUps: number; scaleDowns: number; maxReplicas: number; databaseGuardPeriods: number;
    constraintPeriods: number; samplesWithMetrics: number; simulatedPodHours: number; observedPodHours: number;
    recoverablePodHours: number; excessReadyPodHours: number; insufficientCapacityMinutes: number;
  } | null;
  timeline: Array<{
    timestamp: string; actualReplicas: number | null; simulatedReplicas: number; simulatedReadyReplicas: number;
    requestsPerSecond: number | null; estimatedCapacity: number | null; modeledCpuPercent: number | null;
    modeledMemoryBytes: number | null; controllerStateObserved: boolean; predictiveReplicas: number | null; decision: ScalingDecision;
  }>;
  explanation: string;
}

export interface OptimizationOptions {
  headroomPercent: number;
  critical: boolean;
  minimumAvailable: number;
  cost: {
    currency: string; averageWatts: number | null; electricityPerKwh: number | null;
    hardwarePrice: number | null; depreciationMonths: number | null; monthlyOperatingCost: number | null;
    servers: number; serversRetired: number | null;
  } | null;
}

export interface ResourceRecommendation {
  requested: number | null; recommendedMinimum: number | null; recommendedMaximum: number | null;
  p95: number | null; peak: number | null; recoverablePerPod: number | null; samples: number; status: string;
}

export interface Optimization {
  cpu: ResourceRecommendation;
  memory: ResourceRecommendation;
  history: Array<{
    timestamp: string; cpuUsed: number | null; cpuRequested: number | null;
    memoryUsed: number | null; memoryRequested: number | null;
  }>;
  oomObserved: boolean;
  throttlingObserved: boolean;
  pendingObserved: boolean;
  availabilityMet: boolean;
  cost: {
    currency: string; monthlyElectricity: number; monthlyDepreciation: number; monthlyOperatingCost: number;
    avoidableMonthlyCost: number | null; explanation: string;
  } | null;
}

export function analysisApi<TRequest, TResult>(path: string) {
  const collection = `/api/v1/${path}`;
  return {
    queue(body: TRequest) {
      return request<AnalysisJob>(collection, { method: 'POST', body: JSON.stringify(body) });
    },
    jobs(workloadId: string, offset: number) {
      return request<AnalysisJob[]>(`${collection}?${new URLSearchParams({ workloadId, offset: String(offset) })}`);
    },
    job(id: string) {
      return request<AnalysisJob>(`${collection}/${encodeURIComponent(id)}`);
    },
    results(id: string) {
      return request<TResult>(`${collection}/${encodeURIComponent(id)}/results`);
    },
  };
}

export const simulations = analysisApi<{ workloadId: string; window: HistoricalWindow; scenarios: Scenario[] }, Replay[]>('simulations');
export const optimization = analysisApi<{ workloadId: string; window: HistoricalWindow; options: OptimizationOptions }, Optimization>('optimization/recommendations');

export interface ClusterEfficiency {
  status: 'AVAILABLE' | 'UNAVAILABLE';
  evaluatedAt: string;
  pendingPods: number | null;
  schedulingWarnings?: { namespace: string; pod: string; reason: string }[];
  possibleFragmentation: number | null;
  explanation: string;
  nodes: Array<{ node: string; generallySchedulable: boolean; allocatableCpu: number; allocatableMemoryBytes: number;
    requestedCpu: number; requestedMemoryBytes: number; assignedPods: number }>;
}

export const clusterEfficiency = (clusterId: string) => request<ClusterEfficiency>(
  '/api/v1/clusters/' + encodeURIComponent(clusterId) + '/efficiency',
);

export interface ForecastOptions {
  method: 'MOVING_AVERAGE' | 'EXPONENTIAL' | 'TREND' | 'SEASONAL';
  horizonMinutes: number;
  perPodCapacity: number;
  startupSeconds: number | null;
}

export interface PredictiveConfiguration {
  enabled: boolean; automatic: boolean; historyMinutes: number; stepSeconds: number; options: ForecastOptions;
}
export interface PredictivePolicy {
  configuration: PredictiveConfiguration | null;
  latest: { status: string; explanation: string; evaluatedAt: string; proposal: Forecast['proposal'] } | null;
  automationEnabled: boolean;
}
export const predictivePolicy = (workload: string) => request<PredictivePolicy>(
  '/api/v1/workloads/' + encodeURIComponent(workload) + '/predictive-policy',
);
export const savePredictivePolicy = (workload: string, configuration: PredictiveConfiguration) => request<PredictivePolicy>(
  '/api/v1/workloads/' + encodeURIComponent(workload) + '/predictive-policy',
  { method: 'PUT', body: JSON.stringify(configuration) },
);

export interface Forecast {
  status: 'READY' | 'LOW_CONFIDENCE' | 'UNAVAILABLE';
  method: ForecastOptions['method'];
  accuracy: { backtestPoints: number; meanAbsoluteError: number | null; absoluteErrorP90: number | null; normalizedError: number | null };
  history: Array<{ timestamp: string; values: Partial<Record<'REQUESTS_PER_SECOND' | 'DESIRED_REPLICAS', number>> }>;
  forecast: Array<{ timestamp: string; requestsPerSecond: number; lower: number | null; upper: number | null; estimatedReplicas: number }>;
  proposal: { predictedSpikeAt: string; recommendedScaleAt: string; requestedReplicas: number; validUntil: string } | null;
  explanation: string;
}

export const forecasts = analysisApi<{ workloadId: string; window: HistoricalWindow; options: ForecastOptions }, Forecast>('forecasts');

export function previewForecast(id: string, policy: ScalingPolicy) {
  return request<ScalingDecision>(`/api/v1/forecasts/${encodeURIComponent(id)}/preview`, {
    method: 'POST', body: JSON.stringify(policy),
  });
}

export interface Evidence { timestamp: string; values: Record<string, number> }
export interface InvestigationOptions {
  cpuPercent: number; errorRatio: number; latencyMs: number; dbConnectionRatio: number; minimumSamples: number;
}
export interface Investigation {
  status: string; explanation: string; timeline: Evidence[]; relatedIncidents: Incident[];
  hypotheses: Array<{
    rule: string; title: string; severity: string; confidence: number; remediation: string;
    supporting: Evidence[]; contradictory: Evidence[];
  }>;
}

export const investigations = analysisApi<{ workloadId: string; window: HistoricalWindow; options: InvestigationOptions }, Investigation>('investigations');

export interface RecoveryPolicy {
  paused: boolean; persistentSeconds: number; maintenanceStartUtc: string | null; maintenanceEndUtc: string | null;
  automaticRestart: boolean;
}
export interface StoredRecoveryPolicy { configuration: RecoveryPolicy; updatedAt: string | null }
export interface Recovery { status: string; recommendation: string; policy: StoredRecoveryPolicy; timeline: Evidence[]; databaseStatus: string | null }

export const recoveryEvaluations = analysisApi<{ workloadId: string; window: HistoricalWindow }, Recovery>('recovery-evaluations');
export const recoveryPolicy = (workloadId: string) => request<StoredRecoveryPolicy>(`/api/v1/recovery-policies/${encodeURIComponent(workloadId)}`);
export const updateRecoveryPolicy = (workloadId: string, policy: RecoveryPolicy) => request<StoredRecoveryPolicy>(
  `/api/v1/recovery-policies/${encodeURIComponent(workloadId)}`, { method: 'PUT', body: JSON.stringify(policy) },
);

export interface ReleaseAssessment {
  status: string; observedAt: string | null; lastKnownHealthyRevision: number | null; eligibility: string; explanation: string;
  release: {
    currentRevision: number | null; progressing: boolean; rolloutFailed: boolean; externallyManaged: boolean;
    revisions: Array<{ revision: number; createdAt: string | null; current: boolean; images: string[] }>;
  } | null;
  timeline: Evidence[]; incidents: Incident[];
  comparisons: Array<{ signal: string; before: number | null; after: number | null; regression: boolean }>;
}

export const releaseHealth = (workloadId: string, windowMinutes: number, minimumSamples: number) => request<ReleaseAssessment>(
  `/api/v1/workloads/${encodeURIComponent(workloadId)}/release-health?${new URLSearchParams({
    windowMinutes: String(windowMinutes), minimumSamples: String(minimumSamples),
  })}`,
);

export interface TopologyNode { id: string; name: string; kind: string; namespace: string; health: string }
export interface TopologyEdge {
  source: string; destination: string; relationship: string; discoveredBy: string; health: string;
  requestsPerSecond: number | null; errorRatio: number | null; p95LatencyMs: number | null; evaluatedAt: string | null;
}
export interface Topology {
  clusterId: string; namespace: string | null; namespaces: string[]; configuredStatus: string; trafficStatus: string;
  observedAt: string | null; nodes: TopologyNode[]; relationships: TopologyEdge[];
}
export const getTopology = (clusterId: string, namespace: string) => request<Topology>(
  `/api/v1/clusters/${encodeURIComponent(clusterId)}/topology${namespace ? `?${new URLSearchParams({ namespace })}` : ''}`,
);
