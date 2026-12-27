import { decodeBinary } from './metricsWire';
import type { MetricsSnapshot, WorkloadMetrics } from '../types/api';

export type Frame = MetricsSnapshot & { summaries?: Map<string, WorkloadMetrics> };

export function decodeFrame(text: string | Uint8Array, previous?: Frame): Frame {
  const frame: MetricsSnapshot & { sampleTimes?: string[] } = typeof text === 'string' ? JSON.parse(text) : decodeBinary(text);
  const times = frame.sampleTimes;
  if (!times) return frame;
  if (!previous || frame.clusterId !== previous.clusterId || times.length !== previous.workloads.length) {
    throw Error('Missing metrics baseline');
  }
  const changed = new Map(frame.workloads.map(row => [row.workloadId, row]));
  const workloads = previous.workloads.map((row, i) => {
    const replacement = changed.get(row.workloadId);
    if (replacement) {
      changed.delete(row.workloadId);
      return replacement;
    }
    return row.sample.timestamp === times[i] ? row : { ...row, sample: { ...row.sample, timestamp: times[i] } };
  });
  if (changed.size) throw Error('Unknown workload in metrics update');
  return { clusterId: frame.clusterId, timestamp: frame.timestamp, collectionDurationMs: frame.collectionDurationMs, workloads };
}

export function aggregate(frame: Frame) {
  const groups = new Map<string, WorkloadMetrics & { count: number }>();
  for (const { namespace, sample } of frame.workloads) {
    for (const key of namespace ? ['', namespace] : ['']) {
      let group = groups.get(key);
      if (!group) {
        group = { timestamp: frame.timestamp, cpuPercent: null, memoryBytes: null, count: 0,
          requestsPerSecond: null, p95LatencyMs: null, readyReplicas: 0, desiredReplicas: 0 };
        groups.set(key, group);
      }
      if (sample.cpuPercent != null) {
        group.cpuPercent = (group.cpuPercent ?? 0) + sample.cpuPercent;
        group.count++;
      }
      if (sample.memoryBytes != null) group.memoryBytes = (group.memoryBytes ?? 0) + sample.memoryBytes;
      if (sample.requestsPerSecond != null) group.requestsPerSecond = (group.requestsPerSecond ?? 0) + sample.requestsPerSecond;
      if (sample.p95LatencyMs != null) group.p95LatencyMs = Math.max(group.p95LatencyMs ?? 0, sample.p95LatencyMs);
      group.readyReplicas += sample.readyReplicas;
      group.desiredReplicas += sample.desiredReplicas;
    }
  }
  for (const group of groups.values()) if (group.cpuPercent != null) group.cpuPercent /= group.count;
  return groups;
}
