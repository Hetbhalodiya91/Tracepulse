import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowRight, Boxes, Database, Eye, EyeOff, LoaderCircle, Scale, ShieldCheck } from 'lucide-react';
import { api } from '../services/api';
import { useAuthStore } from '../stores/authStore';
import { ThemeToggle } from '../components/ui';

export function AuthPage() {
  const setAuth = useAuthStore((s) => s.setAuth);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [fullName, setFullName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [registrationCode, setRegistrationCode] = useState('');
  const [options, setOptions] = useState<Awaited<ReturnType<typeof api.options>>>();
  useEffect(() => { api.options().then(setOptions).catch(() => setOptions(undefined)); }, []);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidFields, setInvalidFields] = useState<Record<string, boolean>>({});

  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    document.title =
      mode === 'login'
        ? 'Sign In | TracePulse'
        : 'Create Account | TracePulse';
  }, [mode]);

  function changeMode(nextMode: typeof mode) {
    if (mode === nextMode) return;
    setMode(nextMode);
    setError(null);
    setInvalidFields({});
    setShowPassword(false);
  }

  function handleBlur(fieldName: string, input: HTMLInputElement) {
    setInvalidFields((prev) => ({ ...prev, [fieldName]: !input.validity.valid }));
  }

  function handleInput(fieldName: string, input: HTMLInputElement) {
    if (invalidFields[fieldName] && input.validity.valid) {
      setInvalidFields((prev) => ({ ...prev, [fieldName]: false }));
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const form = formRef.current;
    if (form && !form.checkValidity()) {
      const firstInvalid = form.querySelector(':invalid') as HTMLElement | null;
      firstInvalid?.focus();
      return;
    }
    if (mode === 'register' && new TextEncoder().encode(password).length > 72) {
      setError('Password must be at most 72 bytes in UTF-8.');
      return;
    }

    setSubmitting(true);
    try {
      const auth =
        mode === 'login'
          ? await api.login(email, password, code.trim())
          : await api.register({ fullName, email, password, organizationName, registrationCode });
      setAuth(auth);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="tp-auth">
      <div className="tp-auth-theme">
        <ThemeToggle compact />
      </div>

      <aside className="tp-auth-intro">
        <div className="tp-brand">
          <span className="tp-brand-mark"><Activity size={19} aria-hidden="true" /></span>
          <span>TracePulse</span>
        </div>
        <div className="tp-auth-intro-copy">
          <h2>Database-aware Kubernetes autoscaling</h2>
          <p>Monitor websites, workloads, and PostgreSQL capacity in one calm, reliable workspace.</p>
        </div>
        <ul className="tp-auth-highlights" aria-label="Platform highlights">
          <li className="tp-auth-highlight">
            <Boxes size={18} aria-hidden="true" />
            <span>Live Kubernetes workload &amp; replica discovery</span>
          </li>
          <li className="tp-auth-highlight">
            <Scale size={18} aria-hidden="true" />
            <span>Policy-driven scaling with database safety caps</span>
          </li>
          <li className="tp-auth-highlight">
            <Database size={18} aria-hidden="true" />
            <span>Proactive PostgreSQL health &amp; incident alerts</span>
          </li>
        </ul>
      </aside>

      <main id="main-content" className="tp-auth-main">
        <div className="tp-auth-card">
          <div className="tp-page-heading mb-5">
            <h1>{mode === 'login' ? 'Sign in' : 'Create your workspace'}</h1>
            {mode === 'login' && <p>Access your TracePulse workspace.</p>}
          </div>
          <div className="tp-auth-switch" data-mode={mode} role="group" aria-label="Authentication mode">
            <button
              type="button"
              aria-pressed={mode === 'login'}
              disabled={submitting}
              onClick={() => changeMode('login')}
            >
              Sign in
            </button>
            <button
              type="button"
              aria-pressed={mode === 'register'}
              disabled={submitting || !options?.registration}
              onClick={() => changeMode('register')}
            >
              Create account
            </button>
          </div>

          {error && (
            <div role="alert" className="mb-4 rounded-lg border border-red-500/40 bg-red-950/50 px-4 py-3 text-sm text-red-200">
              {error}
            </div>
          )}

          <form key={mode} ref={formRef} onSubmit={handleSubmit} className="tp-auth-form space-y-4">
            {mode === 'register' && (
              <>
                  {options?.codeRequired && (
                    <div>
                      <label htmlFor="registration-code" className="block text-sm font-medium text-slate-200 mb-1">Registration code</label>
                      <input id="registration-code" type="password" autoComplete="off" required maxLength={512}
                        value={registrationCode} onChange={e => setRegistrationCode(e.currentTarget.value)}
                        className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100" />
                    </div>
                  )}
                <div>
                  <label htmlFor="full-name" className="block text-sm font-medium text-slate-200 mb-1">
                    Full name
                  </label>
                  <input
                    id="full-name"
                    name="fullName"
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    autoComplete="name"
                    enterKeyHint="next"
                    value={fullName}
                    aria-describedby="full-name-error"
                    aria-invalid={invalidFields.fullName ? 'true' : 'false'}
                    onInvalid={(e) => handleBlur('fullName', e.currentTarget)}
                    onBlur={(e) => handleBlur('fullName', e.currentTarget)}
                    onChange={(e) => {
                      setFullName(e.currentTarget.value);
                      handleInput('fullName', e.currentTarget);
                    }}
                    className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
                  />
                  <div id="full-name-error" className="tp-error-msg">Enter at least 2 characters.</div>
                </div>

                <div>
                  <label htmlFor="org-name" className="block text-sm font-medium text-slate-200 mb-1">
                    Organization or team <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <span id="org-hint" className="block text-xs text-slate-400 mb-1">
                    Leave blank to create a personal workspace.
                  </span>
                  <input
                    id="org-name"
                    name="organizationName"
                    type="text"
                    autoComplete="organization"
                    maxLength={120}
                    aria-describedby="org-hint"
                    enterKeyHint="next"
                    value={organizationName}
                    onChange={(e) => setOrganizationName(e.currentTarget.value)}
                    className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
                  />
                </div>
              </>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-sm font-medium text-slate-200 mb-1">
                Email address
              </label>
              <input
                id="auth-email"
                name="email"
                type="email"
                inputMode="email"
                required
                maxLength={255}
                autoComplete="username"
                spellCheck={false}
                enterKeyHint="next"
                placeholder="you@example.com"
                aria-describedby="email-error"
                aria-invalid={invalidFields.email ? 'true' : 'false'}
                value={email}
                onInvalid={(e) => handleBlur('email', e.currentTarget)}
                onBlur={(e) => handleBlur('email', e.currentTarget)}
                onChange={(e) => {
                  setEmail(e.currentTarget.value);
                  handleInput('email', e.currentTarget);
                }}
                className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
              />
              <div id="email-error" className="tp-error-msg">Enter a valid email address.</div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="auth-password" className="block text-sm font-medium text-slate-200">
                  Password
                </label>
                <button
                  type="button"
                  aria-pressed={showPassword}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="inline-flex min-h-8 items-center gap-1.5 rounded px-2 text-xs text-violet-300 hover:text-violet-200"
                >
                  {showPassword ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              {mode === 'register' && (
                <span id="password-hint" className="block text-xs text-slate-400 mb-1">
                  At least 8 characters and up to 72 UTF-8 bytes.
                </span>
              )}
              <input
                id="auth-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={mode === 'register' ? 8 : 1}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                enterKeyHint="done"
                aria-describedby={mode === 'register' ? 'password-hint password-error' : 'password-error'}
                aria-invalid={invalidFields.password ? 'true' : 'false'}
                value={password}
                onInvalid={(e) => handleBlur('password', e.currentTarget)}
                onBlur={(e) => handleBlur('password', e.currentTarget)}
                onChange={(e) => {
                  setPassword(e.currentTarget.value);
                  handleInput('password', e.currentTarget);
                }}
                className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
              />
              <div id="password-error" className="tp-error-msg">
                {mode === 'register' ? 'Enter at least 8 characters.' : 'Enter your password.'}
              </div>
            </div>

            {mode === 'login' && (
              <div>
                <label htmlFor="auth-mfa-code" className="block text-sm font-medium text-slate-200 mb-1">
                  Authenticator or recovery code <span className="font-normal text-slate-400">(if enabled)</span>
                </label>
                <input
                  id="auth-mfa-code"
                  name="code"
                  autoComplete="one-time-code"
                  maxLength={32}
                  value={code}
                  onChange={e => setCode(e.target.value)}
                  className="tp-input w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-slate-100"
                />
              </div>
            )}
            <button type="submit"
              disabled={submitting}
              className="tp-button tp-button-primary min-h-11 w-full justify-center"
            >
              {submitting
                ? mode === 'login'
                  ? 'Signing in…'
                  : 'Creating workspace…'
                : mode === 'login'
                  ? 'Sign in'
                  : 'Create account'}
              {submitting ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
            </button>
          </form>
          <a className="mt-3 inline-flex min-h-8 items-center text-sm underline underline-offset-4" href="/status">Service status</a>

          {mode === 'register' && <div className="mt-5 flex items-center gap-2 border-t border-slate-800 pt-4 text-xs text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
            <span>Try scaling right away in the included simulated cluster.</span>
          </div>}
        </div>
      </main>
    </div>
  );
}
