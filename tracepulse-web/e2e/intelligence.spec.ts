import { expect, test } from '@playwright/test';

test('replays a policy, keeps its draft advisory, and opens the intelligence sections', async ({ page }) => {
  const browserErrors: string[] = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Full name').fill('Intelligence Tester');
  await page.getByLabel('Email address').fill(`intelligence-${Date.now()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('local-browser-test-password');
  await page.locator('form').getByRole('button', { name: 'Create account' }).click();

  const navigate = async (section: string) => {
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: section, exact: true }).click();
    await expect(page.getByRole('heading', { name: section, exact: true })).toBeVisible();
  };
  await navigate('Scaling Time Machine');
  await page.getByRole('button', { name: 'Run simulation' }).click();
  await expect(page.getByText('Desired and ready replicas', { exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Estimated pod-hours saved', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save as policy draft' }).click();
  await expect(page.getByRole('status', { name: '' }).filter({ hasText: 'Draft saved for this session' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Scaling Policies', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Discard draft' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Recommend\b/ })).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Save policy' }).click();
  await page.getByLabel('Window starts').fill('2020-01-01T00:00');
  await page.getByLabel('Window ends').fill('2099-01-01T00:00');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Save window' }).click();
  const remove = page.getByRole('button', { name: 'Remove window' });
  await expect(remove).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await remove.click();
  await expect(remove).toHaveCount(0);

  await navigate('Resource Optimization');
  await page.getByRole('button', { name: 'Analyze resources' }).click();
  await expect(page.getByRole('heading', { name: 'CPU requests (cores)' })).toBeVisible({ timeout: 10000 });

  await navigate('Predictive Scaling');
  await page.getByLabel('Measured or configured capacity (requests/s per pod)').fill('100');
  await page.getByRole('button', { name: 'Evaluate forecast' }).click();
  await expect(page.getByRole('heading', { name: 'Forecast and backtest' })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Expected spike', { exact: true })).toBeVisible();

  await navigate('Root Cause Analysis');
  await page.getByRole('button', { name: 'Run investigation' }).click();
  await expect(page.getByRole('heading', { name: 'CPU saturation or throttling' })).toBeVisible({ timeout: 10000 });

  await navigate('Self-Healing');
  await page.getByRole('button', { name: 'Evaluate last hour' }).click();
  await expect(page.getByText('The workload has no persistent crash loop', { exact: false })).toBeVisible({ timeout: 10000 });

  await navigate('Deployment Intelligence');
  await page.getByRole('button', { name: 'Assess release health' }).click();
  await expect(page.getByText('Current revision or a fresh Kubernetes snapshot is unavailable.')).toBeVisible();

  await navigate('Service Topology');
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Service relationships' })).toBeVisible();
  expect(browserErrors).toEqual([]);
});
