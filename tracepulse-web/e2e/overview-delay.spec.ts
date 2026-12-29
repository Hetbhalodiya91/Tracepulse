import { expect, test } from '@playwright/test';

test('updates the overview with a full minute of recent readings', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/events/stream')) return original(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          const now = Date.now();
          const send = (i: number) => {
            const timestamp = new Date(now + i * 125).toISOString();
            const workloads = Array.from({ length: 8 }, (_, index) => ({
              namespace: 'demo', workloadId: String(index), name: 'api-' + index,
              sample: { timestamp, cpuPercent: i < 0 ? 40 : 80, memoryBytes: 134217728 + i * 1024,
                requestsPerSecond: 10, p95LatencyMs: 4, readyReplicas: 2, desiredReplicas: 2 },
            }));
            const payload = JSON.stringify({ clusterId: 'fixture', timestamp, workloads });
            controller.enqueue(encoder.encode('event: metrics\ndata: ' + payload + '\n\n'));
          };
          for (let i = -480; i < 0; i++) send(i);
          Object.assign(window, { sendReading: send });
          init?.signal?.addEventListener('abort', () => controller.close(), { once: true });
        },
      });
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
    }) as typeof window.fetch;
  });
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Full name').fill('Delay Tester');
  await page.getByLabel('Email address').fill('delay-' + Date.now() + '@example.test');
  await page.getByLabel('Password', { exact: true }).fill('local-browser-test-password');
  await page.locator('form').getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Overview', exact: true }).click();
  const cpu = page.getByRole('button', { name: /Avg CPU/ }).locator('.tp-metric-value');
  await expect(cpu).toHaveText('40.00%');
  const times = await cpu.evaluate(async el => {
    const samples: number[] = [];
    for (let i = 0; i < 12; i++) {
      const start = performance.now();
      (window as Window & typeof globalThis & { sendReading(i: number): void }).sendReading(i);
      // At 125 ms intervals each new sample replaces one of 40 readings.
      const target = 41 + i;
      while (!el.textContent?.includes(target.toFixed(2) + '%')) {
        await new Promise(requestAnimationFrame);
        if (performance.now() - start > 2000) throw Error('Overview stalled');
      }
      samples.push(performance.now() - start);
      await new Promise(resolve => setTimeout(resolve, 125));
    }
    return samples.sort((a, b) => a - b);
  });
  console.log('Stream to CPU card, median ms', times[6], 'max ms', times[11]);
  await expect(cpu).toHaveText('52.00%');
});
