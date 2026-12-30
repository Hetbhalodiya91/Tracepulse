import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { execFileSync, spawn } from 'node:child_process';

const [operation, kubeconfig, statePath] = process.argv.slice(2);
const api = 'http://127.0.0.1:18088/api/v1';
const namespace = 'tracepulse-demo';
let token;
let credentials;

async function call(path, body, method = body === undefined ? 'GET' : 'POST', expected = 200) {
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', 'Bearer ' + token);
  const response = await fetch(api + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000),
  });
  const result = await response.json().catch(() => null);
  if (token && credentials && path !== '/auth/login' && response.status === 401 && expected !== 401) {
    token = undefined;
    token = (await call('/auth/login', credentials)).token;
    return call(path, body, method, expected);
  }
  assert.equal(response.status, expected, path + ' ' + JSON.stringify(result?.message ?? response.status));
  return result;
}

async function eventually(probe, message, seconds = 45) {
  const until = Date.now() + seconds * 1000;
  do {
    try {
      const result = await probe();
      if (result) return result;
    } catch (error) {
      if (!(error instanceof TypeError) && !['TimeoutError', 'AbortError'].includes(error.name)) throw error;
    }
    await sleep(2000);
  } while (Date.now() < until);
  throw Error(message);
}

function window(minutes, stepSeconds) {
  const end = Math.floor(Date.now() / 1000) * 1000;
  return { start: new Date(end - minutes * 60000).toISOString(), end: new Date(end).toISOString(), stepSeconds };
}

async function recorded(metric, cluster, workload, range) {
  const scope = '{cluster="' + cluster + '",namespace="' + namespace + '",workload="' + workload + '"}';
  const response = await fetch('http://127.0.0.1:19091/api/v1/query_range', {
    method: 'POST', body: new URLSearchParams({
      query: 'tracepulse:workload_' + metric + scope, start: range.start, end: range.end, step: String(range.stepSeconds),
    }), signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  return (await response.json()).data?.result?.[0]?.values ?? [];
}

async function analysis(path, body) {
  const job = await call(path, body, 'POST', 202);
  await eventually(async () => {
    const state = await call(path + '/' + job.id);
    assert.notEqual(state.status, 'FAILED', path + ' ' + state.failure);
    return state.status === 'COMPLETE';
  }, 'Analysis timed out');
  return call(path + '/' + job.id + '/results');
}

if (operation === 'register') {
  assert.match(kubeconfig, /tracepulse-readiness\.kubeconfig$/);
  const identity = { fullName: 'TracePulse readiness', email: 'readiness-' + randomUUID() + '@example.test', password: randomUUID() };
  token = (await call('/auth/register', identity)).token;
  const cluster = await call('/clusters', { name: 'readiness', mode: 'KUBERNETES', kubeconfigPath: kubeconfig,
    kubeContext: 'kind-tracepulse-readiness' });
  const discovered = await call('/clusters/' + cluster.id + '/workloads?namespace=' + namespace);
  const workloads = Object.fromEntries(discovered.map((item) => [item.name, item.id]));
  assert.ok(workloads.checkout && workloads.inventory);
  await writeFile(statePath, JSON.stringify({ identity, clusterId: cluster.id, workloads }), { mode: 0o600 });
  console.log(JSON.stringify({ clusterId: cluster.id, workloads: Object.keys(workloads) }));
} else {
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  assert.match(state.identity.email, /^readiness-[a-f0-9-]+@example\.test$/);
  credentials = state.identity;
  token = (await call('/auth/login', credentials)).token;
  const workloadId = state.workloads.checkout;
  const workloadPath = '/workloads/' + workloadId;
  if (operation === 'continue-traffic') {
    assert.match(kubeconfig, /tracepulse-readiness\.kubeconfig$/);
    const context = 'kind-tracepulse-readiness';
    const kubectl = (args, input = undefined) => execFileSync('kubectl', ['--kubeconfig', kubeconfig,
      '--context', context, '-n', namespace, ...args], { input, encoding: 'utf8', timeout: 20000 }).trim();
    const previous = JSON.parse(kubectl(['get', 'job', 'measured-load', '-o', 'json']));
    const manifest = {
      apiVersion: 'batch/v1', kind: 'Job', metadata: { name: 'measured-load-continued' }, spec: {
        backoffLimit: 0, template: { spec: previous.spec.template.spec },
      },
    };
    kubectl(['create', '-f', '-'], JSON.stringify(manifest));
    const patch = { spec: { suspend: true } };
    await writeFile(statePath + '.suspend', JSON.stringify(patch), { mode: 0o600 });
    kubectl(['patch', 'job', 'measured-load', '--type=merge', '--patch-file', statePath + '.suspend']);
    console.log('Continued the measured request stream using the isolated load Job');
  } else if (operation === 'prepare-agent') {
    assert.match(kubeconfig, /tracepulse-readiness-secondary\.kubeconfig$/);
    const context = 'kind-tracepulse-readiness-secondary';
    const kubectl = (...args) => execFileSync('kubectl', ['--kubeconfig', kubeconfig, '--context', context, ...args],
      { encoding: 'utf8', timeout: 15000 }).trim();
    assert.equal(kubectl('config', 'current-context'), context);
    const cluster = await call('/clusters', { name: 'readiness-secondary', mode: 'AGENT' });
    const enrollment = await call('/clusters/' + cluster.id + '/agent-token', {}, 'POST');
    const serviceToken = kubectl('-n', namespace, 'create', 'token', 'tracepulse-agent', '--duration=2h');
    const scopedConfig = JSON.parse(kubectl('config', 'view', '--raw', '--minify', '-o', 'json'));
    scopedConfig.users = [{ name: 'readiness-scoped-agent', user: { token: serviceToken } }];
    scopedConfig.contexts[0].context.user = 'readiness-scoped-agent';
    scopedConfig.contexts[0].context.namespace = namespace;
    await writeFile(kubeconfig + '.agent', JSON.stringify(scopedConfig), { mode: 0o600 });
    await writeFile(statePath + '.agent', JSON.stringify({ clusterId: cluster.id, token: enrollment.token,
      kubeconfig: kubeconfig + '.agent' }), { mode: 0o600 });
    console.log('Enrolled secondary cluster and issued a namespace-scoped Kubernetes service account credential');
  } else if (operation === 'agent-policy') {
    const agent = JSON.parse(await readFile(statePath + '.agent', 'utf8'));
    const secondaryWorkload = await eventually(async () => (await call('/clusters/' + agent.clusterId + '/workloads'))
      .find((item) => item.name === 'ecommerce-api'), 'Agent discovery did not arrive');
    await call('/scaling-policies/' + secondaryWorkload.id, {
      mode: 'AUTOMATIC', minReplicas: 2, maxReplicas: 3, targetCpuPercent: 0.1,
      scaleUpStabilizationSeconds: 0, scaleDownStabilizationSeconds: 120, maxPodsPerMinute: 1,
    }, 'PUT');
    const applied = await eventually(async () => {
      const decisions = await call('/scaling-policies/' + secondaryWorkload.id + '/decisions');
      return decisions.find((item) => item.action === 'APPLIED' && item.desiredReplicas === 3);
    }, 'The secondary agent did not apply the measured reactive decision', 140);
    console.log('Secondary cluster agent: ' + JSON.stringify(applied));
  } else if (operation === 'agent-guard') {
    assert.match(kubeconfig, /tracepulse-readiness-secondary\.kubeconfig$/);
    const agent = JSON.parse(await readFile(statePath + '.agent', 'utf8'));
    const secondary = await eventually(async () => (await call('/clusters/' + agent.clusterId + '/workloads'))
      .find((item) => item.name === 'ecommerce-api'), 'Agent discovery did not arrive');
    const path = '/scaling-policies/' + secondary.id;
    const base = { minReplicas: 2, maxReplicas: 3, targetCpuPercent: 0.1,
      scaleUpStabilizationSeconds: 0, scaleDownStabilizationSeconds: 120, maxPodsPerMinute: 1, connectionsPerPod: 2 };
    await call(path, { ...base, mode: 'PAUSED' }, 'PUT');
    await eventually(async () => (await call(path + '/decisions'))[0]?.action === 'PAUSED', 'Agent did not synchronize the pause', 70);
    execFileSync('kubectl', ['--kubeconfig', kubeconfig, '--context', 'kind-tracepulse-readiness-secondary',
      '-n', namespace, 'scale', 'deployment/ecommerce-api', '--replicas=2'], { encoding: 'utf8', timeout: 15000 });
    const slowQuery = spawn('docker', ['exec', 'tracepulse-readiness-workload-postgres', 'psql', '-U', 'telemetry_test',
      '-d', 'telemetry_test', '-c', 'SELECT pg_sleep(80)'], { stdio: 'ignore', windowsHide: true });
    try {
      await eventually(async () => (await call('/incidents')).some((item) =>
        item.clusterId === agent.clusterId && item.ruleCode === 'DB-002' && !item.resolvedAt),
      'No database incident for the isolated PostgreSQL slow query', 55);
      await call(path, { ...base, mode: 'AUTOMATIC' }, 'PUT');
      const held = await eventually(async () => (await call(path + '/decisions')).find((item) =>
        item.action === 'DATABASE_CAP' && item.databaseCap === 2), 'Database guard did not hold the secondary scale-up', 65);
      console.log('Real database incident blocked scale-up at ' + held.databaseCap + ' replicas');
      const applied = await eventually(async () => (await call(path + '/decisions')).find((item) => item.action === 'APPLIED'
        && item.desiredReplicas === 3 && Date.parse(item.evaluatedAt) > Date.parse(held.evaluatedAt)),
      'Secondary agent did not scale after PostgreSQL recovered', 130);
      console.log('Secondary scale after PostgreSQL recovery: ' + JSON.stringify(applied));
      const inbox = await fetch('http://127.0.0.1:18025/api/v1/messages', { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
      assert.ok(inbox.messages?.some((message) => message.Subject?.includes('DB-002')), 'Mailpit did not receive the database incident');
      console.log('Mailpit received the real database incident');
    } finally {
      if (slowQuery.exitCode == null) slowQuery.kill();
    }
  } else if (operation === 'predictive') {
    assert.match(kubeconfig, /tracepulse-readiness\.kubeconfig$/);
    const target = state.workloads.inventory;
    const policyPath = '/workloads/' + target + '/predictive-policy';
    const limits = '/scaling-policies/' + target;
    const capacity = await call('/clusters/' + state.clusterId + '/efficiency');
    assert.equal(capacity.status, 'AVAILABLE');
    assert.ok(capacity.nodes.some((node) => node.allocatableCpu > 0 && node.allocatableMemoryBytes > 0));
    console.log('Live Kubernetes node resource capacity: ' + JSON.stringify(capacity.nodes));
    execFileSync('kubectl', ['--kubeconfig', kubeconfig, '--context', 'kind-tracepulse-readiness', '-n', namespace,
      'annotate', 'deployment/inventory', 'tracepulse.io/allow-predictive-scaling=true', '--overwrite'],
    { encoding: 'utf8', timeout: 15000 });
    await call(limits, { mode: 'AUTOMATIC', minReplicas: 2, maxReplicas: 3, targetCpuPercent: 1000,
      scaleUpStabilizationSeconds: 0, scaleDownStabilizationSeconds: 120, maxPodsPerMinute: 1 }, 'PUT');
    const perPodCapacity = Number(process.env.TRACEPULSE_READINESS_PER_POD_RPS ?? '2');
    assert.ok(Number.isFinite(perPodCapacity) && perPodCapacity > 0);
    await call(policyPath, { enabled: true, automatic: true, historyMinutes: 60, stepSeconds: 15,
      options: { method: 'EXPONENTIAL', horizonMinutes: 15, perPodCapacity, startupSeconds: 60 } }, 'PUT');
    const predicted = await eventually(async () => {
      const current = await call(policyPath);
      return current.latest?.proposal && current.latest;
    }, 'Insufficient point-in-time backtest evidence for an automatic prediction', 1000);
    console.log('Scheduled forecast based on measured traffic: ' + JSON.stringify(predicted));
    const applied = await eventually(async () => (await call(limits + '/decisions')).find((item) =>
      item.action === 'APPLIED' && item.desiredReplicas === 3 && (item.cpuReplicas ?? 3) < 3),
    'Forecast could not pass live scheduling capacity and scaling guards', 120);
    const events = await call('/workloads/' + target + '/scaling-events');
    assert.ok(events.some((event) => event.desiredReplicas === 3 && /forecast input/i.test(event.reason)));
    console.log('Predictive scale applied: ' + JSON.stringify(applied));
    await call(policyPath, { enabled: false }, 'PUT');
  } else if (operation === 'auto-recovery' || operation === 'observe-auto-recovery') {
    assert.match(kubeconfig, /tracepulse-readiness\.kubeconfig$/);
    const kubectl = (...args) => execFileSync('kubectl', ['--kubeconfig', kubeconfig, '--context',
      'kind-tracepulse-readiness', '-n', namespace, ...args], { encoding: 'utf8', timeout: 25000 }).trim();
    const fixture = (await call('/clusters/' + state.clusterId + '/workloads?namespace=' + namespace))
      .find((item) => item.name === 'recovery-drill');
    assert.ok(fixture);
    if (operation === 'auto-recovery') {
      const pods = JSON.parse(kubectl('get', 'pods', '-l', 'app=recovery-drill', '-o', 'json')).items;
      assert.equal(pods.length, 2);
      await call('/recovery-policies/' + fixture.id, { paused: false, persistentSeconds: 60, automaticRestart: true }, 'PUT');
      kubectl('exec', pods[0].metadata.name, '--', 'touch', '/drill/fail');
    }
    const result = await eventually(async () => {
      const action = (await call('/workloads/' + fixture.id + '/deployment-actions'))[0];
      assert.ok(!action || !['HELD', 'FAILED'].includes(action.status), action?.detail);
      return action?.status === 'SUCCEEDED' && action;
    }, 'Persistent real crash loop did not produce a verified guarded restart', 400);
    assert.equal(result.approvedBy, 'recovery policy');
    console.log('Automatic recovery: ' + result.detail);
    await call('/recovery-policies/' + fixture.id, { paused: true, persistentSeconds: 60, automaticRestart: false }, 'PUT');
  } else if (operation === 'verify-rollback') {
    assert.match(kubeconfig, /tracepulse-readiness\.kubeconfig$/);
    const history = await call(workloadPath + '/deployment-actions');
    const rollback = history.find((item) => item.type === 'ROLLBACK');
    assert.equal(rollback?.status, 'SUCCEEDED', rollback?.detail);
    assert.equal(rollback.rollbackRevision, 1);
    const deployment = JSON.parse(execFileSync('kubectl', ['--kubeconfig', kubeconfig, '--context',
      'kind-tracepulse-readiness', '-n', namespace, 'get', 'deployment/checkout', '-o', 'json'],
    { encoding: 'utf8', timeout: 15000 }));
    assert.equal(deployment.metadata.annotations['tracepulse.io/rollout-action'], rollback.id);
    assert.equal(deployment.status.observedGeneration, deployment.metadata.generation);
    assert.equal(deployment.status.availableReplicas, deployment.spec.replicas);
    assert.ok(!deployment.spec.template.spec.containers[0].env.some((item) => item.name === 'ERROR_RATIO'));
    console.log('Durable rollback record, Kubernetes rollout identity, restored template, and healthy HTTP verification agree');
  } else if (operation === 'analytics') {
    const observed = await eventually(async () => {
      const topology = await call('/clusters/' + state.clusterId + '/topology?namespace=' + namespace);
      assert.ok(topology.relationships.some((link) => link.relationship === 'CONFIGURED'));
      return topology.relationships.find((link) => link.relationship === 'OBSERVED'
        && link.source.endsWith('/checkout') && link.destination.endsWith('/inventory')
        && link.requestsPerSecond > 0 && link.p95LatencyMs > 0);
    }, 'No recent checkout-to-inventory trace edge');
    console.log('Observed service edge: ' + JSON.stringify(observed));
    const interval = await eventually(async () => {
      const time = window(4, 15);
      const ready = await recorded('ready_replicas', state.clusterId, 'checkout', time);
      const cpu = await recorded('cpu_usage_cores', state.clusterId, 'checkout', time);
      return ready[0]?.[0] * 1000 === Date.parse(time.start) && cpu.length >= 13 && time;
    }, 'Waiting for four minutes of continuous readiness and CPU observations timed out', 320);
    const replay = await analysis('/simulations', { workloadId, window: interval, scenarios: [{
      name: 'Measured traffic', startupSeconds: 30, policy: {
        mode: 'AUTOMATIC', minReplicas: 1, maxReplicas: 5, targetRequestsPerSecondPerPod: 7, maxPodsPerMinute: 2,
      },
    }] });
    assert.equal(replay[0].status, 'ESTIMATED');
    assert.ok(replay[0].summary.samplesWithMetrics >= 12);
    console.log('Replay: ' + JSON.stringify(replay[0].summary));
    const forecast = await analysis('/forecasts', { workloadId, window: window(10, 15), options: {
      method: 'EXPONENTIAL', horizonMinutes: 15, perPodCapacity: 7, startupSeconds: 30,
    } });
    assert.ok(forecast.forecast.length > 0);
    assert.ok(forecast.history.some((point) => point.values.REQUESTS_PER_SECOND > 0));
    console.log('Forecast: ' + JSON.stringify({ status: forecast.status, accuracy: forecast.accuracy, proposal: forecast.proposal }));
    const optimization = await analysis('/optimization/recommendations', { workloadId, window: interval,
      options: { headroomPercent: 25, critical: false, minimumAvailable: 1 } });
    assert.ok(optimization.cpu.samples >= 12 && optimization.memory.samples >= 12);
    console.log('Optimization: ' + JSON.stringify({ cpu: optimization.cpu.status, memory: optimization.memory.status }));
    const recovery = await analysis('/recovery-evaluations', { workloadId, window: window(5, 15) });
    assert.equal(recovery.status, 'OBSERVING');
    console.log('Recovery assessment: ' + recovery.status);
    const release = await call(workloadPath + '/release-health?windowMinutes=10&minimumSamples=5');
    assert.ok(release.release?.currentRevision >= 1);
    console.log('Release health: ' + JSON.stringify({ revision: release.release.currentRevision, status: release.status }));
  } else if (operation === 'restart') {
    const inventory = '/workloads/' + state.workloads.inventory + '/deployment-actions';
    const action = await call(inventory, { reason: 'Verify a guarded restart in the isolated readiness namespace' }, 'POST', 201);
    assert.equal(action.status, 'PENDING_APPROVAL');
    await call(inventory, { reason: 'Concurrent restart should be held' }, 'POST', 409);
    const approved = await call('/actions/' + action.id + '/approve', {}, 'POST', 200);
    assert.equal(approved.status, 'APPROVED');
    const completed = await eventually(async () => {
      const current = (await call(inventory)).find((item) => item.id === action.id);
      assert.ok(current && !['HELD', 'FAILED'].includes(current.status), current?.detail);
      return current.status === 'SUCCEEDED' && current;
    }, 'Restart did not verify within the test window', 120);
    console.log('Restart: ' + completed.detail);
    await call(inventory, { reason: 'Cooldown should hold repeat requests' }, 'POST', 409);
  } else if (operation === 'rollback' || operation === 'release-drill') {
    if (operation === 'release-drill') {
      assert.match(kubeconfig, /tracepulse-readiness\.kubeconfig$/);
      const scope = '/release-health?windowMinutes=10&minimumSamples=5';
      const initial = await call(workloadPath + scope);
      assert.equal(initial.release?.currentRevision, 1, 'The fixture must start on revision 1');
      await eventually(async () => {
        const time = window(7, 60);
        const errors = await recorded('error_ratio', state.clusterId, 'checkout', time);
        const availability = new Map(await recorded('available_replicas', state.clusterId, 'checkout', time));
        return errors.filter(([at, value]) => Number(value) < 0.02 && Number(availability.get(at)) >= 2).length >= 6;
      }, 'Insufficient healthy real telemetry before release', 460);
      execFileSync('kubectl', ['--kubeconfig', kubeconfig, '--context', 'kind-tracepulse-readiness', '-n', namespace, 'set',
        'env', 'deployment/checkout', 'DELAY_MS=450', 'ERROR_RATIO=0.24'], { encoding: 'utf8', timeout: 15000 });
      console.log('Deployed a regression to the isolated checkout workload');
    }
    const report = await eventually(async () => {
      const result = await call(workloadPath + '/release-health?windowMinutes=10&minimumSamples=5');
      return result.status === 'REGRESSION_SIGNAL' && result.lastKnownHealthyRevision === 1
        && result.eligibility === 'REVIEW_SCHEMA_AND_OWNERSHIP' && result;
    }, 'No eligible measured release regression', 480);
    assert.equal(report.lastKnownHealthyRevision, 1, report.eligibility);
    const investigation = await analysis('/investigations', { workloadId, window: window(5, 15), options: {
      cpuPercent: 85, errorRatio: 0.05, latencyMs: 200, dbConnectionRatio: 0.85, minimumSamples: 3,
    } });
    assert.ok(investigation.timeline.some((point) => point.values.ERROR_RATIO >= 0.05));
    console.log('Release regression and measured investigation evidence: ' + JSON.stringify({
      review: report.eligibility, hypotheses: investigation.hypotheses.map((entry) => entry.rule),
    }));
    const endpoint = workloadPath + '/deployment-actions';
    const action = await call(endpoint, { reason: 'Recover measured checkout regression', rollbackRevision: 1 }, 'POST', 201);
    await call('/actions/' + action.id + '/approve', {}, 'POST', 200);
    const completed = await eventually(async () => {
      const current = (await call(endpoint)).find((item) => item.id === action.id);
      assert.ok(current && !['HELD', 'FAILED'].includes(current.status), current?.detail);
      return current.status === 'SUCCEEDED' && current;
    }, 'Rollback did not verify within the test window', 720);
    console.log('Rollback: ' + completed.detail);
  } else {
    throw Error('Use register, prepare-agent, agent-policy, analytics, restart or rollback');
  }
}
