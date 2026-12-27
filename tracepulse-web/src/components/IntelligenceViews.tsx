import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Workload } from '../types/api';
import { api } from '../services/api';
import {
  forecasts, optimization, previewForecast, simulations, type AnalysisJob, type Forecast, type ForecastOptions,
  type HistoricalWindow, type Optimization, type OptimizationOptions, type Replay, type ResourceRecommendation, type Scenario,
  investigations, recoveryEvaluations, recoveryPolicy, releaseHealth, updateRecoveryPolicy, type Evidence,
  type InvestigationOptions, type RecoveryPolicy,
  deploymentActions, decideDeploymentAction, requestDeploymentAction,
  predictivePolicy, savePredictivePolicy,
  clusterEfficiency,
} from '../services/intelligence';
import { defaultPolicy, PolicyFields, saveSimulationDraft } from './ScalingPoliciesView';

const input = 'mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100';
const panel = 'tp-panel space-y-4 p-5';
const tones = ['#baf65b', '#73cfff', '#f7af70', '#d9acfa'];
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const dateTime = (value: string) => new Date(value).toLocaleString();
const metric = (value: number | null | undefined) => value == null ? 'Unavailable' : number.format(value);
const readable = (value: string) => value.toLowerCase().replaceAll('_', ' ');

function dateInput(epoch: number) {
  const date = new Date(epoch);
  return new Date(epoch - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function iso(value: string) {
  return new Date(value).toISOString();
}

function download(file: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block text-sm text-slate-300">{label}{children}</label>;
}

function Chart({ title, data, series }: {
  title: string; data: Array<{ timestamp: string }>; series: [string, string][];
}) {
  return <figure className={panel} aria-label={title}>
    <figcaption className="font-semibold">{title}</figcaption>
    <ResponsiveContainer width="100%" height={245}>
      <LineChart data={data} accessibilityLayer margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="#28313b" vertical={false} />
        <XAxis dataKey="timestamp" tickFormatter={(value: string) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          tick={{ fill: '#aab6c3', fontSize: 11 }} minTickGap={32} />
        <YAxis width={62} tick={{ fill: '#aab6c3', fontSize: 11 }} tickFormatter={number.format} />
        <Tooltip labelFormatter={(value) => dateTime(String(value))} contentStyle={{ background: '#111820', borderColor: '#354152' }} />
        <Legend />
        {series.map(([key, name], index) => <Line key={key} dataKey={key} name={name} stroke={tones[index]}
          strokeWidth={2} isAnimationActive={false} dot={false} />)}
      </LineChart>
    </ResponsiveContainer>
  </figure>;
}

function Summary({ entries }: { entries: [string, string | number][] }) {
  return <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
    {entries.map(([label, value]) => <div key={label} className="rounded-lg border border-slate-800 px-3 py-2">
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="mt-1 font-mono text-sm text-white">{typeof value === 'number' ? metric(value) : value}</dd>
    </div>)}
  </dl>;
}

type AnalysisClient<Input, Result> = {
  queue: (request: Input) => Promise<AnalysisJob>;
  jobs: (workload: string, offset: number) => Promise<AnalysisJob[]>;
  job: (id: string) => Promise<AnalysisJob>;
  results: (id: string) => Promise<Result>;
};

function HistoricalAnalysis<Input, Result>({ workloadId, name, action, client, initialHours, initialStep, parameters, build, render, recent }: {
  workloadId: string; name: string; action: string; client: AnalysisClient<Input, Result>; initialHours: number;
  initialStep: number; parameters: ReactNode; build: (window: HistoricalWindow) => Input;
  render: (result: Result, job: AnalysisJob) => ReactNode;
  recent?: boolean;
}) {
  const [start, setStart] = useState(() => dateInput(Date.now() - initialHours * 3600_000));
  const [end, setEnd] = useState(() => dateInput(Date.now()));
  const [step, setStep] = useState(initialStep);
  const [jobId, setJobId] = useState('');
  const [offset, setOffset] = useState(0);
  const queue = useMutation({
    mutationFn: () => {
      const now = Math.floor(Date.now() / 1000) * 1000;
      const window = recent ? { start: new Date(now - initialHours * 3600_000).toISOString(), end: new Date(now).toISOString(), stepSeconds: step }
        : { start: iso(start), end: iso(end), stepSeconds: step };
      return client.queue(build(window));
    },
    onSuccess: (job) => { setJobId(job.id); setOffset(0); void jobs.refetch(); },
  });
  const jobs = useQuery({
    queryKey: [name, 'history', workloadId, offset], queryFn: () => client.jobs(workloadId, offset),
  });
  const job = useQuery({
    queryKey: [name, 'job', jobId], queryFn: () => client.job(jobId), enabled: Boolean(jobId),
    refetchInterval: ({ state }) => !state.data || ['QUEUED', 'RUNNING'].includes(state.data.status) ? 1500 : false,
  });
  const results = useQuery({
    queryKey: [name, 'results', jobId], queryFn: () => client.results(jobId), enabled: job.data?.status === 'COMPLETE',
  });
  const error = queue.error ?? job.error ?? results.error ?? jobs.error;

  return <div className="space-y-4">
    <form className={panel} onSubmit={(event) => { event.preventDefault(); queue.mutate(); }}>
      {!recent && <div className="grid gap-3 md:grid-cols-3">
        <Field label="From"><input type="datetime-local" required className={input} value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Through"><input type="datetime-local" required className={input} value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        <Field label="Sample resolution (seconds)"><input type="number" required min={15} max={3600} className={input}
          value={step || ''} onChange={(e) => setStep(e.target.valueAsNumber)} /></Field>
      </div>}
      {parameters}
      <button type="submit" className="tp-button tp-button-primary" disabled={queue.isPending}>{action}</button>
    </form>
    {error && <p role="alert" className="tp-notice text-rose-200">{error.message}</p>}
    {jobId && (job.isPending || job.data?.status === 'QUEUED' || job.data?.status === 'RUNNING') &&
      <p role="status" className="tp-empty">{job.data?.status === 'RUNNING' ? 'Analyzing historical telemetry…' : 'Waiting for an analysis worker…'}</p>}
    {job.data?.failure && <p role="alert" className="tp-notice text-rose-200">{job.data.failure}</p>}
    {job.data?.status === 'COMPLETE' && results.isPending && <p role="status" className="tp-empty">Loading results…</p>}
    {results.data && job.data && <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-sm text-slate-400">Completed {dateTime(job.data.updatedAt)}</p>
        <button type="button" className="tp-button" onClick={() => download(`tracepulse-${name}-${jobId}.json`, {
          run: job.data, results: results.data,
        })}>Export report</button>
      </div>
      {render(results.data, job.data)}
    </>}
    <section className={panel}>
      <h2 className="font-semibold">Recent runs</h2>
      {jobs.isPending ? <p role="status">Loading runs…</p> : jobs.data?.length === 0 && <p className="text-sm text-slate-400">No runs on this page.</p>}
      <ul className="flex flex-wrap gap-2">
        {jobs.data?.map((item) => <li key={item.id}>
          <button type="button" className="tp-button" aria-pressed={item.id === jobId}
            onClick={() => { queue.reset(); setJobId(item.id); }}>{dateTime(item.createdAt)}</button>
        </li>)}
      </ul>
      <div className="flex gap-2">
        <button type="button" className="tp-button" disabled={offset === 0} onClick={() => setOffset(offset - 20)}>Previous</button>
        <button type="button" className="tp-button" disabled={jobs.data?.length !== 20} onClick={() => setOffset(offset + 20)}>Next</button>
      </div>
    </section>
  </div>;
}

function ReplayDetails({ replay, onDraft }: { replay: Replay; onDraft?: () => void }) {
  const [selected, setSelected] = useState(0);
  const [changesOnly, setChangesOnly] = useState(false);
  const frames = changesOnly ? replay.timeline.filter((item) => item.decision.action === 'SCALE') : replay.timeline;
  const frame = frames[selected];
  const summary = replay.summary;
  return <section className="space-y-3" aria-label={replay.scenario}>
    <div className={panel}>
      <h2 className="font-semibold">{replay.scenario}</h2>
      <p className="text-sm text-slate-400">{replay.explanation}</p>
      {summary && <Summary entries={[
        ['Scale ups', summary.scaleUps], ['Scale downs', summary.scaleDowns], ['Peak replicas', summary.maxReplicas],
        ['Database holds', summary.databaseGuardPeriods], ['Constraint periods', summary.constraintPeriods],
        ['Simulated pod-hours', summary.simulatedPodHours], ['Observed pod-hours', summary.observedPodHours],
        ['Estimated pod-hours saved', summary.recoverablePodHours], ['Insufficient capacity minutes', summary.insufficientCapacityMinutes],
        ['Excess ready pod-hours', summary.excessReadyPodHours],
      ]} />}
      {onDraft && <button className="tp-button" type="button" onClick={onDraft}>Save as policy draft</button>}
    </div>
    {replay.timeline.length > 0 && <>
      <Chart title="Desired and ready replicas" data={replay.timeline}
        series={ [['actualReplicas', 'Observed'], ['simulatedReplicas', 'Simulated'], ['simulatedReadyReplicas', 'Simulated ready']] } />
      <Chart title="Traffic and modeled capacity" data={replay.timeline}
        series={ [['requestsPerSecond', 'Observed requests/s'], ['estimatedCapacity', 'Modeled requests/s']] } />
      <div className={panel}>
        <h3 className="font-semibold">Inspect decision</h3>
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={changesOnly}
          onChange={(e) => { setChangesOnly(e.target.checked); setSelected(0); }} /> Scale changes only</label>
        {frame ? <>
          <Field label="Timestamp"><select className={input} value={selected} onChange={(event) => setSelected(Number(event.target.value))}>
            {frames.map((item, index) => <option key={item.timestamp} value={index}>{dateTime(item.timestamp)}</option>)}
          </select></Field>
          <Summary entries={[
            ['Decision', readable(frame.decision.action)], ['Target', frame.decision.desiredReplicas],
            ['Database cap', metric(frame.decision.databaseCap)], ['Controller evidence', frame.controllerStateObserved ? 'Observed' : 'Unavailable'],
            ['Modeled CPU %', metric(frame.modeledCpuPercent)], ['Modeled memory (bytes)', metric(frame.modeledMemoryBytes)],
            ['Estimated forecast replicas', metric(frame.predictiveReplicas)],
          ]} />
        </> : <p className="text-sm text-slate-400">No matching decisions.</p>}
      </div>
    </>}
  </section>;
}

function ScenarioEditor({ scenario, update }: { scenario: Scenario; update: (value: Scenario) => void }) {
  return <fieldset className={panel + " min-w-0 [&_input]:min-w-0 [&_label]:min-w-0"}>
    <legend className="px-2 font-semibold">{scenario.name}</legend>
    <PolicyFields policy={scenario.policy} onChange={(policy) => update({ ...scenario, policy })} />
    <Field label="Pod startup time (seconds)"><input className={input} type="number" required min={0} max={3600}
      value={Number.isNaN(scenario.startupSeconds) ? '' : scenario.startupSeconds}
      onChange={(event) => update({ ...scenario, startupSeconds: event.target.valueAsNumber })} /></Field>
    <Field label="Predictive horizon">
      <select className={input} value={scenario.predictionHorizonMinutes ?? ''} onChange={(e) =>
        update({ ...scenario, predictionHorizonMinutes: e.target.value ? Number(e.target.value) : null })}>
        <option value="">Reactive only</option>
        {[15, 30, 60].map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
      </select>
    </Field>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={scenario.schedule !== null}
      onChange={(e) => update({ ...scenario, schedule: e.target.checked ? { start: '', end: '', minReplicas: scenario.policy.minReplicas } : null })} />
      Schedule a replica floor</label>
    {scenario.schedule && <div className="grid gap-3 sm:grid-cols-3">
      <Field label="Schedule starts"><input type="datetime-local" required className={input} value={scenario.schedule.start}
        onChange={(e) => update({ ...scenario, schedule: { ...scenario.schedule!, start: e.target.value } })} /></Field>
      <Field label="Schedule ends"><input type="datetime-local" required className={input} value={scenario.schedule.end}
        onChange={(e) => update({ ...scenario, schedule: { ...scenario.schedule!, end: e.target.value } })} /></Field>
      <Field label="Scheduled minimum"><input type="number" min={scenario.policy.minReplicas} max={scenario.policy.maxReplicas} required
        className={input} value={scenario.schedule.minReplicas || ''}
        onChange={(e) => update({ ...scenario, schedule: { ...scenario.schedule!, minReplicas: e.target.valueAsNumber } })} /></Field>
    </div>}
  </fieldset>;
}

function SimulationView({ workloadId }: { workloadId: string }) {
  const [first, setFirst] = useState<Scenario>({ name: 'Policy A', policy: { ...defaultPolicy, mode: 'AUTOMATIC' }, startupSeconds: 30, schedule: null });
  const [second, setSecond] = useState<Scenario | null>(null);
  const [draft, setDraft] = useState('');
  return <>
    {draft && <p className="tp-notice text-sm" role="status">{draft}</p>}
    <HistoricalAnalysis name="simulation" workloadId={workloadId} action="Run simulation" client={simulations} initialHours={2} initialStep={60}
      parameters={<>
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={Boolean(second)}
          onChange={(e) => setSecond(e.target.checked ? { ...first, name: 'Policy B' } : null)} /> Compare two policies</label>
        <div className={second ? 'grid items-start gap-4 xl:grid-cols-2' : 'grid gap-4'}>
          <ScenarioEditor scenario={first} update={setFirst} />
          {second && <ScenarioEditor scenario={second} update={setSecond} />}
        </div>
      </>}
      build={(window) => ({
        workloadId, window, scenarios: (second ? [first, second] : [first]).map((scenario) => ({
          ...scenario,
          schedule: scenario.schedule ? { ...scenario.schedule, start: iso(scenario.schedule.start), end: iso(scenario.schedule.end) } : null,
        })),
      })}
      render={(results, job) => <div className={results.length > 1 ? 'grid gap-4 xl:grid-cols-2' : 'grid gap-4'}>
        {results.map((item, index) => {
          const policy = (job.configuration as { scenarios: Scenario[] }).scenarios[index]?.policy;
          return <ReplayDetails key={job.id + item.scenario} replay={item} onDraft={policy ? () => {
            const saved = saveSimulationDraft(workloadId, policy);
            setDraft(saved ? 'Draft saved for this session. Open Scaling Policies to review and activate it.' : 'Browser storage is unavailable.');
          } : undefined} />;
        })}
      </div>}
    />
  </>;
}

function ResourceDetails({ result }: { result: Optimization }) {
  const renderRecommendation = (resource: ResourceRecommendation, unit: number) => {
    const value = (number: number | null) => metric(number == null ? number : number / unit);
    return <Summary entries={[
      ['Status', readable(resource.status)], ['Requested per pod', value(resource.requested)],
      ['Recommended minimum', value(resource.recommendedMinimum)], ['Recommended maximum', value(resource.recommendedMaximum)],
      ['P95 usage', value(resource.p95)], ['Peak usage', value(resource.peak)],
      ['Recoverable per pod', value(resource.recoverablePerPod)], ['Samples', resource.samples],
    ]} />;
  };
  const memory = result.history.map((row) => ({ timestamp: row.timestamp,
    used: row.memoryUsed == null ? null : row.memoryUsed / 1048576,
    requested: row.memoryRequested == null ? null : row.memoryRequested / 1048576 }));
  const cost = result.cost;
  return <div className="space-y-3">
    <section className={panel}>
      <h2 className="font-semibold">CPU requests (cores)</h2>{renderRecommendation(result.cpu, 1)}
      <h2 className="font-semibold">Memory requests (MiB)</h2>{renderRecommendation(result.memory, 1048576)}
      <p className="text-sm text-slate-400">
        {[result.throttlingObserved && 'CPU throttling observed', result.oomObserved && 'OOM events observed',
          result.pendingObserved && 'Pending pods observed', !result.availabilityMet && 'Availability evidence incomplete or below minimum']
          .filter(Boolean).join(' · ') || 'Availability met throughout the selected window.'}
      </p>
    </section>
    <Chart title="CPU per pod (cores)" data={result.history} series={ [['cpuUsed', 'Used'], ['cpuRequested', 'Requested']] } />
    <Chart title="Memory per pod (MiB)" data={memory} series={ [['used', 'Used'], ['requested', 'Requested']] } />
    {cost && <section className={panel}>
      <h2 className="font-semibold">Estimated monthly operating cost ({cost.currency})</h2>
      <Summary entries={ [['Electricity', cost.monthlyElectricity], ['Depreciation', cost.monthlyDepreciation],
        ['Other operating cost', cost.monthlyOperatingCost], ['Avoidable with server retirement', metric(cost.avoidableMonthlyCost)]] } />
      <p className="text-sm text-slate-400">{cost.explanation}</p>
    </section>}
  </div>;
}

const costFields = [
  ['servers', 'Servers', 1], ['averageWatts', 'Average watts per server', 0], ['electricityPerKwh', 'Tariff per kWh', 0],
  ['hardwarePrice', 'Purchase price per server', 0], ['depreciationMonths', 'Depreciation (months)', 1],
  ['monthlyOperatingCost', 'Other monthly cost per server', 0], ['serversRetired', 'Assumed server retirements', 0],
] as const;

function OptimizationView({ workloadId }: { workloadId: string }) {
  const [options, setOptions] = useState<OptimizationOptions>({ headroomPercent: 25, critical: false, minimumAvailable: 1, cost: null });
  return <HistoricalAnalysis name="optimization" workloadId={workloadId} action="Analyze resources" client={optimization} initialHours={24} initialStep={300}
    parameters={<>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Safety headroom (%)"><input type="number" min={5} max={200} required className={input} value={options.headroomPercent || ''}
          onChange={(e) => setOptions({ ...options, headroomPercent: e.target.valueAsNumber })} /></Field>
        <Field label="Minimum available pods"><input type="number" min={1} max={10000} required className={input} value={options.minimumAvailable || ''}
          onChange={(e) => setOptions({ ...options, minimumAvailable: e.target.valueAsNumber })} /></Field>
      </div>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={options.critical}
        onChange={(e) => setOptions({ ...options, critical: e.target.checked })} /> Critical workload</label>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={options.cost !== null}
        onChange={(e) => setOptions({ ...options, cost: e.target.checked ? {
          currency: 'USD', servers: 1, averageWatts: null, electricityPerKwh: null, hardwarePrice: null,
          depreciationMonths: null, monthlyOperatingCost: null, serversRetired: null,
        } : null })} /> Include self-hosted cost estimates</label>
      {options.cost && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Currency code"><input required pattern="[A-Z]{3}" className={input} value={options.cost.currency}
          onChange={(e) => setOptions({ ...options, cost: { ...options.cost!, currency: e.target.value.toUpperCase() } })} /></Field>
        {costFields.map(([key, label, min]) => <Field key={key} label={label}><input type="number" min={min} required={key === 'servers'}
          step={['servers', 'depreciationMonths', 'serversRetired'].includes(key) ? 1 : 'any'}
          className={input} value={options.cost?.[key] ?? ''}
          onChange={(e) => setOptions({ ...options, cost: { ...options.cost!, [key]: e.target.value ? e.target.valueAsNumber : null } })} /></Field>)}
      </div>}
    </>}
    build={(window) => ({ workloadId, window, options })}
    render={(result) => <ResourceDetails result={result} />}
  />;
}

function ClusterCapacity({ clusterId }: { clusterId: string }) {
  const capacity = useMutation({ mutationFn: () => clusterEfficiency(clusterId) });
  return <section className={panel}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Cluster resource capacity</h2>
      <button className="tp-button" type="button" disabled={capacity.isPending} onClick={() => capacity.mutate()}>
        {capacity.isPending ? 'Measuring…' : 'Measure cluster capacity'}
      </button>
    </div>
    {capacity.error && <p role="alert" className="text-sm text-rose-200">{capacity.error.message}</p>}
    {capacity.data && <>
      <p className="text-sm text-slate-400">{capacity.data.explanation}</p>
      {!!capacity.data.schedulingWarnings?.length && (
        <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-3 text-sm text-amber-100">
          <h3 className="font-semibold">Kubernetes cannot schedule these pods</h3>
          <ul className="mt-2 space-y-2">
            {capacity.data.schedulingWarnings.map(item => (
              <li key={item.namespace + '/' + item.pod} className="break-words">
                <strong>{item.namespace}/{item.pod}</strong> — {item.reason}
              </li>
            ))}
          </ul>
          <p className="mt-2">Check pod resource requests and node constraints. Up to 20 scheduler warnings are shown.</p>
        </div>
      )}
      {capacity.data.status === 'AVAILABLE' && <>
        <Summary entries={[
          ['Nodes assessed', capacity.data.nodes.length], ['Unassigned pods', metric(capacity.data.pendingPods)],
          ['Possible resource fragmentation', metric(capacity.data.possibleFragmentation)],
        ]} />
        <div role="region" aria-label="Node capacity" tabIndex={0} className="table-wrapper">
          <table className="tp-table text-sm text-left">
            <thead><tr><th>Node</th><th>Requested / allocatable cores</th><th>Requested / allocatable MiB</th><th>Pods</th></tr></thead>
            <tbody>{capacity.data.nodes.map((node) => <tr key={node.node}>
              <th scope="row">{node.node}{node.generallySchedulable ? '' : ' · Restricted'}</th>
              <td data-label="CPU cores">{metric(node.requestedCpu)} / {metric(node.allocatableCpu)}</td>
              <td data-label="Memory MiB">{metric(node.requestedMemoryBytes / 1048576)} / {metric(node.allocatableMemoryBytes / 1048576)}</td>
              <td data-label="Pods">{node.assignedPods}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </>}
    </>}
  </section>;
}

function ForecastDetails({ forecast, job }: { forecast: Forecast; job: AnalysisJob }) {
  const policies = useQuery({ queryKey: ['scaling-policies'], queryFn: api.listPolicies });
  const policy = policies.data?.find((item) => item.workloadId === job.workloadId)?.policy;
  const preview = useMutation({ mutationFn: () => previewForecast(job.id, policy ?? defaultPolicy) });
  const demand = [
    ...forecast.history.map((sample) => ({ timestamp: sample.timestamp, observed: sample.values.REQUESTS_PER_SECOND })),
    ...forecast.forecast.map((sample) => ({ timestamp: sample.timestamp, predicted: sample.requestsPerSecond,
      low: sample.lower, high: sample.upper })),
  ];
  const replicas = [
    ...forecast.history.map((sample) => ({ timestamp: sample.timestamp, observed: sample.values.DESIRED_REPLICAS })),
    ...forecast.forecast.map((sample) => ({ timestamp: sample.timestamp, estimated: sample.estimatedReplicas })),
  ];
  const proposal = forecast.proposal;
  const current = proposal && new Date(proposal.validUntil).getTime() > Date.now();
  return <div className="space-y-4">
    <section className={panel}>
      <h2 className="font-semibold">Forecast and backtest</h2>
      <Summary entries={[
        ['Model', readable(forecast.method)], ['Forecast status', readable(forecast.status)],
        ['Backtest samples', forecast.accuracy.backtestPoints],
        ['Mean absolute error (requests/s)', metric(forecast.accuracy.meanAbsoluteError)],
        ['Normalized forecast error', forecast.accuracy.normalizedError == null ? 'Unavailable' : `${metric(forecast.accuracy.normalizedError * 100)}%`],
        ['Saved scaling policy', policy ? readable(policy.mode) : 'Default preview'],
      ]} />
      <p className="text-sm text-slate-400">{forecast.explanation}</p>
      {proposal && <Summary entries={[
        ['Expected spike', dateTime(proposal.predictedSpikeAt)], ['Suggested scale time', dateTime(proposal.recommendedScaleAt)],
        ['Estimated replica requirement', proposal.requestedReplicas], ['Proposal freshness', current ? 'Current' : 'Expired'],
      ]} />}
      {policies.error && <p role="alert" className="text-sm text-rose-200">{policies.error.message}</p>}
      <button type="button" className="tp-button" disabled={preview.isPending || policies.isPending || policies.isError}
        onClick={() => preview.mutate()}>Preview with scaling safeguards</button>
      {preview.error && <p role="alert" className="text-sm text-rose-200">{preview.error.message}</p>}
      {preview.data && <Summary entries={[
        ['Decision', readable(preview.data.action)], ['Current replicas', preview.data.currentReplicas],
        ['Guarded target', preview.data.desiredReplicas], ['Database cap', metric(preview.data.databaseCap)],
      ]} />}
    </section>
    <Chart title="Traffic and forecast uncertainty (requests/s)" data={demand}
      series={ [['observed', 'Observed'], ['predicted', 'Forecast'], ['low', 'Lower bound'], ['high', 'Upper bound']] } />
    <Chart title="Observed and estimated replica requirements" data={replicas}
      series={ [['observed', 'Observed'], ['estimated', 'Estimated']] } />
  </div>;
}

function ForecastView({ workloadId }: { workloadId: string }) {
  const [options, setOptions] = useState<ForecastOptions>({ method: 'EXPONENTIAL', horizonMinutes: 30, perPodCapacity: 0, startupSeconds: null });
  const [automatic, setAutomatic] = useState(false);
  const [historyMinutes, setHistory] = useState(120);
  const [stepSeconds, setResolution] = useState(60);
  const policy = useQuery({ queryKey: ['predictive-policy', workloadId], queryFn: () => predictivePolicy(workloadId), refetchInterval: 10000 });
  const save = useMutation({
    mutationFn: (enabled: boolean) => savePredictivePolicy(workloadId, { enabled, automatic: enabled && automatic,
      historyMinutes, stepSeconds, options }),
    onSuccess: () => void policy.refetch(),
  });
  return <div className="space-y-4">
    <HistoricalAnalysis name="forecast" workloadId={workloadId} action="Evaluate forecast" client={forecasts} initialHours={24} initialStep={300}
    parameters={<div className="grid gap-3 sm:grid-cols-2">
      <Field label="Forecast model"><select className={input} value={options.method}
        onChange={(e) => setOptions({ ...options, method: e.target.value as ForecastOptions['method'] })}>
        <option value="MOVING_AVERAGE">Moving average</option><option value="EXPONENTIAL">Exponential smoothing</option>
        <option value="TREND">Linear trend</option><option value="SEASONAL">Daily and weekly seasonality</option>
      </select></Field>
      <Field label="Prediction horizon"><select className={input} value={options.horizonMinutes}
        onChange={(e) => setOptions({ ...options, horizonMinutes: Number(e.target.value) })}>
        {[15, 30, 60].map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
      </select></Field>
      <Field label="Measured or configured capacity (requests/s per pod)"><input type="number" min={0.001} step="any" required className={input}
        value={options.perPodCapacity || ''} onChange={(e) => setOptions({ ...options, perPodCapacity: e.target.valueAsNumber })} /></Field>
      <Field label="Startup time override (seconds)"><input type="number" min={0} max={3600} className={input} placeholder="Use readiness telemetry"
        value={options.startupSeconds ?? ''} onChange={(e) => setOptions({ ...options, startupSeconds: e.target.value ? e.target.valueAsNumber : null })} /></Field>
    </div>}
    build={(window) => ({ workloadId, window, options })}
    render={(result, job) => <ForecastDetails key={job.id} forecast={result} job={job} />}
    />
    <form className={panel} onSubmit={(event) => {
      event.preventDefault();
      if (!automatic || window.confirm('Allow eligible forecasts to contribute to the automatic scaling policy?')) save.mutate(true);
    }}>
      <h2 className="font-semibold">Scheduled forecasts</h2>
      <p className="text-sm text-slate-300">Save the forecast model and capacity entered above for recurring evaluation.</p>
      {policy.data?.configuration && <p className="text-sm">
        Saved mode {policy.data.configuration.automatic ? 'Automatic' : 'Recommend'} · {readable(policy.data.configuration.options.method)}
      </p>}
      {policy.data?.latest && <p className="text-sm text-slate-300">{dateTime(policy.data.latest.evaluatedAt)} · {policy.data.latest.explanation}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="History window (minutes)"><input type="number" min={30} max={40320} required className={input}
          value={historyMinutes || ''} onChange={(event) => setHistory(event.target.valueAsNumber)} /></Field>
        <Field label="Resolution (seconds)"><input type="number" min={15} max={900} required className={input}
          value={stepSeconds || ''} onChange={(event) => setResolution(event.target.valueAsNumber)} /></Field>
      </div>
      {policy.data?.automationEnabled && <label className="flex gap-2 text-sm">
        <input type="checkbox" checked={automatic} onChange={(event) => setAutomatic(event.target.checked)} />
        Allow eligible predictions to contribute to Automatic scaling
      </label>}
      {(save.error || policy.error) && <p role="alert" className="text-sm text-rose-200">{(save.error ?? policy.error)?.message}</p>}
      {save.isSuccess && <p role="status" className="text-sm">Predictive policy updated.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="tp-button" disabled={save.isPending || options.perPodCapacity <= 0}>Save predictive policy</button>
        {policy.data?.configuration && <button type="button" className="tp-button" disabled={save.isPending}
          onClick={() => save.mutate(false)}>Disable predictive policy</button>}
      </div>
    </form>
  </div>;
}

function EvidenceList({ evidence, label }: { evidence: Evidence[]; label: string }) {
  return <details className="text-sm">
    <summary className="cursor-pointer text-slate-200">{label} ({evidence.length})</summary>
    <ul className="my-2 max-h-60 overflow-auto divide-y divide-slate-800" aria-label={label}>
      {evidence.map((item) => <li key={item.timestamp} className="py-2">
        <time dateTime={item.timestamp} className="mr-2 text-slate-400">{dateTime(item.timestamp)}</time>
        {Object.entries(item.values).map(([key, value]) => `${readable(key)} ${metric(value)}`).join(' · ')}
      </li>)}
    </ul>
  </details>;
}

function InvestigationView({ workloadId }: { workloadId: string }) {
  const [options, setOptions] = useState<InvestigationOptions>({ cpuPercent: 85, errorRatio: 0.05,
    latencyMs: 800, dbConnectionRatio: 0.85, minimumSamples: 3 });
  const fields = [
    ['cpuPercent', 'CPU saturation (%)', 1, 10000, 1], ['errorRatio', 'Error ratio (0–1)', 0.001, 1, 'any'],
    ['latencyMs', 'Latency threshold (ms)', 1, 600000, 1], ['dbConnectionRatio', 'Database connection ratio (0–1)', 0.001, 1, 'any'],
    ['minimumSamples', 'Minimum supporting samples', 2, 60, 1],
  ] as const;
  return <HistoricalAnalysis name="investigation" workloadId={workloadId} action="Run investigation"
    client={investigations} initialHours={1} initialStep={60}
    parameters={<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {fields.map(([key, label, min, max, step]) => <Field key={key} label={label}>
        <input type="number" className={input} required min={min} max={max} step={step} value={options[key] || ''}
          onChange={(e) => setOptions({ ...options, [key]: e.target.valueAsNumber })} />
      </Field>)}
    </div>}
    build={(window) => ({ workloadId, window, options })}
    render={(result) => <div className="space-y-3">
      <section className={panel}>
        <h2 className="font-semibold">Ranked probable causes</h2>
        <p className="text-sm text-slate-400">{result.hypotheses.length ? result.explanation : 'Insufficient correlated evidence in the selected window.'}</p>
        {result.hypotheses.map((hypothesis) => <article key={hypothesis.rule} className="space-y-2 rounded-lg border border-slate-800 p-3">
          <h3 className="font-semibold">{hypothesis.title}</h3>
          <p className="text-sm text-amber-200">{readable(hypothesis.severity)} · {metric(hypothesis.confidence * 100)}% evidence score</p>
          <p className="text-sm text-slate-300">{hypothesis.remediation}</p>
          <EvidenceList evidence={hypothesis.supporting} label="Supporting evidence" />
          <EvidenceList evidence={hypothesis.contradictory} label="Contradictory evidence" />
        </article>)}
        <EvidenceList label="Workload evidence timeline" evidence={result.timeline.filter((sample) => Object.keys(sample.values).length > 0)} />
      </section>
      <section className={panel}>
        <h2 className="font-semibold">Related database incidents</h2>
        {result.relatedIncidents.length ? <ul className="space-y-2 text-sm">{result.relatedIncidents.map((incident) => <li key={incident.id}>
          <strong>{incident.ruleCode}</strong> {incident.summary} · {dateTime(incident.startedAt)}
        </li>)}</ul> : <p className="text-sm text-slate-400">No overlapping database incidents.</p>}
      </section>
    </div>}
  />;
}

function RecoveryPolicyEditor({ workloadId, initial }: { workloadId: string; initial: RecoveryPolicy }) {
  const [policy, setPolicy] = useState(initial);
  const save = useMutation({ mutationFn: () => updateRecoveryPolicy(workloadId, policy) });
  return <form className={panel} onSubmit={(event) => {
    event.preventDefault();
    if (!policy.automaticRestart || window.confirm('Authorize guarded restarts when this workload persistently fails?')) save.mutate();
  }}>
    <h2 className="font-semibold">Recovery recommendation policy</h2>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={policy.paused}
      onChange={(e) => setPolicy({ ...policy, paused: e.target.checked })} /> Pause recommendations</label>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={Boolean(policy.automaticRestart)}
      onChange={(e) => setPolicy({ ...policy, automaticRestart: e.target.checked })} />
      Authorize guarded restarts when enabled on the server and Deployment</label>
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label="Persistent failure (seconds)"><input type="number" className={input} required min={60} max={3600}
        value={policy.persistentSeconds || ''} onChange={(e) => setPolicy({ ...policy, persistentSeconds: e.target.valueAsNumber })} /></Field>
      <Field label="Maintenance starts (UTC)"><input type="time" className={input} value={policy.maintenanceStartUtc ?? ''}
        onChange={(e) => setPolicy({ ...policy, maintenanceStartUtc: e.target.value || null })} /></Field>
      <Field label="Maintenance ends (UTC)"><input type="time" className={input} value={policy.maintenanceEndUtc ?? ''}
        onChange={(e) => setPolicy({ ...policy, maintenanceEndUtc: e.target.value || null })} /></Field>
    </div>
    {save.error && <p role="alert" className="text-sm text-rose-200">{save.error.message}</p>}
    {save.isSuccess && <p role="status" className="text-sm text-slate-300">Recovery policy saved.</p>}
    <button type="submit" className="tp-button" disabled={save.isPending}>Save recovery policy</button>
  </form>;
}

function RecoveryView({ workloadId }: { workloadId: string }) {
  const policy = useQuery({ queryKey: ['recovery-policy', workloadId], queryFn: () => recoveryPolicy(workloadId) });
  return <div className="space-y-4">
    {policy.isPending && <p role="status" className="tp-empty">Loading recovery policy…</p>}
    {policy.error && <p role="alert" className="tp-notice text-rose-200">{policy.error.message}</p>}
    {policy.data && <RecoveryPolicyEditor workloadId={workloadId} initial={policy.data.configuration} />}
    <DeploymentActionPanel workloadId={workloadId} allowRestart />
    <HistoricalAnalysis name="recovery" workloadId={workloadId} action="Evaluate last hour" client={recoveryEvaluations}
      initialHours={1} initialStep={30} recent parameters={null}
      build={(window) => ({ workloadId, window })}
      render={(result) => <section className={panel}>
        <Summary entries={[['Recovery assessment', readable(result.status)], ['PostgreSQL health', result.databaseStatus ? readable(result.databaseStatus) : 'Unavailable']]} />
        <p className="text-sm text-slate-300">{result.recommendation}</p>
        <EvidenceList label="Readiness and crash evidence" evidence={result.timeline.filter((item) => Object.keys(item.values).length > 0)} />
      </section>} />
  </div>;
}

export function DeploymentActionPanel({ workloadId, allowRestart, rollbackRevision }: {
  workloadId: string; allowRestart?: boolean; rollbackRevision?: number;
}) {
  const [reason, setReason] = useState('');
  const queryClient = useQueryClient();
  const key = ['deployment-actions', workloadId];
  const history = useQuery({ queryKey: key, queryFn: () => deploymentActions(workloadId), refetchInterval: 5000 });
  const update = () => queryClient.invalidateQueries({ queryKey: key });
  const submit = useMutation({
    mutationFn: () => requestDeploymentAction(workloadId, reason, rollbackRevision),
    onSuccess: () => { setReason(''); void update(); },
  });
  const decide = useMutation({
    mutationFn: ({ id, operation }: { id: string; operation: 'approve' | 'reject' | 'cancel' }) => decideDeploymentAction(id, operation),
    onSuccess: () => void update(),
  });
  const error = submit.error ?? decide.error ?? history.error;
  return <section className={panel}>
    <h2 className="font-semibold">Deployment actions</h2>
    {(allowRestart || rollbackRevision != null) && <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault();
      submit.mutate();
    }}>
      <Field label="Reason for this action"><input className={input} required maxLength={300}
        value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      <button type="submit" disabled={submit.isPending || !reason.trim()} className="tp-button">
        {rollbackRevision == null ? 'Request controlled restart' : 'Request rollback to revision ' + rollbackRevision}
      </button>
    </form>}
    {error && <p role="alert" className="text-sm text-rose-200">{error.message}</p>}
    {history.isPending && <p role="status" className="text-sm">Loading actions…</p>}
    {history.data?.length === 0 && <p className="text-sm text-slate-400">No deployment actions recorded.</p>}
    <ul className="space-y-3">
      {history.data?.map((item) => <li key={item.id} className="space-y-2 rounded-lg border border-slate-800 p-3">
        <p className="text-sm capitalize">{readable(item.type)} · {readable(item.status)}</p>
        <p className="text-sm text-slate-300">{item.reason}</p>
        <p className="text-xs text-slate-400">{item.detail} · {dateTime(item.updatedAt)}</p>
        {item.status === 'PENDING_APPROVAL' && <div className="flex flex-wrap gap-2">
          <button className="tp-button tp-button-primary" type="button" disabled={decide.isPending}
            onClick={() => {
              if (window.confirm('Approve this Deployment template update?')) decide.mutate({ id: item.id, operation: 'approve' });
            }}>Approve</button>
          <button className="tp-button" type="button" disabled={decide.isPending}
            onClick={() => decide.mutate({ id: item.id, operation: 'reject' })}>Reject</button>
        </div>}
        {item.status === 'APPROVED' && <button className="tp-button" type="button" disabled={decide.isPending}
          onClick={() => decide.mutate({ id: item.id, operation: 'cancel' })}>Cancel before dispatch</button>}
      </li>)}
    </ul>
  </section>;
}

function ReleaseView({ workloadId }: { workloadId: string }) {
  const [windowMinutes, setMinutes] = useState(30);
  const [minimum, setMinimum] = useState(8);
  const assessment = useMutation({ mutationFn: () => releaseHealth(workloadId, windowMinutes, minimum) });
  const data = assessment.data;
  return <div className="space-y-4">
    <form className={panel} onSubmit={(event) => { event.preventDefault(); assessment.mutate(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Evaluation window (minutes)"><input type="number" required min={10} max={120} className={input}
          value={windowMinutes || ''} onChange={(e) => setMinutes(e.target.valueAsNumber)} /></Field>
        <Field label="Minimum samples"><input type="number" required min={5} max={windowMinutes} className={input}
          value={minimum || ''} onChange={(e) => setMinimum(e.target.valueAsNumber)} /></Field>
      </div>
      <button type="submit" disabled={assessment.isPending} className="tp-button tp-button-primary">Assess release health</button>
    </form>
    {assessment.isPending && <p role="status" className="tp-empty">Reading deployment history and telemetry…</p>}
    {assessment.error && <p role="alert" className="tp-notice text-rose-200">{assessment.error.message}</p>}
    {data && <>
      <section className={panel}>
        <h2 className="font-semibold">Release assessment</h2>
        <Summary entries={[
          ['Health', readable(data.status)], ['Current revision', metric(data.release?.currentRevision)],
          ['Healthy baseline revision', metric(data.lastKnownHealthyRevision)],
          ['Rollback review', readable(data.eligibility)],
        ]} />
        <p className="text-sm text-slate-400">{data.explanation}</p>
        {data.release && <ul className="divide-y divide-slate-800 text-sm">{data.release.revisions.map((revision, index) =>
          <li className="py-2" key={`${revision.revision}-${index}`}>
            Revision {revision.revision}{revision.current ? ' · current' : ''}{revision.createdAt ? ` · ${dateTime(revision.createdAt)}` : ''}
            <div className="break-all text-slate-400">{revision.images.join(', ')}</div>
          </li>)}</ul>}
      </section>
      {data.comparisons.length > 0 && <section className={panel}>
        <h2 className="font-semibold">Baseline and post-release metrics</h2>
        <div className="table-wrapper" tabIndex={0} role="region" aria-label="Release comparison">
          <table className="tp-table text-left text-sm">
            <thead><tr><th scope="col">Metric</th><th scope="col">Baseline</th><th scope="col">After release</th><th scope="col">Regression signal</th></tr></thead>
            <tbody>{data.comparisons.map((item) => <tr key={item.signal}><th scope="row">{readable(item.signal)}</th>
              <td data-label="Baseline">{metric(item.before)}</td><td data-label="After release">{metric(item.after)}</td>
              <td data-label="Regression">{item.regression ? 'Detected' : item.before == null || item.after == null ? 'Unknown' : 'None'}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <EvidenceList evidence={data.timeline.filter((sample) => Object.keys(sample.values).length > 0)} label="Release health timeline" />
        {data.incidents.length > 0 && <ul className="space-y-2 text-sm">{data.incidents.map((incident) =>
          <li key={incident.id}>{incident.ruleCode} · {incident.summary}</li>)}</ul>}
      </section>}
    </>}
    <DeploymentActionPanel workloadId={workloadId}
      rollbackRevision={data?.eligibility === 'REVIEW_SCHEMA_AND_OWNERSHIP' ? data.lastKnownHealthyRevision ?? undefined : undefined} />
  </div>;
}

const headings = {
  simulation: ['Scaling Time Machine', 'Replay the production scaling algorithm against recorded workload traffic.'],
  optimization: ['Resource Optimization', 'Compare requested resources with observed utilization and estimate a safer request range.'],
  forecast: ['Predictive Scaling', 'Estimate demand and review replica recommendations using historical telemetry.'],
  investigation: ['Root Cause Analysis', 'Correlate workload signals and review ranked hypotheses with the supporting evidence.'],
  recovery: ['Self-Healing', 'Evaluate persistent failures and review recovery recommendations.'],
  release: ['Deployment Intelligence', 'Compare Kubernetes revisions and review evidence of release regressions.'],
};

export default function IntelligenceViews({ view, workloads, loading, error, clusterId }: {
  view: keyof typeof headings; workloads: Workload[]; loading: boolean; error?: string; clusterId: string;
}) {
  const [selected, setSelected] = useState('');
  const [search, setSearch] = useState('');
  const visible = workloads.filter((workload) => `${workload.namespace}/${workload.name}`.toLowerCase().includes(search.trim().toLowerCase()));
  const workload = visible.find((item) => item.id === selected) ?? visible[0];
  const View = { simulation: SimulationView, optimization: OptimizationView, forecast: ForecastView,
    investigation: InvestigationView, recovery: RecoveryView, release: ReleaseView }[view];
  return <div className="space-y-4">
    <div className="tp-page-heading">
      <h1>{headings[view][0]}</h1>
      <p>{headings[view][1]}</p>
    </div>
    {view === 'optimization' && clusterId && <ClusterCapacity key={clusterId} clusterId={clusterId} />}
    {error && <p role="alert" className="tp-notice text-rose-200">{error}</p>}
    {loading && <p role="status" className="tp-empty">Discovering deployments…</p>}
    {workloads.length > 0 && <div className="grid max-w-3xl gap-3 sm:grid-cols-2">
      <Field label="Filter deployments"><input type="search" className={input} value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
      <Field label="Deployment"><select className={input} value={workload?.id ?? ''} onChange={(e) => setSelected(e.target.value)}>
        {visible.map((item) => <option key={item.id} value={item.id}>{item.namespace} / {item.name}</option>)}
      </select></Field>
    </div>}
    {workload ? <View key={workload.id} workloadId={workload.id} />
      : !loading && !error && <p className="tp-empty">No matching deployments in this cluster.</p>}
  </div>;
}
