import { setTimeout as sleep } from 'node:timers/promises';

const endpoint = process.env.WORKLOAD_URL ?? 'http://checkout:8080/work';
const rate = Number(process.env.REQUESTS_PER_SECOND ?? '15');
const duration = Number(process.env.DURATION_SECONDS ?? '1200');
const complete = new Set();
const statuses = new Map();
const started = performance.now();
for (let attempted = 0; attempted < rate * duration; attempted++) {
  const delay = attempted * 1000 / rate - (performance.now() - started);
  if (delay > 0) await sleep(delay);
  if (complete.size >= 100) await Promise.race(complete);
  const request = (async () => {
    let status = 'connection-error';
    try {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(4000) });
      status = String(response.status);
      await response.arrayBuffer();
    } finally {
      statuses.set(status, (statuses.get(status) ?? 0) + 1);
    }
  })().catch(() => {}).finally(() => complete.delete(request));
  complete.add(request);
  if (attempted && attempted % (30 * rate) === 0) console.log(JSON.stringify(Object.fromEntries(statuses)));
}
await Promise.all(complete);
console.log(JSON.stringify(Object.fromEntries(statuses)));
