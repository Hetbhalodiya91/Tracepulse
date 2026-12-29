import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

test('incident API isolation, agent reports, refresh, acknowledgement and recurrence', async ({page, request, baseURL}) => {
  test.setTimeout(300000);
  page.setDefaultTimeout(60000);
  const check = expect.configure({timeout: 60000});
  const api = new URL('/api/v1/', baseURL).href;
  const password = randomUUID();
  async function workspace() {
    const email = 'incident-' + randomUUID() + '@example.test';
    const response = await request.post(api+'auth/register', {data: {email, password, fullName:'Incident QA'}});
    expect(response.ok()).toBeTruthy();
    return {email, headers: {Authorization: 'Bearer ' + (await response.json()).token}};
  }
  const {email, headers} = await workspace();
  const other = await workspace();
  const created = await request.post(api+'clusters', {headers, data:{name:'Incident QA',mode:'AGENT'}});
  expect(created.ok()).toBeTruthy();
  const id = (await created.json()).id;
  const token = (await (await request.post(api+'clusters/'+id+'/agent-token',{headers})).json()).token;
  const list = api+'incidents';
  const health = list+'/database-health/'+id;
  expect([401,403]).toContain((await request.get(list)).status());
  expect((await request.get(health,{headers:other.headers})).status()).toBe(404);
  const report = async (active:boolean) => {
    const response = await request.post(api+'internal/agents/'+id+'/sync',{
      headers:{'X-TracePulse-Agent-Token':token},
      data:{
        heartbeat:{agentId:'qa',clusterName:'Incident QA',mode:'KUBERNETES',status:'CONNECTED',workloads:[],kubernetesVersion:'v1.32.0'},
        metrics:[],decisions:[],
        databaseHealth:{status:active?'DEGRADED':'HEALTHY',observedAt:new Date().toISOString(),
          connections:{usableConnections:80,connectedClients:2,saturated:false},unavailableRules:['DB-004'],
          findings:active?[{code:'DB-002',summary:'QA slow query',recommendation:'Check query plans'}]:[]}
      }
    });
    expect(response.ok()).toBeTruthy();
  };
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password',{exact:true}).fill(password);
  await page.locator('form button[type=submit]').click();
  await page.getByRole('navigation',{name:'Primary'}).getByText('Incidents',{exact:true}).click();
  await check(page.getByText('No PostgreSQL incidents recorded.')).toBeVisible();
  await check(page.getByText(/Waiting for the first PostgreSQL/)).toBeVisible();
  await report(true);
  await report(true);
  await check(page.getByText('QA slow query')).toBeVisible();
  await check(page.getByText(/Checks unavailable.*DB-004/)).toBeVisible();
  await check(page.getByText('Open',{exact:true})).toBeVisible();
  async function current() {
    const rows = await (await request.get(list,{headers})).json();
    expect(rows).toHaveLength(1);
    return rows[0];
  }
  const initial = await current();
  expect(initial.occurrences).toBe(1);
  const ack = list+'/'+initial.id+'/acknowledge';
  expect(await (await request.get(list,{headers:other.headers})).json()).toEqual([]);
  expect((await request.post(ack,{headers:other.headers})).status()).toBe(404);
  expect((await request.post(list+'/'+randomUUID()+'/acknowledge',{headers})).status()).toBe(404);
  await page.getByRole('button',{name:'Acknowledge',exact:true}).click();
  await check(page.getByText('Acknowledged by '+email,{exact:false})).toBeVisible();
  const acknowledged = await current();
  expect(acknowledged.resolvedAt).toBeNull();
  expect((await (await request.post(ack,{headers})).json()).acknowledgedAt).toBe(acknowledged.acknowledgedAt);
  await report(false);
  await check(page.getByText('Resolved',{exact:true})).toBeVisible();
  await check(page.getByText(/No issues detected by available/)).toBeVisible();
  await report(true);
  await check(page.getByText(/2 occurrences/)).toBeVisible();
  await check(page.getByRole('button',{name:'Acknowledge',exact:true})).toBeVisible();
  expect(await current()).toMatchObject({id:initial.id,occurrences:2,resolvedAt:null,acknowledgedAt:null});
  await report(false);
  expect((await current()).resolvedAt).toBeTruthy();
});
