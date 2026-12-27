import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { request } from '../services/api';
import { useAuthStore } from '../stores/authStore';

type Member = { id: string; email: string; role: string };
type Setup = { secret: string; recovery: string };
const field = 'tp-input block w-full min-w-0 rounded-lg border px-3 py-2';
const panel = 'tp-panel min-w-0 space-y-4 p-5';
const base = '/api/v1/auth/';
const post = <T,>(path: string, data?: object) =>
  request<T>(base + path, { method: 'POST', body: JSON.stringify(data) });

export function AccountSecurity() {
  const user = useAuthStore(s => s.user);
  const admin = user?.role === 'ADMIN';
  const status = useQuery({
    queryKey: ['security'], queryFn: () => request<{ enabled: boolean; available: boolean; sessions: number }>(base + 'security'),
    staleTime: 0,
  });
  const team = useQuery({ queryKey: ['team'], enabled: admin, queryFn: () => request<Member[]>(base + 'team') });
  const [setup, setSetup] = useState<Setup>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage('');
    try {
      await action();
      setMessage(success);
      void status.refetch();
      if (admin) void team.refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Change failed. Please retry.');
    } finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>, path: string, success: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    void run(async () => {
      const result = await post<Setup>(path, values);
      if (path === 'mfa/start') setSetup(result);
      if (path === 'mfa/confirm') setSetup(undefined);
      form.reset();
    }, success);
  }

  return <section className="space-y-5 text-sm">
    <h1 className="text-2xl font-semibold">Account security</h1>
    <p className="break-words">{user?.email} · {user?.role}</p>
    {(message || status.error || team.error) && <p className="tp-notice" role="status">{message || status.error?.message || team.error?.message}</p>}
    <div className="grid gap-4 lg:grid-cols-2">
      <div className={panel}>
        <h2 className="text-lg font-semibold">Active sessions ({status.data?.sessions ?? '…'})</h2>
        <button className="tp-button" disabled={busy || !status.data || status.data.sessions < 2}
          onClick={() => run(() => post('revoke-others'), 'Other sessions signed out.')}>Sign out other sessions</button>
        <form className="space-y-3" onSubmit={e => submit(e, 'password', 'Password updated. Other sessions signed out.')}>
          <label className="block">Current password<input className={field} name="password" type="password" autoComplete="current-password" required /></label>
          <label className="block">New password (15 characters minimum, 72 bytes maximum)<input className={field} name="replacement" type="password" autoComplete="new-password" required minLength={15} maxLength={72} /></label>
          <button className="tp-button" disabled={busy}>Change password</button>
        </form>
      </div>
      <div className={panel}>
        <h2 className="text-lg font-semibold">Two-factor authentication</h2>
        {status.data && (status.data.enabled ? <p>Enabled. Use your authenticator when signing in. Using your recovery code resets two-factor authentication and ends other sessions.</p>
          : !status.data.available ? <p>Authenticator enrollment is unavailable. Contact your server administrator.</p>
          : <form className="space-y-3" onSubmit={e => submit(e, setup ? 'mfa/confirm' : 'mfa/start', setup ? 'Two-factor authentication enabled.' : 'Save your recovery code before continuing.')}>
            {setup && <>
              <p>Enter this setup key in your authenticator app as a time-based account.</p>
              <code className="block break-all">{setup.secret}</code>
              <p>Store this single-use recovery code privately. It will only appear here.</p>
              <code className="block break-all">{setup.recovery}</code>
              <label className="block">Six-digit code<input name="code" className={field} autoComplete="one-time-code" inputMode="numeric" required pattern="[0-9]{6}" /></label>
            </>}
            <label className="block">Confirm password<input name="password" className={field} autoComplete="current-password" type="password" required /></label>
            <button disabled={busy} className="tp-button tp-button-primary">{setup ? 'Confirm authenticator' : 'Set up authenticator'}</button>
          </form>)}
      </div>
    </div>
    {admin && <div className={panel}>
      <h2 className="text-lg font-semibold">Workspace access</h2>
      <p>Viewers can monitor the workspace. Operators can also scale workloads and acknowledge incidents. Changing a role signs the member out.</p>
      {team.data?.map(member => <div key={member.id} className="flex flex-wrap items-center justify-between gap-2">
        <span className="break-all">{member.email}</span>
        {member.role === 'ADMIN' ? 'Administrator' :
          <select className="tp-input rounded-lg border p-2" aria-label={'Access for ' + member.email} value={member.role} disabled={busy}
            onChange={e => {
              const role = e.target.value;
              if (window.confirm('Change access for ' + member.email + ' to ' + role + '?'))
                void run(() => request(base + 'team/' + member.id + '/' + role, { method: 'PUT' }), 'Access updated.');
            }}>
            <option value="VIEWER">Viewer</option><option value="OPERATOR">Operator</option><option value="DISABLED">Disabled</option>
          </select>}
      </div>)}
      <form className="grid items-end gap-3 sm:grid-cols-2" onSubmit={e => submit(e, 'team', 'Member added. Ask them to change their initial password.')}>
        <label>Name<input className={field} name="name" required maxLength={120} /></label>
        <label>Email<input name="email" className={field} type="email" required /></label>
        <label>Initial password (15 characters minimum)<input className={field} name="password" type="password" autoComplete="new-password" minLength={15} maxLength={72} required /></label>
        <label>Access<select className={field} name="role"><option value="VIEWER">Viewer</option><option value="OPERATOR">Operator</option></select></label>
        <button className="tp-button tp-button-primary" disabled={busy}>Add member</button>
      </form>
    </div>}
  </section>;
}
