import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';

test('onboards a Kubernetes agent without including the token in commands', async ({ page }) => {
  test.setTimeout(120000);
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Full name').fill('Website operator');
  await page.getByLabel('Email address').fill('operator-' + Date.now() + '@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.locator('form').getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Connect a live cluster' }).click();
  await page.getByLabel('Cluster name').fill('browser-agent');
  await page.locator('dialog button[type=submit]').click();
  await page.getByRole('button', { name: 'Linux / macOS' }).click();
  await page.getByText('Issue or rotate token').click();
  const token = await page.getByLabel('Agent token', { exact: true }).inputValue();
  expect(token.length).toBeGreaterThan(20);
  const field = page.locator('#agent-setup-command');
  expect(await field.inputValue()).not.toContain(token);
  await expect(field).toHaveValue(/bash .*start-agent.sh/);
  await page.getByRole('button', { name: 'Windows', exact: true }).click();
  await expect(field).toHaveValue(/powershell .*start-agent.ps1/);
});

test('discovers the Campus Events service and reads real pod logs', async ({ page }, info) => {
  test.skip(!process.env.CAMPUS_TEST, 'Requires the local Campus Events kind demo');
  test.setTimeout(180000);
  page.setDefaultTimeout(45000);
  const failures: string[] = [];
  page.on('pageerror', e => failures.push(e.message));
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Full name').fill('Campus operator');
  await page.getByLabel('Email address').fill('campus-' + Date.now() + '@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.locator('form').getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Connect a live cluster' }).click();
  await page.getByLabel('Cluster name').fill('kind-campus-events');
  await page.getByLabel('Live Kubernetes').check();
  await page.locator('[name=kubeconfigPath]').fill(resolve('../../CampusEventRegistration/.demo/kubeconfig'));
  await page.locator('#kube-context').fill('kind-campus-events');
  await page.locator('dialog button[type=submit]').click();
  const card = page.getByRole('article').filter({ hasText: 'campus-events:80' });
  await expect(card).toContainText('NodePort 30080', { timeout: 75000 });
  await expect(card).toContainText('Ready');
  await page.getByLabel('Search websites').fill('campus-events');
  const tail = page.waitForResponse(response => response.url().includes('/logs?pod='));
  await card.getByText('Live logs').click();
  const inspector = page.getByRole('dialog', { name: /Endpoint inspector for campus-events/ });
  await expect(inspector.locator('pre')).toContainText('Campus Events is listening', { timeout: 30000 });
  const response = await tail;
  expect(response.headers()['cache-control']).toContain('no-store');
  const unrelated = new URL(response.url());
  unrelated.searchParams.set('pod', 'campus-postgres-0');
  const denied = await page.request.get(unrelated.toString(), {
    headers: { 'X-TracePulse-Session': (await response.request().allHeaders())['x-tracepulse-session'] },
  });
  expect(denied.status()).toBe(404);
  await inspector.getByText('Pause', { exact: true }).click();
  await expect(inspector.getByText('Resume', { exact: true })).toBeVisible();
  for (const width of [1366, 390]) {
    await page.setViewportSize({width, height: 900});
    await page.screenshot({ path: info.outputPath('websites-' + width + '.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await inspector.getByRole('button', { name: 'Close inspector' }).click();
  await page.locator('main').getByRole('button', { name: 'Alerts' }).click();
  await expect(page.getByText(/HTTPS webhook/)).toBeVisible({timeout: 15000});
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole('navigation', { name: 'Primary' }).getByText('Deployment logs').click();
  await page.getByRole('combobox', { name: 'Deployment', exact: true }).selectOption({ label: 'tracepulse-demo/campus-events' });
  await expect(page.locator('main pre')).toContainText('Campus Events is listening', { timeout: 30000 });
  expect(failures).toEqual([]);
});
