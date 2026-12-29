import { createServer } from 'node:http';

// Test-only Prometheus API fixture. The real control plane, persistence and dashboard use this isolated source.
const values = new Map(Object.entries({
  cpu_percent: 120,
  memory_bytes: 200_000_000,
  requests_per_second: 350,
  p95_latency_ms: 1000,
  error_ratio: 0.08,
  desired_replicas: 2,
  ready_replicas: 2,
  available_replicas: 2,
  controller_conflict: 0,
  crash_loop_pods: 0,
  startup_seconds: 30,
  cpu_usage_cores: 1.2,
  cpu_request_cores: 4,
  memory_request_bytes: 1_000_000_000,
  cpu_throttle_ratio: 0,
  oom_events: 0,
  pending_pods: 0,
}));

createServer(async (request, response) => {
  if (request.url === '/health') {
    response.end('Test telemetry fixture ready');
    return;
  }
  if (request.url !== '/api/v1/query_range' || request.method !== 'POST') {
    response.writeHead(404).end();
    return;
  }
  request.setEncoding('utf8');
  let body = '';
  for await (const chunk of request) body += chunk;
  const form = new URLSearchParams(body);
  const query = form.get('query') ?? '';
  const start = Date.parse(form.get('start')) / 1000;
  const end = Date.parse(form.get('end')) / 1000;
  const step = Number(form.get('step'));
  const result = [];
  const matched = new Set();
  for (const [, signal, cluster, namespace, workload] of query.matchAll(
    /tracepulse:workload_(\w+)\{cluster="([a-f\d-]+)",namespace="([a-z\d-]+)",workload="([a-z\d-]+)"\}/g,
  )) {
    if (!values.has(signal) || matched.has(signal) || step < 15 || (end - start) / step > 2016) continue;
    matched.add(signal);
    const points = [];
    for (let point = start; point <= end; point += step) points.push([point, String(values.get(signal))]);
    result.push({ metric: { __name__: `tracepulse:workload_${signal}`, cluster, namespace, workload }, values: points });
  }
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
    status: 'success', data: { resultType: 'matrix', result },
  }));
}).listen(19096, '127.0.0.1');
