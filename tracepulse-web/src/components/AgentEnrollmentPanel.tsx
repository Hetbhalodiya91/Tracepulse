import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Copy, Terminal } from 'lucide-react';
import { api } from '../services/api';
import type { Cluster } from '../types/api';

const codeField = 'tp-input min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 font-mono';

export function AgentEnrollmentPanel({ cluster }: { cluster: Cluster }) {
  const enrollment = useMutation({ mutationFn: api.issueAgentToken });
  const [tokenVisible, setTokenVisible] = useState(false);
  const [feedback, setFeedback] = useState('');

  const [bash, setBash] = useState(!navigator.platform.startsWith('Win'));
  const origin = window.location.origin;
  const command = bash ? `bash ./start-agent.sh '${origin}' '${cluster.id}'`
    : `powershell -NoProfile -ExecutionPolicy Bypass -File .\\start-agent.ps1 -ServerUrl '${origin}' -ClusterId '${cluster.id}'`;
  const token = enrollment.data?.token;
  const lastReport = cluster.lastHeartbeatAt;
  const hasRecentReport = lastReport && Date.now() - Date.parse(lastReport) < 60_000;
  const connected = hasRecentReport && cluster.status === 'CONNECTED';
  const connectionLabel = connected ? 'Connected' : hasRecentReport ? 'Connection needs attention' : lastReport ? 'No recent report' : 'Waiting for first report';

  async function copy(value: string, success: string, fallback: string) {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback(success);
    } catch {
      setFeedback(fallback);
    }
  }

  return (
    <section className="tp-panel space-y-4 p-4 sm:p-5" aria-labelledby="agent-enrollment-title">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="agent-enrollment-title" className="text-lg font-semibold text-white">Agent enrollment</h2>
          {lastReport && <p className="mt-1 text-xs text-slate-400">
            Last report <time dateTime={lastReport}>{new Date(lastReport).toLocaleString()}</time>
          </p>}
        </div>
        <span role="status" className={`rounded-full border px-3 py-1 text-xs ${connected
          ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-300'
          : 'border-slate-700 text-slate-300'}`}>
          {connectionLabel}
        </span>
      </div>

      <ol className="list-decimal space-y-4 ps-5 text-sm text-slate-300">
        <li className="space-y-2">
          <label htmlFor="agent-setup-command" className="font-medium text-white">Run the setup command</label>
          <div className="flex flex-wrap gap-2">
            <button className="tp-button" aria-pressed={!bash} onClick={() => setBash(false)}>Windows</button>
            <button className="tp-button" aria-pressed={bash} onClick={() => setBash(true)}>Linux / macOS</button>
          </div>
          <p>Open {bash ? 'Bash' : 'PowerShell'} in the TracePulse project folder. Use Java 21, Maven and kubectl with the TracePulseScaler CRD installed.</p>
          {bash && <p>Check your current kubectl context before connecting. Keep the terminal open while the agent runs.</p>}
          <div className="flex flex-wrap gap-2">
            <input id="agent-setup-command" className={`${codeField} w-full sm:w-auto`} readOnly value={command}
              onFocus={(event) => event.currentTarget.select()} />
            <button type="button" className="tp-button" onClick={() => copy(command, 'Setup command copied.', 'Select the setup command and press Ctrl+C.')}>
              <Terminal size={16} aria-hidden="true" /> Copy command
            </button>
          </div>
        </li>
        <li className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className="font-medium text-white">Give the launcher its token</p>
              <p className="mt-1">When prompted, copy the issued token{bash ? ' and paste it into Bash' : ', return to PowerShell'} and press Enter.</p>
            </div>
            <button type="button" className="tp-button" disabled={enrollment.isPending} onClick={() => {
              if ((token || lastReport) && !window.confirm('Rotate the token? The previous agent credential will stop working.')) return;
              setFeedback('');
              setTokenVisible(false);
              enrollment.mutate(cluster.id);
            }}>
              {enrollment.isPending ? 'Issuing token…' : 'Issue or rotate token'}
            </button>
          </div>
          {enrollment.error && <p role="alert" className="text-rose-300">{enrollment.error.message}</p>}
          {token && <div className="flex flex-wrap items-center gap-2">
            <input className={`${codeField} w-full sm:w-auto`} aria-label="Agent token" type={tokenVisible ? 'text' : 'password'}
              autoComplete="off" readOnly value={token} onFocus={(event) => event.currentTarget.select()} />
            <button type="button" className="tp-button tp-button-primary" onClick={() =>
              copy(token, bash ? 'Token copied. Paste into Bash and press Enter.' : 'Token copied. Return to PowerShell and press Enter.', 'Select and copy the token manually.')}>
              <Copy size={16} aria-hidden="true" /> Copy token
            </button>
            <button type="button" className="tp-button" onClick={() => setTokenVisible((visible) => !visible)}>
              {tokenVisible ? 'Hide token' : 'Show token'}
            </button>
          </div>}
        </li>
      </ol>

      <p role="status" className={feedback ? 'text-sm text-slate-300' : 'visually-hidden'}>{feedback}</p>
      <details className="border-t border-slate-800 pt-3 text-sm text-slate-300">
        <summary className="cursor-pointer font-medium">Manual or Kubernetes setup</summary>
        <p className="mt-2">Set <code>TRACEPULSE_AGENT_CLUSTER_ID</code> to the value below and store the issued token as <code>TRACEPULSE_AGENT_TOKEN</code> in a Kubernetes Secret.</p>
        <input className={`${codeField} mt-2 w-full`} aria-label="Agent cluster ID" readOnly value={cluster.id}
          onFocus={(event) => event.currentTarget.select()} />
      </details>
    </section>
  );
}
