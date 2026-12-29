import { test, expect } from '@playwright/test';
import { randomUUID, createHmac } from 'node:crypto';

function currentCode(key: string) {
  const bits = Array.from(key, c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const secret = Buffer.from(bits.match(/.{8}/g)!.map(b => parseInt(b, 2)));
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac('sha1', secret).update(time).digest();
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

test('browser session, role changes, authenticator and recovery', async ({ page, request }) => {
  test.setTimeout(90000);
  const email = randomUUID() + '@example.test';
  const password = randomUUID();
  await page.route('**/api/v1/storage/health', route => route.fulfill({
    json: { engine: 'PostgreSQL', backup: new Date(Date.now() - 31 * 3600000).toISOString() },
  }));
  await page.goto('/');
  await page.getByRole('group', { name: 'Authentication mode' }).getByText('Create account').click();
  await page.getByLabel('Full name').fill('Security owner');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.locator('form button[type=submit]').click();
  await page.getByRole('navigation').getByText('Security', { exact: true }).click();
  await page.getByRole('navigation').getByText('Overview', { exact: true }).click();
  await expect(page.getByText(/No completed TracePulse backup/)).toBeVisible();
  await page.unroute('**/api/v1/storage/health');
  await page.getByRole('button', { name: 'Check storage health' }).click();
  await expect(page.getByText('H2 · connected')).toBeVisible();
  const saved = page.waitForResponse(r => r.url().endsWith('/preferences/tracepulse-theme') && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Switch to light mode' }).first().click();
  expect((await saved).status()).toBe(204);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole('button', { name: 'Switch to dark mode' }).first()).toBeVisible();
  await page.getByRole('navigation').getByText('Security', { exact: true }).click();
  const session = await page.evaluate(() => JSON.parse(sessionStorage.getItem('tracepulse_auth')!));
  expect(session.token).toBeUndefined();
  expect((await page.context().cookies()).some(c => c.name === 'tp_session' && c.httpOnly && c.sameSite === 'Strict')).toBe(true);
  const headers = { 'X-TracePulse-Session': session.sessionId };
  const api = '/api/v1/auth/';
  expect((await page.request.get(api + 'me')).status()).toBe(401);
  const member = { email: randomUUID() + '@example.test', name: 'Reader', password: randomUUID(), role: 'VIEWER' };
  expect((await page.request.post(api + 'team', { headers, data: member })).status()).toBe(204);
  const viewer = await (await request.post(api + 'login', { data: member })).json();
  const read = { Authorization: 'Bearer ' + viewer.token };
  expect((await request.get('/api/v1/storage/health', { headers: read })).status()).toBe(403);
  expect(await (await request.get(api + 'preferences', { headers: read })).json()).toEqual({});
  expect((await request.get('/api/v1/clusters', { headers: read })).status()).toBe(200);
  expect((await request.get(api + 'team', { headers: read })).status()).toBe(403);
  expect((await page.request.put(api + 'team/' + viewer.user.userId + '/OPERATOR', { headers })).status()).toBe(204);
  expect((await request.get(api + 'me', { headers: read })).status()).toBe(401);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByText('Set up authenticator').click();
  await expect(page.locator('main code')).toHaveCount(2);
  const [secret, recovery] = await page.locator('main code').allTextContents();
  await page.getByLabel('Confirm password').fill(password);
  await page.getByLabel('Six-digit code').fill(currentCode(secret));
  await page.getByText('Confirm authenticator').click();
  await expect(page.getByText('Two-factor authentication enabled.')).toBeVisible();
  expect((await request.post(api + 'login', { data: { email, password } })).status()).toBe(403);
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(page.getByLabel('Email address')).toBeVisible();
  expect((await page.request.get(api + 'me', { headers })).status()).toBe(401);
  expect((await request.post(api + 'login', { data: { email, password, code: recovery } })).status()).toBe(200);
});
