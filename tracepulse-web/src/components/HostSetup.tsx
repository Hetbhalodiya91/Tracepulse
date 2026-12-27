import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../services/api';
import type { Host } from './HostsView';

declare const __HOST_SHA256__: string;

const sources = {
  external: { label: 'Public website', field: 'HTTPS address', example: 'https://events.example.org/readyz' },
  compose: { label: 'Docker Compose', field: 'Project name', example: 'campus' },
  unit: { label: 'Linux service', field: 'Systemd unit', example: 'nginx.service' },
  check: { label: 'Local website', field: 'Local readiness address', example: 'http://127.0.0.1:3000/readyz' },
};
type Source = keyof typeof sources;
const input = 'w-full min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100';

function valid(source: Source, value: string) {
  if (source === 'compose') return /^[a-z0-9][a-z0-9_-]{0,159}$/.test(value);
  if (source === 'unit') return /^[a-zA-Z0-9_@.:-]{1,152}\.service$/.test(value);
  const match = source === 'check'
    ? /^http:\/\/(?:127\.0\.0\.1|\[::1\]):(\d{1,5})\/[a-zA-Z0-9_./~-]*$/.exec(value)
    : /^https:\/\/[a-zA-Z0-9.-]{1,253}(?::(\d{1,5}))?(?:\/[a-zA-Z0-9_./~-]*)?$/.exec(value);
  if (!match || (match[1] && (+match[1] < 1 || +match[1] > 65535))) return false;
  if (source === 'check') return true;
  return value.slice(8).split(/[/:]/)[0].split('.').every(part => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(part));
}

function setupCommand(id: string, source: Source, value: string, windows: boolean) {
  if (!valid(source, value) || !/^[a-f0-9-]{36}$/.test(id)) return '';
  const base = window.location.origin;
  if (!/^https?:\/\/[a-zA-Z0-9.\[\]:-]+$/.test(base)) return '';
  const url = base + '/tracepulse-host.pyz';
  const target = source === 'external' || source === 'check' ? 'site=' + value : value;
  const args = " --server '" + base + "' --host-id " + id + ' --' + source + " '" + target + "'";
  if (windows) return [
    "$file = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString() + '.pyz')",
    "Invoke-WebRequest -UseBasicParsing -Uri '" + url + "' -OutFile $file -ErrorAction Stop",
    "if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne '" + __HOST_SHA256__ + "') { throw 'Agent verification failed' }",
    'python -I $file' + args,
  ].join('; ');
  return [
    'file=$(mktemp)',
    "curl -fsS '" + url + "' -o \"$file\"",
    "printf '%s  %s\\n' '" + __HOST_SHA256__ + "' \"$file\" | sha256sum -c -",
    'python3 -I "$file"' + args,
  ].join(' && ');
}

function DeploymentChecks() {
  const options = useQuery({ queryKey: ['auth-options'], queryFn: api.options });
  return <details className="rounded-lg border border-slate-700 p-3">
    <summary className="cursor-pointer font-medium text-slate-100">Production checks</summary>
    <ul className="mt-2 space-y-1">
      <li>{location.protocol === 'https:' ? 'Dashboard uses HTTPS.' : 'Use an HTTPS dashboard for remote monitoring.'}</li>
      {!options.data ? <li>{options.isError ? 'Could not verify server access settings.' : 'Checking access settings…'}</li> : <>
        <li>{!options.data.registration ? 'Registration is closed.' : options.data.codeRequired
          ? 'Registration requires a code.' : 'Open registration is enabled. Restrict it before public deployment.'}</li>
        <li>{options.data.direct ? 'Direct cluster connections are allowed. Review access before deployment.'
          : 'Direct cluster connections are disabled.'}</li>
      </>}
    </ul>
  </details>;
}

export function HostSetup({ credential, host, unavailable, close }: {
  credential: { id: string; token: string }; host?: Host; unavailable: boolean; close: () => void;
}) {
  const [source, select] = useState<Source>('external');
  const [value, setValue] = useState('');
  const [windows, setWindows] = useState(false);
  const [feedback, setFeedback] = useState('');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const secure = location.protocol === 'https:' || loopback;
  const command = secure ? setupCommand(credential.id, source, value, windows) : '';
  const connected = host?.reportedAt && !host.stale && !unavailable;
  const snapshot = host?.snapshot;
  const warning = snapshot?.services.some(s => s.state !== 'RUNNING' || s.health === 'UNHEALTHY')
    || snapshot?.checks?.some(check => check.failures > 0);
  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback(label + ' copied.');
    } catch { setFeedback('Select the text and copy it manually.'); }
  }
  return <section aria-label="Server setup" className="space-y-4 rounded-xl border border-slate-700 bg-slate-900/60 p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="break-all text-lg font-semibold text-white">Connect {host?.name || 'your server'}</h2>
      <button className="tp-button" onClick={close}>Hide token</button>
    </div>
    <DeploymentChecks />
    <h3 className="font-semibold text-white">1. Choose what to monitor</h3>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1">Monitor type
        <select className={input} value={source} onChange={e => {
          const next = e.target.value as Source;
          select(next); setValue(''); setFeedback('');
          if (next === 'unit') setWindows(false);
        }}>
          {Object.entries(sources).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1">{sources[source].field}
        <input className={input} placeholder={sources[source].example} value={value}
          onChange={e => { setValue(e.target.value.trim()); setFeedback(''); }} />
      </label>
    </div>
    {value && !valid(source, value) && <p role="alert" className="text-amber-200">Use a value like {sources[source].example}.</p>}
    <p>{source === 'external' ? 'Run the probe outside your website’s network. Use a public endpoint that returns HTTP 2xx without redirects.'
      : source === 'compose' ? 'Find the project name with docker compose ls on the Docker host.'
      : source === 'unit' ? 'Use systemctl list-units --type=service on the Linux server to find the unit name.'
      : 'Run the probe on the machine serving this address.'}</p>
    <h3 className="font-semibold text-white">2. Download and start the agent</h3>
    <label className="grid max-w-sm gap-1">Terminal
      <select className={input} value={windows ? 'windows' : 'linux'} onChange={e => { setWindows(e.target.value === 'windows'); setFeedback(''); }}>
        <option value="linux">Linux · Bash</option>
        {source !== 'unit' && <option value="windows">Windows · PowerShell</option>}
      </select>
    </label>
    {loopback && <p className="text-amber-200">This address only works on the dashboard machine. For another server, open TracePulse at its public HTTPS address first.</p>}
    {!secure && <p role="alert">Open TracePulse over HTTPS before downloading the agent.</p>}
    {command && <>
      <p>Requires Python 3.9+{!windows && ', curl and sha256sum'}. The command verifies the download and starts read-only monitoring. Keep the terminal open.</p>
      <textarea className={input + ' font-mono text-xs'} rows={5} aria-label="Setup command" readOnly value={command} onFocus={e => e.target.select()} />
      <button className="tp-button tp-button-primary" onClick={() => copy(command, 'Command')}>Copy command</button>
    </>}
    <h3 className="font-semibold text-white">3. Paste the token when prompted</h3>
    <p>Save this token privately before leaving. It cannot be displayed again.</p>
    <div className="flex flex-wrap gap-2">
      <input aria-label="Server token" type="password" readOnly className={input + ' flex-1'} value={credential.token} onFocus={e => e.target.select()} />
      <button className="tp-button" onClick={() => copy(credential.token, 'Token')}>Copy token</button>
    </div>
    <p role="status">{feedback}</p>
    <div role="status" className={'rounded-lg border p-3 ' + (connected && !warning ? 'border-emerald-800 text-emerald-200' : 'border-amber-700 text-amber-200')}>
      {connected ? warning ? 'Report received. Review the failed checks or service state below.' : 'Connected. Fresh report received.'
        : unavailable ? 'Unable to verify the report. Check dashboard connectivity.'
        : host?.reportedAt ? 'The last report is stale. Check the agent terminal.' : 'Waiting for the agent. Reports refresh every 10 seconds.'}
    </div>
    {connected && <button className="tp-button tp-button-primary" onClick={close}>Finish setup</button>}
  </section>;
}
