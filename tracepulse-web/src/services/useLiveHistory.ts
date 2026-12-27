import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Workload, WorkloadMetrics } from '../types/api';
import { api } from './api';
import { readMetricsStream } from './metricsStream';

// Seed the panel once, then merge live samples without refetching the whole history.
export function useLiveHistory(workload?: Workload | null) {
  const id = workload?.id;
  const cluster = workload?.clusterId;
  const history = useQuery({
    queryKey: ['workload-metrics-history', id],
    queryFn: () => api.metricsHistory(id!),
    enabled: !!id,
  });
  const [live, setLive] = useState<{ id: string; rows: WorkloadMetrics[] }>();
  useEffect(() => {
    setLive(undefined);
    if (!cluster || !id) return;
    let closed = false;
    let retry: number | undefined;
    let flush: number | undefined;
    let watchdog: number | undefined;
    let attempt: AbortController;
    let pending: WorkloadMetrics[] = [];
    let lastPaint = -Infinity;
    let backoff = 500;
    const publish = () => {
      flush = undefined;
      lastPaint = performance.now();
      const batch = pending;
      pending = [];
      setLive(prev => ({ id, rows: [...(prev?.id === id ? prev.rows : []), ...batch].slice(-480) }));
    };
    async function connect() {
      attempt = new AbortController();
      const reset = () => {
        window.clearTimeout(watchdog);
        watchdog = window.setTimeout(() => attempt.abort(), 35000);
      };
      reset();
      try {
        await readMetricsStream(cluster!, attempt.signal, snapshot => {
          if (closed) return;
          reset();
          backoff = 500;
          const row = snapshot.workloads.find(item => item.workloadId === id);
          if (!row) return;
          pending.push(row.sample);
          if (flush === undefined) {
            const wait = 250 - (performance.now() - lastPaint);
            if (wait <= 0) publish();
            else flush = window.setTimeout(publish, wait);
          }
        });
      } catch {
        // A failed stream and a clean close both require reconnecting.
      } finally {
        window.clearTimeout(watchdog);
        if (!closed) {
          retry = window.setTimeout(connect, backoff);
          backoff = Math.min(10000, backoff * 2);
        }
      }
    }
    void connect();
    return () => {
      closed = true;
      window.clearTimeout(retry);
      window.clearTimeout(flush);
      window.clearTimeout(watchdog);
      attempt.abort();
    };
  }, [cluster, id]);
  const data = useMemo(() => {
    if (!live || live.id !== id) return history.data;
    const samples = new Map<number, WorkloadMetrics>();
    for (const row of [...(history.data ?? []).slice(-480), ...live.rows]) {
      samples.set(Date.parse(row.timestamp), row);
    }
    return [...samples].sort(([a], [b]) => a - b).slice(-480).map(([, row]) => row);
  }, [id, history.data, live]);
  return { data, isLoading: !data && history.isLoading };
}
