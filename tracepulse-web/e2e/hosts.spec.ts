import { test, expect as baseExpect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const expect = baseExpect.configure({ timeout: 30000 });

test('reports host inventory, enforces tenant boundaries and revokes keys', async ({page, request}) => {
  test.setTimeout(240000);
  page.setDefaultTimeout(45000);
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Full name').fill('Server operator');
  await page.getByLabel('Email address').fill('server-' + Date.now() + '@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await page.locator('form').getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Monitor Docker Compose or Linux' }).click();
  await page.getByLabel('Server name').fill('Campus host');
  await page.getByRole('button', { name: 'Add server' }).click();
  const token = await page.getByLabel('Server token').inputValue();
  await page.getByText('Production checks').click();
  await expect(page.getByText(/Open registration is enabled/)).toBeVisible();
  const mode = page.getByLabel('Monitor type');
  const setup = page.getByLabel('Setup command');
  await page.getByLabel('HTTPS address').fill('https://example.org/ready;echo bad');
  await expect(setup).toHaveCount(0);
  await page.getByLabel('HTTPS address').fill('https://example.org/ready');
  await expect(setup).toHaveValue(/--external 'site=https:\/\/example.org\/ready'/);
  await mode.selectOption('compose');
  await page.getByLabel('Project name').fill('campus');
  await expect(setup).toHaveValue(/--compose 'campus'/);
  await mode.selectOption('unit');
  await page.getByLabel('Systemd unit').fill('web.service');
  await expect(setup).toHaveValue(/--unit 'web.service'/);
  await mode.selectOption('check');
  const origin = new URL(page.url()).origin;
  await page.getByLabel('Local readiness address').fill(origin + '/');
  const command = await setup.inputValue();
  expect(command.includes(token)).toBe(false);
  const id = command.match(/--host-id ([a-f0-9-]+)/)![1];
  const bundle = await request.get('/tracepulse-host.pyz');
  expect(bundle.ok()).toBeTruthy();
  const digest = createHash('sha256').update(await bundle.body()).digest('hex');
  expect(command).toContain(digest);
  await page.getByLabel('Terminal').selectOption('windows');
  expect(await setup.inputValue()).toContain(digest);
  expect((await setup.inputValue()).includes(token)).toBe(false);
  const file = test.info().outputPath('probe.pyz');
  writeFileSync(file, await bundle.body());
  execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-I', file, '--server', origin, '--host-id', id, '--check', 'site=' + origin + '/', '--once'],
    {env: {...process.env, TRACEPULSE_AGENT_TOKEN: token}, timeout: 30000});
  await expect(page.getByText('Connected. Fresh report received.')).toBeVisible();
  await page.getByText('Finish setup').click();
  await expect(page.getByLabel('Server token')).toHaveCount(0);
  const api = '/api/v1/hosts';
  const other = await request.post('/api/v1/auth/register', {data: {
    fullName: 'Another operator', email: 'other-' + Date.now() + '@example.test', password: 'browser-test-password',
  }});
  const headers = {Authorization: 'Bearer ' + (await other.json()).token};
  expect(await (await request.get(api, {headers})).json()).toEqual([]);
  expect((await request.post(api + '/' + id + '/token', {headers})).status()).toBe(404);
  expect((await request.delete(api + '/' + id, {headers})).status()).toBe(404);
  const report = (services: unknown[], checks?: unknown[]) => request.post('/api/v1/internal/agents/hosts/' + id + '/report', {
    headers: {'X-TracePulse-Agent-Token': token}, data: {services, checks},
  });
  const unit = {source:'SYSTEMD', name:'example.service', state:'RUNNING', health:'UNCHECKED', ports:[], restarts:0};
  expect((await report([{...unit, ports:[65536]}])).status()).toBe(400);
  expect((await report([unit])).status()).toBe(204);
  await expect(page.getByText('RUNNING · Health unchecked')).toBeVisible();
  const down = {name:'campus', status:503, failures:3};
  expect((await report([unit], [{...down, status:200}])).status()).toBe(400);
  expect((await report([unit], [down])).status()).toBe(204);
  await expect(page.getByText('Website down · campus')).toBeVisible();
  expect((await report([unit], [{...down, failures:4}])).status()).toBe(204);
  expect((await report([unit], [{name:'campus', status:200, failures:0}])).status()).toBe(204);
  await expect(page.getByText('Reachable · campus')).toBeVisible();
  const verifyAudit = async (name: string) => {
    const sessionId = await page.evaluate(() => JSON.parse(sessionStorage.getItem('tracepulse_auth')!).sessionId);
    const audit = await page.request.get('/api/v1/audit-logs', {headers:{'X-TracePulse-Session':sessionId}});
    const actions = (await audit.json()).filter((row: {details?: string}) => row.details?.includes(' / ' + name + ' / '))
      .map((row: {action:string}) => row.action).sort();
    expect(actions).toEqual(['WEBSITE_DOWN', 'WEBSITE_RECOVERED']);
  };
  await verifyAudit('campus');
  const external = {name:'public-site', status:200, failures:0, external:true};
  expect((await report([], [{...external, target:'systemd:site.service'}])).status()).toBe(400);
  expect((await report([], [external])).status()).toBe(204);
  await page.getByRole('button', {name:'Websites', exact:true}).click();
  const health = page.getByRole('region', {name:'Website health'});
  await expect(health.getByText('public-site')).toBeVisible();
  await expect(health.getByText('External HTTPS', {exact:false})).toBeVisible();
  await expect(health.getByText('1 Reachable')).toBeVisible();
  await health.getByRole('button').click();
  if (process.env.TRACEPULSE_TEST_PROJECT) {
    const project = process.env.TRACEPULSE_TEST_PROJECT;
    const collect = () => execFileSync(process.env.PYTHON || 'python', ['../host-agent/tracepulse_host.py',
      '--server',origin,'--host-id',id,'--compose',project,'--once'],
      {env: {...process.env, TRACEPULSE_AGENT_TOKEN: token}, timeout: 40000});
    collect();
    await expect(page.getByText(project + '-web-1', {exact:true})).toBeVisible();
    await expect(page.getByText('RUNNING · HEALTHY', {exact:true})).toHaveCount(2);
  }
  page.on('dialog', dialog => dialog.accept());
  await page.getByText('Rotate token').click();
  await expect(page.getByLabel('Server token')).toBeVisible();
  await expect(page.getByText('Waiting for first report')).toBeVisible();
  expect((await report([unit])).status()).toBe(401);
  await page.getByText('Hide token').click();
  await page.getByRole('button', {name:'Remove', exact:true}).click();
  await expect(page.getByText('Campus host')).toHaveCount(0);
});
