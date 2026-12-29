import { test, expect } from '@playwright/test';

test('public status checks readiness and reports outages without a login', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/status');
  await expect(page.getByRole('status')).toHaveText('Control plane available');
  await page.route('**/status/ready', route => route.fulfill({ status: 503, body: '' }));
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Control plane unavailable');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
