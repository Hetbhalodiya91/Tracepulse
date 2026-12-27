import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, Mail, Send, Sparkles } from 'lucide-react';
import { api, request } from '../services/api';
import { EmptyState, PanelSkeleton, StatusBadge } from './ui';

export function AlertDestinations({ clusterId }: { clusterId: string }) {
  const status = useQuery({
    queryKey: ['alert-destinations', clusterId],
    queryFn: () => request<{ webhook: boolean; slack: boolean }>('/api/v1/clusters/' + clusterId + '/alert-destinations'),
  });
  return <section className="tp-panel space-y-3 p-5 text-sm text-slate-300">
    <h2 className="text-base font-semibold text-white">Cluster delivery</h2>
    {status.data ? <div className="flex flex-wrap gap-4">
      <span>HTTPS webhook · {status.data.webhook ? 'Configured' : 'Not configured'}</span>
      <span>Slack · {status.data.slack ? 'Configured' : 'Not configured'}</span>
    </div> : <p role="status">{status.error?.message ?? 'Checking destinations…'}</p>}
    <details>
      <summary className="cursor-pointer text-sky-300">Configure webhook delivery</summary>
      <p className="mt-3 break-words">Set TRACEPULSE_ALERT_WEBHOOK_CLUSTER_ID to <code>{clusterId}</code> in the server environment. Store the HTTPS destination in TRACEPULSE_ALERT_WEBHOOK_URL or TRACEPULSE_SLACK_WEBHOOK_URL and restart the server. Only one cluster can receive these webhooks per server.</p>
    </details>
    <p>Incident email uses the server’s SMTP settings and enabled channel recipients. With no recipients configured, administrators receive alerts. A channel test uses the SMTP settings entered below.</p>
  </section>;
}

interface NotificationsPanelProps {
  onStatus: (msg: string) => void;
}

export function NotificationsPanel({ onStatus }: NotificationsPanelProps) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('Primary DevOps SMTP');
  const [smtpHost, setSmtpHost] = useState('localhost');
  const [smtpPort, setSmtpPort] = useState(1025);
  const [smtpUsername, setSmtpUsername] = useState('');
  const [fromAddress, setFromAddress] = useState('alerts@tracepulse.io');
  const [recipients, setRecipients] = useState('developer@example.com');
  const [testPassword, setTestPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const channelsQuery = useQuery({
    queryKey: ['notification-channels'],
    queryFn: api.listNotificationChannels,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api.createNotificationChannel({
        name,
        smtpHost,
        smtpPort,
        smtpUsername,
        fromAddress,
        recipients,
        enabled: true,
      }),
    onSuccess: () => {
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['notification-channels'] });
      onStatus('SMTP notification channel saved.');
    },
    onError: (err) => setError((err as Error).message),
  });

  const testMutation = useMutation({
    mutationFn: (channelId: string) => api.testNotificationChannel(channelId, testPassword),
    onSuccess: (res) => {
      setError(null);
      onStatus(res.message);
    },
    onError: (err) => setError((err as Error).message),
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <section className="tp-panel p-4 sm:p-6" aria-labelledby="smtp-form-heading">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 id="smtp-form-heading" className="text-base font-semibold text-white flex items-center gap-2">
            <Mail className="h-4 w-4" style={{ color: 'var(--tp-accent)' }} aria-hidden="true" />
            Add Email (SMTP) Alert Channel
          </h2>
          <button
            type="button"
            className="tp-button min-h-8 px-2.5 text-xs"
            onClick={() => {
              setName('Local Mailpit Dev');
              setSmtpHost('localhost');
              setSmtpPort(1025);
              setSmtpUsername('');
              setFromAddress('alerts@tracepulse.local');
            }}
          >
            <Sparkles size={12} aria-hidden="true" />
            Mailpit preset
          </button>
        </div>

        {error && (
          <div role="alert" className="mb-4 rounded-lg border border-red-500/40 bg-red-950/50 px-3 py-2 text-sm text-red-200">
            {error}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
          className="space-y-4"
        >
          <div>
            <label htmlFor="smtp-name" className="block text-sm font-medium text-slate-200 mb-1">
              Channel name
            </label>
            <input
              id="smtp-name"
              name="name"
              type="text"
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="smtp-host" className="block text-sm font-medium text-slate-200 mb-1">
                SMTP host
              </label>
              <input
                id="smtp-host"
                name="smtpHost"
                type="text"
                required
                maxLength={255}
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
                className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="smtp-port" className="block text-sm font-medium text-slate-200 mb-1">
                Port
              </label>
              <input
                id="smtp-port"
                name="smtpPort"
                type="number"
                min={1}
                max={65535}
                required
                value={smtpPort}
                onChange={(e) => setSmtpPort(Number(e.target.value))}
                className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />
            </div>
          </div>

          <div>
            <label htmlFor="smtp-from" className="block text-sm font-medium text-slate-200 mb-1">
              From email
            </label>
            <input
              id="smtp-from"
              name="fromAddress"
              type="email"
              required
              maxLength={255}
              value={fromAddress}
              onChange={(e) => setFromAddress(e.target.value)}
              className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="smtp-username" className="block text-sm font-medium text-slate-200 mb-1">
                SMTP username <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="smtp-username"
                name="smtpUsername"
                type="text"
                maxLength={255}
                value={smtpUsername}
                onChange={(e) => setSmtpUsername(e.target.value)}
                className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label htmlFor="smtp-test-pass" className="block text-sm font-medium text-slate-200">
                  SMTP password <span className="font-normal text-slate-400">(optional)</span>
                </label>
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide SMTP password' : 'Show SMTP password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white"
                >
                  {showPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              <input
                id="smtp-test-pass"
                type={showPassword ? 'text' : 'password'}
                value={testPassword}
                onChange={(e) => setTestPassword(e.target.value)}
                placeholder="For test email auth"
                className="tp-input w-full rounded-lg border px-3 py-2"
              />
            </div>
          </div>

          <div>
            <label htmlFor="smtp-recipients" className="block text-sm font-medium text-slate-200 mb-1">
              Recipient emails
            </label>
            <span id="recipients-hint" className="block text-xs text-slate-400 mb-1">
              Comma-separated developer or on-call addresses.
            </span>
            <input
              id="smtp-recipients"
              name="recipients"
              type="email"
              multiple
              required
              maxLength={1000}
              aria-describedby="recipients-hint"
              value={recipients}
              onChange={(e) => setRecipients(e.target.value)}
              className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
          </div>

          <button
            type="submit"
            disabled={createMutation.isPending}
            className="tp-button tp-button-primary"
          >
            {createMutation.isPending ? 'Saving…' : 'Save SMTP Channel'}
          </button>
        </form>
      </section>

      <section className="tp-panel p-4 sm:p-6" aria-labelledby="smtp-list-heading">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2 id="smtp-list-heading" className="text-base font-semibold text-white">
            Configured Channels
          </h2>
          <StatusBadge tone="neutral">{channelsQuery.data?.length ?? 0} total</StatusBadge>
        </div>

        {channelsQuery.isLoading && <PanelSkeleton rows={2} label="Loading channels…" />}
        {channelsQuery.error && (
          <div role="alert" className="mb-4 rounded-lg border border-red-500/40 bg-red-950/50 px-3 py-2 text-sm text-red-200">
            {(channelsQuery.error as Error).message}
          </div>
        )}
        {channelsQuery.data && channelsQuery.data.length === 0 && (
          <EmptyState
            icon={<Mail size={20} />}
            title="No SMTP channels yet"
            description="Save a channel on the left or click Mailpit preset for local dev testing (port 1025)."
          />
        )}
        <ul className="space-y-2.5">
          {channelsQuery.data?.map((ch) => (
            <li key={ch.id} className="tp-panel p-3.5 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="font-semibold text-sm text-white truncate">{ch.name}</div>
                <div className="text-xs text-slate-400 truncate">
                  {ch.smtpHost}:{ch.smtpPort} · To: {ch.recipients}
                </div>
              </div>
              <button
                type="button"
                onClick={() => testMutation.mutate(ch.id)}
                disabled={testMutation.isPending}
                className="tp-button min-h-8 shrink-0 px-3 text-xs"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                Send Test
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
