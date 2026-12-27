import { useEffect, useRef, useState } from 'react';
import { Scale, X } from 'lucide-react';
import type { Workload } from '../types/api';

interface ScaleDialogProps {
  workload: Workload | null;
  onClose: () => void;
  onConfirm: (workloadId: string, desiredReplicas: number, reason: string) => Promise<void>;
}

export function ScaleDialog({ workload, onClose, onConfirm }: ScaleDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [lastWorkload, setLastWorkload] = useState<Workload | null>(null);
  const [desiredReplicas, setDesiredReplicas] = useState('1');
  const [reason, setReason] = useState('Manual scaling from TracePulse dashboard');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (workload) {
      setLastWorkload(workload);
      setDesiredReplicas(String(workload.desiredReplicas));
      setReason('Manual scaling from TracePulse dashboard');
      setError(null);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [workload]);

  const displayedWorkload = workload ?? lastWorkload;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!workload) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(workload.id, Number(desiredReplicas), reason);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to scale workload');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="tp-dialog"
      aria-labelledby="scale-dialog-title"
      inert={!workload}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {displayedWorkload && (
        <div className="p-6">
          <div className="flex items-start justify-between gap-4 mb-4">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
                <Scale className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <h1 id="scale-dialog-title" className="text-lg font-semibold text-white">
                  Scale {displayedWorkload.name}
                </h1>
                <p className="text-xs text-slate-400">
                  Namespace: <span className="text-slate-200">{displayedWorkload.namespace}</span> · Current desired:{' '}
                  <span className="text-slate-200">{displayedWorkload.desiredReplicas}</span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close scale dialog"
              className="tp-icon-button h-9 w-9 shrink-0"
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
              <label htmlFor="desired-replicas" className="block text-sm font-medium text-slate-200 mb-1">
                Desired replicas (0–200)
              </label>
              <input
                id="desired-replicas"
                name="desiredReplicas"
                type="number"
                min={0}
                max={200}
                required
                value={desiredReplicas}
                onChange={(e) => setDesiredReplicas(e.target.value)}
                className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="scale-reason" className="block text-sm font-medium text-slate-200 mb-1">
                Audit reason
              </label>
              <input
                id="scale-reason"
                name="reason"
                type="text"
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="tp-button"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || desiredReplicas === ''}
                className="tp-button tp-button-primary"
              >
                {submitting ? 'Applying scale…' : desiredReplicas === '' ? 'Apply scale' : `Scale to ${desiredReplicas} pods`}
              </button>
            </div>
          </form>
        </div>
      )}
    </dialog>
  );
}
