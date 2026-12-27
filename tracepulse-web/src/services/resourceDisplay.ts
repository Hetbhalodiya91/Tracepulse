import type { MetricsSnapshot, WorkloadMetrics } from '../types/api';

export const CPU_WINDOW_MS = 5000;
type Rows = MetricsSnapshot['workloads'];
export type ResourceDisplay = { current: Rows; ranked: Rows };

export function averageCpu(samples: WorkloadMetrics[], index: number) {
  const end = Date.parse(samples[index].timestamp);
  let sum = 0, count = 0;
  for (let i = index; i >= 0; i--) {
    const sample = samples[i];
    if (sample.cpuPercent == null || Date.parse(sample.timestamp) <= end - CPU_WINDOW_MS) break;
    sum += sample.cpuPercent;
    count++;
  }
  return count ? sum / count : null;
}

// Each subscription owns its buffer. Never modify the samples used for alerts or scaling.
export function resourceDisplay(publish: (display: ResourceDisplay) => void) {
  const history = new Map<string, WorkloadMetrics[]>();
  let latest: Rows = [], ranked: Rows = [];
  let nextUpdate = 0, nextRank = 0;
  let timer: number | undefined;
  function flush() {
    timer = undefined;
    const now = performance.now();
    const current = latest.map(row => {
      const samples = history.get(row.workloadId)!;
      return { ...row, sample: { ...row.sample, cpuPercent: averageCpu(samples, samples.length - 1) } };
    });
    if (!ranked.length || now >= nextRank) {
      ranked = current;
      nextRank = now + 2000;
    }
    nextUpdate = now + 500;
    publish({ current, ranked });
  }
  return {
    push(rows: Rows) {
      latest = rows;
      const ids = new Set(rows.map(row => row.workloadId));
      for (const id of history.keys()) if (!ids.has(id)) history.delete(id);
      for (const { workloadId, sample } of rows) {
        const samples = history.get(workloadId) ?? [];
        const time = Date.parse(sample.timestamp);
        if (sample.cpuPercent == null) samples.length = 0;
        while (samples.length && Date.parse(samples[0].timestamp) <= time - CPU_WINDOW_MS) samples.shift();
        if (samples.at(-1)?.timestamp === sample.timestamp) samples.pop();
        samples.push(sample);
        if (samples.length > 512) samples.shift();
        history.set(workloadId, samples);
      }
      if (timer !== undefined) return;
      const wait = nextUpdate - performance.now();
      if (wait <= 0) flush();
      else timer = window.setTimeout(flush, wait);
    },
    dispose() { window.clearTimeout(timer); },
  };
}
