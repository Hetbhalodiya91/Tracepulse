import { useEffect, useRef, useState } from 'react';
import { Minus, Plus, Scale } from 'lucide-react';
import type { Workload } from '../../types/api';

interface InlineScalePopoverProps {
  workload: Workload;
  onApply: (workloadId: string, desiredReplicas: number, reason: string) => Promise<void>;
  disabled?: boolean;
}

export function InlineScalePopover({ workload, onApply, disabled }: InlineScalePopoverProps) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(workload.desiredReplicas);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setValue(workload.desiredReplicas);
      setError(null);
      window.setTimeout(() => inputRef.current?.select(), 0);
    }
  }, [open, workload.desiredReplicas]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    const next = Math.max(0, Math.min(200, Math.round(value)));
    setSubmitting(true);
    setError(null);
    try {
      await onApply(workload.id, next, `Quick scale from ${workload.desiredReplicas} to ${next} via Workloads table`);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scale failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      ref={containerRef}
      className="relative inline-flex"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className="tp-button tp-button-primary min-h-8 h-8 px-2.5 text-xs gap-1.5"
      >
        <Scale className="h-3.5 w-3.5" aria-hidden="true" />
        Scale
      </button>

      {open && (
        <form
          onSubmit={submit}
          role="dialog"
          aria-label={`Quick scale ${workload.name}`}
          className="absolute right-0 top-[calc(100%+6px)] z-40 w-56 rounded-xl border p-3 shadow-2xl"
          style={{
            background: 'var(--tp-surface)',
            borderColor: 'var(--tp-border-strong)',
            boxShadow: 'var(--tp-shadow-dialog)',
          }}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--tp-muted)' }}>
              Replicas
            </span>
            <span className="text-[11px] tabular-nums" style={{ color: 'var(--tp-muted)' }}>
              Current: {workload.desiredReplicas}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Decrease replicas"
              onClick={() => setValue((v) => Math.max(0, v - 1))}
              disabled={value <= 0 || submitting}
              className="tp-icon-button h-8 w-8 shrink-0"
            >
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <input
              ref={inputRef}
              type="number"
              min={0}
              max={200}
              aria-label="Desired replicas"
              value={value}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                setValue(Number.isFinite(parsed) ? Math.max(0, Math.min(200, parsed)) : 0);
              }}
              className="tp-input h-8 w-full rounded-lg border px-2 text-center text-sm font-semibold tabular-nums"
            />
            <button
              type="button"
              aria-label="Increase replicas"
              onClick={() => setValue((v) => Math.min(200, v + 1))}
              disabled={value >= 200 || submitting}
              className="tp-icon-button h-8 w-8 shrink-0"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {error && (
            <p role="alert" className="mt-2 text-[11px]" style={{ color: 'var(--tp-danger-text)' }}>
              {error}
            </p>
          )}

          <div className="mt-2.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="tp-button min-h-7 h-7 px-2.5 text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="tp-button tp-button-primary min-h-7 h-7 flex-1 px-2.5 text-xs"
            >
              {submitting ? 'Applying…' : 'Apply'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
