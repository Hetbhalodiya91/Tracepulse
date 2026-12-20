import { useEffect, useRef, useState } from 'react';
import { Server, X } from 'lucide-react';
import type { ClusterMode } from '../types/api';
import { api } from '../services/api';

interface RegisterClusterDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    name: string;
    mode: ClusterMode;
    agentUrl?: string;
    kubeconfigPath?: string;
    kubeContext?: string;
  }) => Promise<void>;
}

export function RegisterClusterDialog({ open, onClose, onSubmit }: RegisterClusterDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<ClusterMode>('AGENT');
  const [direct, setDirect] = useState(false);
  const [agentUrl, setAgentUrl] = useState('');
  const [kubeconfigPath, setKubeconfigPath] = useState('');
  const [kubeContext, setKubeContext] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setName('');
      setMode('AGENT');
      setDirect(false);
      api.options().then(options => setDirect(options.direct)).catch(() => setDirect(false));
      setAgentUrl('');
      setKubeconfigPath('');
      setKubeContext('');
      setError(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const live = mode === 'KUBERNETES';
      const remoteUrl = live ? agentUrl.trim() : '';
      await onSubmit({
        name,
        mode,
        agentUrl: remoteUrl || undefined,
        kubeconfigPath: live && !remoteUrl ? kubeconfigPath.trim() || undefined : undefined,
        kubeContext: live && !remoteUrl ? kubeContext.trim() || undefined : undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register cluster');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="tp-dialog"
      aria-labelledby="register-cluster-title"
      inert={!open}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
              <Server className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h1 id="register-cluster-title" className="text-lg font-semibold text-white">
                Connect Kubernetes Cluster
              </h1>
              <p className="text-xs text-slate-400">Use an outbound agent to connect a live cluster or try a simulated demo.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cluster registration dialog"
            className="min-h-9 min-w-9 inline-flex items-center justify-center rounded-lg border border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div role="alert" className="mb-4 rounded-lg border border-red-500/40 bg-red-950/50 px-3 py-2 text-sm text-red-200">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="cluster-name" className="block text-sm font-medium text-slate-200 mb-1">
              Cluster name
            </label>
            <input
              id="cluster-name"
              placeholder="production-east"
              name="name"
              type="text"
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
            />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-200">Connection mode</legend>
            <div className="grid gap-3 sm:grid-cols-3">
              {direct && (
              <label className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm cursor-pointer">
                <input
                  type="radio"
                  name="clusterMode"
                  value="KUBERNETES"
                  checked={mode === 'KUBERNETES'}
                  onChange={() => setMode('KUBERNETES')}
                  className="accent-sky-500"
                />
                <span>Live Kubernetes</span>
              </label>
              )}
              <label className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm cursor-pointer">
                <input
                  type="radio"
                  name="clusterMode"
                  value="SIMULATED"
                  checked={mode === 'SIMULATED'}
                  onChange={() => setMode('SIMULATED')}
                  className="accent-sky-500"
                />
                <span>Simulated Demo</span>
              </label>
              <label className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm cursor-pointer">
                <input type="radio" name="clusterMode" value="AGENT" checked={mode === 'AGENT'}
                  onChange={() => setMode('AGENT')} className="accent-sky-500" />
                <span>Outbound Agent</span>
              </label>
            </div>
          </fieldset>

          {mode === 'KUBERNETES' && (
            <>
              <div>
                <label htmlFor="agent-url" className="block text-sm font-medium text-slate-200 mb-1">
                  Remote TracePulse Agent URL (optional)
                </label>
                <span id="agent-url-hint" className="block text-xs text-slate-400 mb-1">
                  Enter an agent URL such as http://localhost:8081, or leave it blank to use kubeconfig.
                </span>
                <input
                  id="agent-url"
                  name="agentUrl"
                  type="url"
                  maxLength={500}
                  aria-describedby="agent-url-hint"
                  placeholder="http://localhost:8081"
                  value={agentUrl}
                  onChange={(e) => setAgentUrl(e.target.value)}
                  className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="kube-context" className="block text-sm font-medium text-slate-200 mb-1">
                    Kubeconfig context
                  </label>
                  <input
                    id="kube-context"
                    name="kubeContext"
                    type="text"
                    maxLength={120}
                    disabled={Boolean(agentUrl.trim())}
                    placeholder="kind-tracepulse-local"
                    value={kubeContext}
                    onChange={(e) => setKubeContext(e.target.value)}
                    className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="kubeconfig-path" className="block text-sm font-medium text-slate-200 mb-1">
                    Kubeconfig path
                  </label>
                  <input
                    id="kubeconfig-path"
                    name="kubeconfigPath"
                    type="text"
                    maxLength={500}
                    disabled={Boolean(agentUrl.trim())}
                    placeholder="Default ~/.kube/config"
                    value={kubeconfigPath}
                    onChange={(e) => setKubeconfigPath(e.target.value)}
                    className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
                  />
                </div>
              </div>
            </>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-10 px-4 py-2 rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 text-sm font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="tp-button tp-button-primary"
            >
              {submitting ? 'Connecting…' : 'Connect Cluster'}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
