import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Database, Search } from 'lucide-react';
import { api } from '../services/api';
import { useAuthStore } from '../stores/authStore';
import type { Cluster, DatabaseHealth, Incident } from '../types/api';
import { usePagination } from './Pagination';
import { EmptyState, PanelSkeleton, SlideOverDrawer, StatusBadge, type StatusTone } from './ui';

function DatabaseActivity({ activity: a }: Pick<DatabaseHealth, 'activity'>) {
  if (!a) return null;
  return (
    <div className="space-y-1 tabular-nums text-slate-300">
      <p>{a.active} active / {a.idle} idle sessions</p>
      <p>{a.slowQueries} slow queries / {a.lockWaits} lock waits</p>
      <p>{a.longTransactions} long / {a.idleTransactions} idle transactions</p>
      <p>Since reset: {a.deadlocks} deadlocks / cache hit {a.cacheHitPercent == null ? 'unavailable' : a.cacheHitPercent.toFixed(2) + '%'}</p>
    </div>
  );
}

const databaseStatus = {
  UNCONFIGURED: 'PostgreSQL monitoring is not configured for this cluster.',
  WAITING: 'Waiting for the first PostgreSQL health check.',
  HEALTHY: 'No issues detected by available PostgreSQL checks.',
  DEGRADED: 'PostgreSQL issues detected.',
  UNREACHABLE: 'The PostgreSQL monitoring connection is unavailable.',
};

const dbTone: Record<keyof typeof databaseStatus, StatusTone> = {
  UNCONFIGURED: 'neutral',
  WAITING: 'neutral',
  HEALTHY: 'success',
  DEGRADED: 'warning',
  UNREACHABLE: 'danger',
};

type IncidentFilter = 'open' | 'acknowledged' | 'resolved' | 'all';

function formatRelative(ts: string) {
  const secs = Math.max(0, Math.floor((Date.now() - Date.parse(ts)) / 1000));
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
}

export function IncidentsView({ clusters, clusterId }: { clusters: Cluster[]; clusterId: string }) {
  const canAcknowledge = useAuthStore(s => s.user?.role === 'ADMIN' || s.user?.role === 'OPERATOR');
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<IncidentFilter>('all');
  const [dbExpanded, setDbExpanded] = useState(true);
  const [selected, setSelected] = useState<Incident | null>(null);

  const incidents = useQuery({ queryKey: ['incidents'], queryFn: api.listIncidents, staleTime: 5000, refetchInterval: 10000 });
  const health = useQuery({
    queryKey: ['database-health', clusterId],
    queryFn: () => api.databaseHealth(clusterId),
    enabled: Boolean(clusterId),
    refetchInterval: 15000,
  });
  const targets = useQuery({
    queryKey: ['database-targets', clusterId],
    queryFn: () => api.databaseTargets(clusterId),
    enabled: Boolean(clusterId),
    refetchInterval: 15000,
  });
  const confirm = useMutation({
    mutationFn: api.acknowledgeIncident,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['incidents'] }),
  });

  const allIncidents = incidents.data ?? [];
  const openCount = allIncidents.filter((i) => !i.resolvedAt && !i.acknowledgedAt).length;
  const ackCount = allIncidents.filter((i) => !i.resolvedAt && Boolean(i.acknowledgedAt)).length;
  const resolvedCount = allIncidents.filter((i) => Boolean(i.resolvedAt)).length;

  const targetList = targets.data ?? [];
  const targetsDown =
    targetList.filter((t) => t.health.status === 'UNREACHABLE' || t.health.status === 'DEGRADED').length +
    (health.data && (health.data.status === 'UNREACHABLE' || health.data.status === 'DEGRADED') ? 1 : 0);
  const totalTargets = targetList.length + (health.data ? 1 : 0);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allIncidents.filter((inc) => {
      if (filter === 'open' && (inc.resolvedAt || inc.acknowledgedAt)) return false;
      if (filter === 'acknowledged' && (inc.resolvedAt || !inc.acknowledgedAt)) return false;
      if (filter === 'resolved' && !inc.resolvedAt) return false;
      if (q && ![inc.summary, inc.ruleCode, inc.databaseTarget, inc.recommendation].some((v) => v?.toLowerCase().includes(q))) {
        return false;
      }
      return true;
    });
  }, [allIncidents, filter, search]);

  const page = usePagination(JSON.stringify([filter, search]))(filtered, 'Incident pages');
  const clusterName = (id: string) => clusters.find((c) => c.id === id)?.name ?? id;

  return (
    <section className="space-y-5">
      <div className="tp-page-heading">
        <h1>Incidents</h1>
        <p>Monitor PostgreSQL dependency health and manage workspace incidents.</p>
      </div>

      {/* 4-card KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="tp-panel p-3.5">
          <p className="text-xs text-slate-400">Open incidents</p>
          <p className="mt-1 text-2xl font-bold tabular-nums" style={{ color: openCount > 0 ? 'var(--tp-warning-text)' : 'var(--tp-signal-text)' }}>{openCount}</p>
        </div>
        <div className="tp-panel p-3.5">
          <p className="text-xs text-slate-400">Acknowledged</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-white">{ackCount}</p>
        </div>
        <div className="tp-panel p-3.5">
          <p className="text-xs text-slate-400">Resolved</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-white">{resolvedCount}</p>
        </div>
        <div className="tp-panel p-3.5">
          <p className="text-xs text-slate-400">PostgreSQL targets down</p>
          <p className="mt-1 text-2xl font-bold tabular-nums" style={{ color: targetsDown > 0 ? 'var(--tp-danger-text)' : 'var(--tp-signal-text)' }}>
            {targetsDown} / {totalTargets || '—'}
          </p>
        </div>
      </div>

      {/* Section 1: Database & Dependency Health */}
      {clusterId && (
        <section className="space-y-2.5">
          <button
            type="button"
            aria-expanded={dbExpanded}
            onClick={() => setDbExpanded((v) => !v)}
            className="flex items-center gap-1.5 text-sm font-semibold text-white"
          >
            {dbExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            <Database size={15} style={{ color: 'var(--tp-accent)' }} aria-hidden="true" />
            Database &amp; dependency health ({totalTargets})
          </button>

          {dbExpanded && (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {health.data && (
                <article className="tp-panel space-y-1.5 p-4 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="truncate font-semibold text-white">{clusterName(clusterId)}</h3>
                    <StatusBadge dot tone={dbTone[health.data.status]}>
                      <span className="capitalize">{health.data.status.toLowerCase()}</span>
                    </StatusBadge>
                  </div>
                  <p className="text-slate-400">{databaseStatus[health.data.status]}</p>
                  {!!health.data.unavailableRules?.length && <p>Checks unavailable: {health.data.unavailableRules.join(', ')}</p>}
                  <DatabaseActivity activity={health.data.activity} />
                  {health.data.connections && (
                    <p className="tabular-nums text-slate-300">
                      {health.data.connections.connectedClients} / {health.data.connections.usableConnections} conns
                    </p>
                  )}
                </article>
              )}
              {targetList.map((target) => (
                <article key={target.name} className="tp-panel space-y-1.5 p-4 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="truncate font-semibold text-white">{target.name}</h3>
                    <StatusBadge dot tone={dbTone[target.health.status]}>
                      <span className="capitalize">{target.health.status.toLowerCase()}</span>
                    </StatusBadge>
                  </div>
                  <p className="text-slate-400">{target.namespace} / {target.workload}</p>
                  <DatabaseActivity activity={target.health.activity} />
                  {target.health.connections && (
                    <p className="tabular-nums text-slate-300">
                      {target.health.connections.connectedClients} / {target.health.connections.usableConnections} conns
                    </p>
                  )}
                </article>
              ))}
              {health.isPending && <PanelSkeleton rows={1} label="Loading database health…" />}
            </div>
          )}
          {(health.error || targets.error) && (
            <p role="alert" className="text-xs text-rose-300">{(health.error || targets.error)?.message}</p>
          )}
        </section>
      )}

      {/* Section 2: Active Incidents */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-white">Workspace incidents</h2>
          <div className="tp-topo-segmented" role="group" aria-label="Incident status filter">
            {([
              ['all', `All (${allIncidents.length})`],
              ['open', `Open (${openCount})`],
              ['acknowledged', `Ack (${ackCount})`],
              ['resolved', `Resolved (${resolvedCount})`],
            ] as const).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>
            ))}
          </div>
        </div>

        {allIncidents.length > 0 && (
          <span className="tp-search min-h-9 max-w-md">
            <Search size={14} aria-hidden="true" />
            <input type="search" aria-label="Search incidents" placeholder="Search incidents by summary, rule, or DB" value={search} onChange={(e) => setSearch(e.target.value)} />
          </span>
        )}

        {(incidents.error || confirm.error) && (
          <p role="alert" className="text-sm text-rose-300">{(incidents.error || confirm.error)?.message}</p>
        )}
        {incidents.isPending && <PanelSkeleton rows={3} label="Loading incidents…" />}

        {!incidents.isPending && filtered.length === 0 && (
          <EmptyState
            icon={<CheckCircle2 size={20} style={{ color: 'var(--tp-signal)' }} />}
            title={allIncidents.length ? 'No matching incidents' : 'No PostgreSQL incidents recorded.'}
            description={allIncidents.length ? 'Try changing your status tab or search term.' : 'Everything looks calm right now. Database incidents will appear here when detected.'}
          />
        )}

        <div className="space-y-2.5">
          {page.controls}
          {page.rows.map((incident) => (
            <article
              key={incident.id}
              className="tp-panel p-4 transition-colors hover:border-[var(--tp-accent-border)]"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-amber-300">
                    <AlertTriangle size={13} aria-hidden="true" />
                    {incident.ruleCode} · {clusterName(incident.clusterId)}
                  </p>
                  <button
                    type="button"
                    onClick={() => setSelected(incident)}
                    className="mt-1 text-left font-semibold text-white hover:underline focus-visible:outline-2"
                  >
                    {incident.summary}
                  </button>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Database: {incident.databaseTarget || 'default'} · {incident.occurrences} {incident.occurrences === 1 ? 'occurrence' : 'occurrences'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs tabular-nums text-slate-400" title={new Date(incident.lastSeenAt).toLocaleString()}>
                    {formatRelative(incident.lastSeenAt)}
                  </span>
                  <StatusBadge dot tone={incident.resolvedAt ? 'success' : incident.acknowledgedAt ? 'primary' : 'warning'}>
                    {incident.resolvedAt ? 'Resolved' : incident.acknowledgedAt ? 'Acknowledged' : 'Open'}
                  </StatusBadge>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                {incident.acknowledgedAt ? (
                  <p className="text-xs text-emerald-300">Acknowledged by {incident.acknowledgedBy}</p>
                ) : canAcknowledge ? (
                  <button type="button" onClick={() => confirm.mutate(incident.id)} disabled={confirm.isPending} className="tp-button min-h-8 px-3 text-xs">
                    Acknowledge
                  </button>
                ) : <span />}
                <button type="button" onClick={() => setSelected(incident)} className="text-xs font-medium hover:underline" style={{ color: 'var(--tp-accent-text)' }}>
                  Details
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Slide-Over Incident Inspector */}
      <SlideOverDrawer
        open={Boolean(selected)}
        title={selected?.summary ?? ''}
        subtitle={selected ? `${selected.ruleCode} · ${clusterName(selected.clusterId)}` : undefined}
        onClose={() => setSelected(null)}
        footer={
          canAcknowledge && selected && !selected.acknowledgedAt ? (
            <button
              type="button"
              disabled={confirm.isPending}
              onClick={() => { confirm.mutate(selected.id); setSelected(null); }}
              className="tp-button tp-button-primary w-full text-xs"
            >
              Acknowledge incident
            </button>
          ) : undefined
        }
      >
        {selected && (
          <div className="space-y-4 text-xs">
            <StatusBadge dot tone={selected.resolvedAt ? 'success' : selected.acknowledgedAt ? 'primary' : 'warning'}>
              {selected.resolvedAt ? 'Resolved' : selected.acknowledgedAt ? 'Acknowledged' : 'Open'} · {selected.occurrences} occurrence(s)
            </StatusBadge>
            <div className="rounded-lg border p-3" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}>
              <p className="font-semibold text-white">Recommendation</p>
              <p className="mt-1 leading-5 text-slate-300">{selected.recommendation}</p>
            </div>
            <dl className="space-y-2 rounded-lg border p-3" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-field)' }}>
              <div className="flex justify-between gap-2"><dt className="text-slate-400">Database target</dt><dd className="text-white">{selected.databaseTarget || 'default'}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-slate-400">Last seen</dt><dd className="tabular-nums text-white">{new Date(selected.lastSeenAt).toLocaleString()}</dd></div>
              {selected.acknowledgedAt && <div className="flex justify-between gap-2"><dt className="text-slate-400">Acknowledged by</dt><dd className="text-emerald-300">{selected.acknowledgedBy}</dd></div>}
            </dl>
          </div>
        )}
      </SlideOverDrawer>
    </section>
  );
}
