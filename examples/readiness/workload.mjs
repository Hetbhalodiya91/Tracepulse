import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const service = process.env.SERVICE_NAME;
const namespace = process.env.POD_NAMESPACE;
const state = new Map();
const buckets = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, Infinity];
const nanos = () => BigInt(Date.now()) * 1_000_000n;
const identifier = (size) => randomBytes(size).toString('hex');

if (process.env.RECOVERY_DRILL === 'true') {
  const failIfRequested = () => {
    if (existsSync('/drill/fail')) process.exit(1);
  };
  failIfRequested();
  setInterval(failIfRequested, 1000).unref();
}

function observe(status, seconds) {
  const series = state.get(status) ?? { count: 0, sum: 0, buckets: buckets.map(() => 0) };
  series.count++;
  series.sum += seconds;
  buckets.forEach((limit, i) => { if (seconds <= limit) series.buckets[i]++; });
  state.set(status, series);
}

function metrics() {
  const output = ['# TYPE http_server_requests_seconds histogram'];
  for (const [status, series] of state) {
    const labels = 'status="' + status + '",uri="/work"';
    output.push('http_server_requests_seconds_count{' + labels + '} ' + series.count);
    output.push('http_server_requests_seconds_sum{' + labels + '} ' + series.sum);
    buckets.forEach((limit, i) => output.push(
      'http_server_requests_seconds_bucket{' + labels + ',le="' + (limit === Infinity ? '+Inf' : limit) + '"} ' + series.buckets[i],
    ));
  }
  return output.join('\n') + '\n';
}

function span(traceId, spanId, parentSpanId, name, kind, start, end, status) {
  return {
    traceId, spanId, ...(parentSpanId ? { parentSpanId } : {}), name, kind,
    startTimeUnixNano: String(start), endTimeUnixNano: String(end > start ? end : start + 1_000_000n),
    status: { code: status >= 500 ? 2 : 1 },
  };
}

function sendSpans(spans) {
  if (!process.env.OTLP_ENDPOINT || !spans.length) return;
  const json = {
    resourceSpans: [{
      resource: { attributes: [
        { key: 'service.name', value: { stringValue: service } },
        { key: 'k8s.namespace.name', value: { stringValue: namespace } },
      ] },
      scopeSpans: [{ scope: { name: 'tracepulse-readiness-workload' }, spans }],
    }],
  };
  void fetch(process.env.OTLP_ENDPOINT + '/v1/traces', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json),
    signal: AbortSignal.timeout(1500),
  }).catch(() => {});
}

createServer(async (request, response) => {
  if (request.url === '/health') {
    response.end('ready');
    return;
  }
  if (request.url === '/metrics') {
    response.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' }).end(metrics());
    return;
  }
  if (request.url !== '/work') {
    response.writeHead(404).end();
    return;
  }
  const parent = /^00-([a-f0-9]{32})-([a-f0-9]{16})-01$/.exec(request.headers.traceparent ?? '');
  const sampled = Boolean(parent) || Math.random() < 0.20;
  const traceId = parent?.[1] ?? identifier(16);
  const serverSpan = identifier(8);
  const since = nanos();
  const started = performance.now();
  const spans = [];
  let status = 200;
  const latency = Number(process.env.DELAY_MS ?? '8');
  const errors = Number(process.env.ERROR_RATIO ?? '0');
  await sleep(latency);
  if (process.env.DOWNSTREAM) {
    const child = identifier(8);
    const start = nanos();
    let outcome = 502;
    try {
      const backend = await fetch(process.env.DOWNSTREAM + '/work', {
        headers: sampled ? { traceparent: '00-' + traceId + '-' + child + '-01' } : {},
        signal: AbortSignal.timeout(2500),
      });
      outcome = backend.status;
      await backend.arrayBuffer();
    } catch {
      // A timeout or connection failure becomes an observed upstream 502.
    }
    if (sampled) spans.push(span(traceId, child, serverSpan, 'GET inventory', 3, start, nanos(), outcome));
    if (outcome >= 500) status = 502;
  }
  if (Math.random() < errors) status = 503;
  observe(status, (performance.now() - started) / 1000);
  response.writeHead(status).end(String(status));
  if (sampled) {
    spans.push(span(traceId, serverSpan, parent?.[2], 'GET /work', 2, since, nanos(), status));
    sendSpans(spans);
  }
}).listen(8080, '0.0.0.0');
