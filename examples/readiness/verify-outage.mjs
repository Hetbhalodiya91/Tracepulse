import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const [stateFile, kubeconfig, pgSecretFile, agentJar] = process.argv.slice(2);
assert.match(kubeconfig, /tracepulse-readiness-secondary\.kubeconfig$/);
const state = JSON.parse(await readFile(stateFile, 'utf8'));
const agent = JSON.parse(await readFile(stateFile + '.agent', 'utf8'));
assert.match(state.identity.email, /^readiness-[a-f0-9-]+@example\.test$/);
const context = 'kind-tracepulse-readiness-secondary';
const kubectl = (...args) => execFileSync('kubectl', ['--kubeconfig', kubeconfig, '--context',
  context, '-n', 'tracepulse-demo', ...args], { encoding: 'utf8', timeout: 15000 }).trim();
const base = 'http://127.0.0.1:18088/api/v1';
let cut = false;
const proxy = createServer((incoming, outgoing) => {
  if (cut || !incoming.url.startsWith('/api/v1/internal/agents/')) {
    outgoing.writeHead(503).end();
    return;
  }
  const forward = request('http://127.0.0.1:18088' + incoming.url, {
    method: incoming.method, headers: incoming.headers,
  }, (response) => {
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  forward.on('error', () => outgoing.writeHead(503).end());
  incoming.pipe(forward);
});
const credentials = await fetch(base + '/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state.identity),
}).then((r) => r.json());
const headers = { Authorization: 'Bearer ' + credentials.token };
const registered = async () => fetch(base + '/clusters', { headers, signal: AbortSignal.timeout(5000) })
  .then((r) => r.json()).then((list) => list.find((entry) => entry.id === agent.clusterId));
assert.equal(kubectl('config', 'current-context'), context);
const initial = JSON.parse(kubectl('get', 'tracepulsescalers', '-o', 'json')).items;
assert.ok(initial.some((item) => item.spec.deploymentName === 'ecommerce-api' && item.spec.policy.mode === 'AUTOMATIC'));
await new Promise((resolve, reject) => proxy.listen(18090, '127.0.0.1', resolve).once('error', reject));
const start = Date.now();
const worker = spawn('java.exe', ['-jar', agentJar, '--server.address=127.0.0.1', '--server.port=18089'], {
  windowsHide: true, stdio: 'ignore',
  env: {
    ...process.env, TRACEPULSE_AGENT_CLUSTER_ID: agent.clusterId, TRACEPULSE_AGENT_TOKEN: agent.token,
    TRACEPULSE_KUBECONFIG_PATH: agent.kubeconfig, TRACEPULSE_KUBE_CONTEXT: context,
    TRACEPULSE_SERVER_URL: 'http://127.0.0.1:18090', TRACEPULSE_AGENT_MODE: 'KUBERNETES',
    TRACEPULSE_OPERATOR_ENABLED: 'true', TRACEPULSE_OPERATOR_NAMESPACE: 'tracepulse-demo',
    TRACEPULSE_PROMETHEUS_URL: 'http://127.0.0.1:19092', TRACEPULSE_PROMETHEUS_CLUSTER: 'kind-tracepulse-local',
    TRACEPULSE_MONITORED_DB_URL: 'jdbc:postgresql://127.0.0.1:15465/telemetry_test',
    TRACEPULSE_MONITORED_DB_USER: 'telemetry_test',
    TRACEPULSE_MONITORED_DB_PASSWORD: (await readFile(pgSecretFile, 'utf8')).trim(),
  },
});
async function until(check, detail) {
  const deadline = Date.now() + 100000;
  while (Date.now() <= deadline) {
    assert.equal(worker.exitCode, null, 'Scoped agent exited during the drill');
    if (await check()) return;
    await sleep(2000);
  }
  throw Error(detail);
}
try {
  await until(async () => Date.parse((await registered()).lastHeartbeatAt) > start, 'Agent did not connect through the test proxy');
  if (process.env.TRACEPULSE_READINESS_AGENT_DRILL === 'database') {
    const drill = spawn(process.execPath, ['examples/readiness/verify.mjs', 'agent-guard', kubeconfig, stateFile], {
      windowsHide: true, stdio: 'inherit',
    });
    const status = await new Promise((resolve) => drill.once('exit', resolve));
    assert.equal(status, 0, 'Secondary database guard drill did not complete');
  } else {
    cut = true;
    kubectl('scale', 'deployment/ecommerce-api', '--replicas=2');
    await until(() => {
      const deployment = JSON.parse(kubectl('get', 'deployment/ecommerce-api', '-o', 'json'));
      return deployment.spec.replicas === 3 && deployment.status.readyReplicas === 3;
    }, 'Cached outbound policy did not restore the workload during the network interruption');
    const restored = Date.now();
    cut = false;
    await until(async () => Date.parse((await registered()).lastHeartbeatAt) > restored, 'Agent did not reconnect');
    console.log('Outbound policy restored three ready replicas during a blocked sync and the agent reconnected');
  }
} finally {
  worker.kill();
  proxy.closeAllConnections();
  proxy.close();
}
