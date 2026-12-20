import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Box, History, X } from 'lucide-react';
import { api } from '../services/api';
import type { Workload } from '../types/api';

interface PodsDrawerDialogProps {
  workload: Workload | null;
  showPods: boolean;
  onClose: () => void;
}

export function PodsDrawerDialog({ workload, showPods, onClose }: PodsDrawerDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [lastWorkload, setLastWorkload] = useState<Workload | null>(null);
  const displayedWorkload = workload ?? lastWorkload;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (workload) {
      setLastWorkload(workload);
      if (!dialog.open) dialog.showModal();
    } else if (!workload && dialog.open) {
      dialog.close();
    }
  }, [workload]);

  const podsQuery = useQuery({
    queryKey: ['workload-pods', displayedWorkload?.id],
    queryFn: () => api.listPods(displayedWorkload!.id),
    enabled: Boolean(workload) && showPods,
  });

  const eventsQuery = useQuery({
    queryKey: ['workload-events', displayedWorkload?.id],
    queryFn: () => api.listScalingEvents(displayedWorkload!.id),
    enabled: Boolean(workload),
  });

  return (
    <dialog
      ref={dialogRef}
      className="tp-dialog"
      aria-labelledby="pods-dialog-title"
      inert={!workload}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {displayedWorkload && (
        <div className="p-6 max-h-[85vh] overflow-y-auto space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 id="pods-dialog-title" className="text-lg font-semibold text-white">
                {displayedWorkload.namespace} / {displayedWorkload.name}
              </h1>
              <p className="text-xs text-slate-400">
                Image: <span className="font-mono text-slate-300">{displayedWorkload.image || 'n/a'}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close workload details"
              className="min-h-9 min-w-9 inline-flex items-center justify-center rounded-lg border border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {showPods && <section aria-labelledby="pods-heading">
            <h2 id="pods-heading" className="text-sm font-semibold text-slate-200 flex items-center gap-2 mb-3">
              <Box className="h-4 w-4 text-sky-400" aria-hidden="true" />
              Running Pods ({podsQuery.data?.length ?? '…'})
            </h2>
            {podsQuery.isLoading && <p className="text-sm text-slate-400">Loading pods…</p>}
            {podsQuery.error && (
              <p className="text-sm text-red-300">{(podsQuery.error as Error).message}</p>
            )}
            {podsQuery.data && (
              <ul className="space-y-2">
                {podsQuery.data.map((pod) => (
                  <li
                    key={pod.name}
                    className="rounded-lg border border-slate-800 bg-slate-950 px-3.5 py-2.5 flex items-center justify-between gap-4 text-sm"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-slate-100 truncate">{pod.name}</div>
                      <div className="text-xs text-slate-400">
                        Node: {pod.nodeName || 'pending'} · IP: {pod.podIp || 'pending'} · Restarts: {pod.restarts}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 px-2.5 py-0.5 rounded-full text-xs font-medium ${
                        pod.ready
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                      }`}
                    >
                      {pod.phase}
                    </span>
                  </li>
                ))}
                {podsQuery.data.length === 0 && (
                  <li className="text-sm text-slate-400">0 pods currently scheduled.</li>
                )}
              </ul>
            )}
          </section>}

          <section aria-labelledby="history-heading">
            <h2 id="history-heading" className="text-sm font-semibold text-slate-200 flex items-center gap-2 mb-3">
              <History className="h-4 w-4 text-sky-400" aria-hidden="true" />
              Scaling History
            </h2>
            {eventsQuery.isLoading && <p className="text-sm text-slate-400">Loading history…</p>}
            {eventsQuery.data && eventsQuery.data.length === 0 && (
              <p className="text-sm text-slate-400">No scaling events recorded yet.</p>
            )}
            {eventsQuery.data && eventsQuery.data.length > 0 && (
              <ul className="space-y-2">
                {eventsQuery.data.map((ev) => (
                  <li
                    key={ev.id}
                    className="rounded-lg border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-100">
                        {ev.previousReplicas} → {ev.desiredReplicas} pods ({ev.triggerSource})
                      </span>
                      <span className="text-xs text-slate-400">
                        {new Date(ev.createdAt).toLocaleString()}
                      </span>
                    </div>
                    {ev.reason && <p className="text-xs text-slate-400 mt-1">{ev.reason}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </dialog>
  );
}
