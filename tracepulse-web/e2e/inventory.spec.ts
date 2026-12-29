import { expect, test } from '@playwright/test';

test('loads pods by page, resets search and fits a phone viewport', async ({ page }) => {
  const inventory = Array.from({ length: 43 }, (_, i) => ({
    id: 'sample-' + (100 + i), name: 'sample-' + (100 + i), namespace: 'demo',
    kind: 'Deployment', image: 'example:latest', desiredReplicas: 1, readyReplicas: 1,
    availableReplicas: 1, updatedAt: new Date().toISOString(),
  }));
  const pods = new Set<string>();
  await page.route('**/api/v1/clusters/*/workloads*', route => route.fulfill({ json: inventory }));
  await page.route('**/api/v1/workloads/*/pods', route => {
    pods.add(route.request().url());
    return route.fulfill({ json: [] });
  });
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByText('Create account').click();
  await page.getByLabel('Full name').fill('Inventory Test');
  await page.getByLabel('Email address').fill('inventory-' + Date.now() + '@example.test');
  await page.getByLabel('Password', { exact: true }).fill('local-inventory-test-password');
  await page.locator('form button[type=submit]').click();
  await page.getByRole('navigation', { name: 'Primary' }).getByText('Workloads', { exact: true }).click();
  const pages = page.getByRole('navigation', { name: 'Workload pages' });
  await expect(pages).toContainText('1–20 of 43');
  await expect.poll(() => pods.size).toBe(20);
  await pages.getByText('Next').click();
  await expect(pages).toContainText('21–40 of 43');
  await expect.poll(() => pods.size).toBe(40);
  await page.getByPlaceholder(/Filter by name/).fill('sample-142');
  await expect(page.getByText('sample-142', { exact: true })).toBeVisible();
  await expect(pages).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.getByPlaceholder(/Filter by name/).clear();
  await expect(pages).toContainText('1–20 of 43');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
