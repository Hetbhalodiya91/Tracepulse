import { expect, test } from '@playwright/test';

test('shows collection timing and pauses its stream while hidden', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Full name').fill('Metrics Tester');
  await page.getByLabel('Email address').fill(`metrics-${Date.now()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('local-browser-test-password');
  await page.locator('form').getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Cluster overview' })).toBeVisible();
  await expect(page.getByText('Resource metrics unavailable', { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/^Collection [\d.]+ (ms|µs)$/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/^Last update .*s ago/)).toBeVisible();
  await page.getByLabel('Compare period').selectOption('24h');
  await expect(page.getByText('No retained samples from 24h ago.')).toBeVisible();
  await page.getByLabel('Compare period').selectOption('off');
  const lastCollected = page.locator('time').first();
  await expect(lastCollected).toBeVisible();
  const firstTimestamp = await lastCollected.getAttribute('datetime');
  await expect.poll(() => lastCollected.getAttribute('datetime'), { timeout: 8000 }).not.toBe(firstTimestamp);

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByText('Resource metrics unavailable', { exact: true })).toBeVisible({ timeout: 15000 });
});

test('reconnects when an open metrics stream stops sending snapshots', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    const state = window as typeof window & { metricsAttempts?: number };
    state.metricsAttempts = 0;
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/events/stream')) return original(input, init);
      state.metricsAttempts = (state.metricsAttempts ?? 0) + 1;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const snapshot = { clusterId: 'fixture', timestamp: new Date().toISOString(), workloads: [] };
          controller.enqueue(new TextEncoder().encode(`event: metrics\ndata: ${JSON.stringify(snapshot)}\n\n`));
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
        },
      });
      return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    }) as typeof window.fetch;
  });
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Full name').fill('Stream Tester');
  await page.getByLabel('Email address').fill(`stream-${Date.now()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('local-browser-test-password');
  await page.locator('form').getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.getByText('Waiting for fresh data', { exact: true })).toBeVisible({ timeout: 15000 });
  const baseline = await page.evaluate(() => (window as typeof window & { metricsAttempts?: number }).metricsAttempts ?? 0);
  await expect.poll(() => page.evaluate(() => (window as typeof window & { metricsAttempts?: number }).metricsAttempts ?? 0),
    { timeout: 15000 }).toBeGreaterThan(baseline);
});

test('draws desired and ready replica counts as steps', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/events/stream')) return original(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const now = Date.now();
          for (const [offset, desired] of [[-1000, 1], [0, 2]]) {
            const timestamp = new Date(now + offset).toISOString();
            const sample = { timestamp, desiredReplicas: desired, readyReplicas: 1, cpuPercent: 42.5,
              memoryBytes: 134217728, requestsPerSecond: null, p95LatencyMs: null };
            const snapshot = { clusterId: 'fixture', timestamp, workloads: [{ workloadId: 'fixture', sample }] };
            controller.enqueue(new TextEncoder().encode(`event: metrics\ndata: ${JSON.stringify(snapshot)}\n\n`));
          }
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
        },
      });
      return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    }) as typeof window.fetch;
  });
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Full name').fill('Replica Tester');
  await page.getByLabel('Email address').fill(`replicas-${Date.now()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('local-browser-test-password');
  await page.locator('form').getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.getByText('Live metrics', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Avg CPU.*42[.]5/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Memory.*128/ })).toBeVisible();
  const chart = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Replicas', exact: true }) });
  const desired = chart.locator('path.recharts-line-curve').first();
  await expect(desired).toBeVisible();
  await expect.poll(async () => (await desired.getAttribute('d')) ?? '').toMatch(/L/);
  const path = (await desired.getAttribute('d')) ?? '';
  const points = [...path.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  expect(points.length).toBeGreaterThanOrEqual(3);
  expect(points.slice(1).every((point, index) => point[0] === points[index][0] || point[1] === points[index][1])).toBe(true);
  await expect(chart.getByText('Ready (actual)')).toBeVisible();
});
