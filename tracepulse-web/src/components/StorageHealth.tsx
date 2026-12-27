import { useQuery } from '@tanstack/react-query';
import { request } from '../services/api';

interface Health {
  engine: string; bytes?: number; connections?: number;
  backup: string | null; sample: string | null; host: string | null;
  stale: number; missing: number; failures: number; inconsistent: number; unreachable: number;
}
const date = (value: string | null) => value ? new Date(value).toLocaleString() : 'No record';

function useStorageHealth(overview = false) {
  return useQuery({
    queryKey: ['storage-health'],
    queryFn: () => request<Health>('/api/v1/storage/health'),
    staleTime: overview ? 120000 : 0,
    refetchInterval: overview ? 300000 : 30000,
  });
}

function backupOverdue(data?: Health) {
  return Boolean(data && (!data.backup || !(Date.parse(data.backup) >= Date.now() - 26 * 3600000)));
}

export function BackupNotice({ openStorage }: { openStorage: () => void }) {
  const query = useStorageHealth(true);
  if (!query.isError && (!query.data || !/postgres/i.test(query.data.engine) || !backupOverdue(query.data))) return null;
  return <div className="tp-notice mb-3 flex flex-wrap items-center gap-2" role="status"
    style={{ borderColor: 'var(--tp-warning-border)', background: 'var(--tp-warning-soft)', color: 'var(--tp-warning-text)' }}>
    <span>{query.isError ? 'Unable to verify backup status.' : 'No completed TracePulse backup recorded in the last 26 hours.'}</span>
    <button type="button" className="tp-button" onClick={openStorage}>Check storage health</button>
  </div>;
}

export function StorageHealth() {
  const query = useStorageHealth();
  const data = query.data;
  const isPostgres = Boolean(data && /postgres/i.test(data.engine));
  const overdue = isPostgres && backupOverdue(data);
  const sampleEpoch = data?.sample ? Date.parse(data.sample) : NaN;
  const sampleStale = !Number.isFinite(sampleEpoch) || Date.now() - sampleEpoch > 300000;
  return <section className="space-y-5">
    <div className="tp-page-heading"><h1>Storage health</h1>
      <p>Database and backup information covers the server. Collection and integrity checks cover your workspace.</p>
    </div>
    <button type="button" className="tp-button" onClick={() => query.refetch()} disabled={query.isFetching}>
      {query.isFetching ? 'Checking…' : 'Refresh'}
    </button>
    {query.isPending && <p role="status" className="text-sm" style={{ color: 'var(--tp-muted)' }}>Checking storage health…</p>}
    {query.isError && <p role="alert" className="text-sm" style={{ color: 'var(--tp-danger-text)' }}>Storage check failed. Previous readings may be stale.</p>}
    {data && <>
      {overdue && (
        <p className="tp-notice" role="status"
          style={{ borderColor: 'var(--tp-warning-border)', background: 'var(--tp-warning-soft)', color: 'var(--tp-warning-text)' }}>
          No completed TracePulse backup recorded in the last 26 hours.
        </p>
      )}
      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {([
          ['Database', data.engine + (query.isError ? ' · unknown' : ' · connected')],
          ['Database size', data.bytes == null ? 'Unavailable' : (data.bytes / 1048576).toFixed(1) + ' MiB'],
          ['Database connections', data.connections ?? 'Unavailable'],
          ['Last completed backup', isPostgres ? date(data.backup) : 'Not applicable (' + data.engine + ')', overdue],
          ['Last archived sample', date(data.sample), sampleStale],
          ['Last host report', date(data.host)],
          ['Hosts without reports', data.missing, data.missing > 0],
          ['Host reports over 5 minutes old', data.stale, data.stale > 0],
          ['Unresolved monitoring connections', data.unreachable, data.unreachable > 0],
          ['Archive write failures since startup', data.failures, data.failures > 0],
          ['Mismatched scaling events', data.inconsistent, data.inconsistent > 0],
        ] as [string, string | number, boolean?][]).map(([label, value, warn]) =>
          <div key={label} className="tp-panel min-w-0 p-4"><dt className="text-sm">{label}</dt>
            <dd className="mt-2 break-words text-lg font-semibold" style={warn ? { color: 'var(--tp-warning-text)' } : undefined}>
              {value}{warn && <span className="block text-xs">Needs attention</span>}
            </dd></div>)}
      </dl>
    </>}
  </section>;
}
