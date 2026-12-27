import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Boxes, CornerDownLeft, Search } from 'lucide-react';
import type { Incident, Workload } from '../types/api';

export interface CommandPageItem {
  id: string;
  label: string;
  group: string;
  icon: typeof Boxes;
}

interface CommandEntry {
  key: string;
  kind: 'page' | 'workload' | 'incident';
  label: string;
  subtitle: string;
  icon: typeof Boxes;
  action: () => void;
}

export function CommandPalette({
  open,
  onClose,
  pages,
  workloads,
  incidents,
  onSelectPage,
  onSelectWorkload,
  onSelectIncident,
}: {
  open: boolean;
  onClose: () => void;
  pages: readonly CommandPageItem[];
  workloads: Workload[];
  incidents: Incident[];
  onSelectPage: (id: string) => void;
  onSelectWorkload: (workload: Workload) => void;
  onSelectIncident: () => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const entries: CommandEntry[] = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: CommandEntry[] = [];

    for (const page of pages) {
      if (!q || page.label.toLowerCase().includes(q) || page.group.toLowerCase().includes(q)) {
        list.push({
          key: `page-${page.id}`,
          kind: 'page',
          label: page.label,
          subtitle: page.group,
          icon: page.icon,
          action: () => {
            onSelectPage(page.id);
            onClose();
          },
        });
      }
    }

    for (const w of workloads) {
      if (!q || w.name.toLowerCase().includes(q) || w.namespace.toLowerCase().includes(q)) {
        list.push({
          key: `wl-${w.id}`,
          kind: 'workload',
          label: w.name,
          subtitle: `${w.namespace} · ${w.readyReplicas}/${w.desiredReplicas} ready`,
          icon: Boxes,
          action: () => {
            onSelectWorkload(w);
            onClose();
          },
        });
      }
    }

    for (const inc of incidents.filter((i) => !i.resolvedAt).slice(0, 6)) {
      if (!q || inc.summary.toLowerCase().includes(q) || inc.ruleCode.toLowerCase().includes(q)) {
        list.push({
          key: `inc-${inc.id}`,
          kind: 'incident',
          label: inc.summary,
          subtitle: `Incident · ${inc.ruleCode}`,
          icon: AlertTriangle,
          action: () => {
            onSelectIncident();
            onClose();
          },
        });
      }
    }

    return list.slice(0, 20);
  }, [query, pages, workloads, incidents, onSelectPage, onSelectWorkload, onSelectIncident, onClose]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      style={{ background: 'var(--tp-backdrop)', backdropFilter: 'blur(4px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border"
        style={{
          borderColor: 'var(--tp-border-strong)',
          background: 'var(--tp-surface)',
          boxShadow: 'var(--tp-shadow-dialog)',
        }}
      >
        <div
          className="flex items-center gap-2.5 border-b px-4 py-3"
          style={{ borderColor: 'var(--tp-border)' }}
        >
          <Search size={16} className="shrink-0 text-slate-400" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            aria-label="Search pages, workloads, and incidents"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => Math.min(entries.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && entries[activeIndex]) {
                e.preventDefault();
                entries[activeIndex].action();
              }
            }}
            placeholder="Jump to workload, page, or incident…"
            className="w-full bg-transparent text-sm text-white outline-none placeholder:text-slate-400"
          />
          <kbd
            className="shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold text-slate-400"
            style={{ borderColor: 'var(--tp-border-strong)', background: 'var(--tp-surface-elevated)' }}
          >
            ESC
          </kbd>
        </div>

        <ul className="max-h-80 overflow-y-auto p-2" role="listbox">
          {entries.length === 0 ? (
            <li className="py-8 text-center text-xs text-slate-400">No matching pages, workloads, or incidents.</li>
          ) : (
            entries.map((entry, index) => {
              const Icon = entry.icon;
              const isActive = index === activeIndex;
              return (
                <li key={entry.key} role="option" aria-selected={isActive}>
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={entry.action}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors"
                    style={{
                      background: isActive ? 'var(--tp-accent-soft)' : 'transparent',
                      color: isActive ? 'var(--tp-accent-text)' : 'var(--tp-text)',
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon size={15} className="shrink-0 opacity-80" aria-hidden="true" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{entry.label}</span>
                        <span className="block truncate text-[11px] text-slate-400">{entry.subtitle}</span>
                      </span>
                    </span>
                    {isActive && <CornerDownLeft size={13} className="shrink-0 opacity-70" aria-hidden="true" />}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </div>
  );
}
