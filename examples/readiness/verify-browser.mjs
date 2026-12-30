import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../tracepulse-web/node_modules/playwright/index.mjs';

const state = JSON.parse(await readFile(process.argv[2], 'utf8'));
assert.match(state.identity.email, /^readiness-[a-f0-9-]+@example\.test$/);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(35000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('http://127.0.0.1:15181/');
  await page.getByLabel('Email address').fill(state.identity.email);
  await page.getByLabel('Password', { exact: true }).fill(state.identity.password);
  await page.locator('form').getByRole('button', { name: 'Sign in', exact: true }).click();
  const cluster = page.getByRole('combobox', { name: 'Cluster' });
  await cluster.selectOption(state.clusterId);
  const navigation = page.getByRole('navigation', { name: 'Primary' });
  await navigation.getByRole('button', { name: 'Resource Optimization' }).click();
  await page.getByRole('button', { name: 'Measure cluster capacity' }).click();
  await page.getByRole('region', { name: 'Node capacity' }).getByText('tracepulse-readiness-control-plane').waitFor();
  await navigation.getByRole('button', { name: 'Service Topology' }).click();
  await page.getByRole('combobox', { name: 'Namespace' }).selectOption('tracepulse-demo');
  await page.getByRole('combobox', { name: 'Relationship' }).selectOption('OBSERVED');
  const edge = page.getByRole('region', { name: 'Service relationships table' })
    .getByRole('row').filter({ hasText: /checkout.*inventory/i });
  await edge.waitFor();
  assert.match(await edge.textContent(), /opentelemetry service graph/i);
  assert.deepEqual(errors, []);
  console.log('Browser showed live Kubernetes node capacity and the observed checkout-to-inventory trace edge');
} finally {
  await browser.close();
}
