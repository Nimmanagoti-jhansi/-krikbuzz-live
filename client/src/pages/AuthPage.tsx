import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { FormMessage } from '../components/StateViews';

/** Login and signup share one form; `mode` decides the fields and the call. */
export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const { user, login, signup } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[] | undefined>>({});

  if (user) return <Navigate to={from} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      if (mode === 'login') await login(email, password);
      else await signup(email, password, name);
      navigate(from, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        const details = err.details as { fieldErrors?: Record<string, string[]> } | undefined;
        if (details?.fieldErrors) setFieldErrors(details.fieldErrors);
      } else setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const isLogin = mode === 'login';
  const input = 'mt-1 w-full rounded-xl border border-line bg-navy-850 px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-live';

  return (
    <div className="mx-auto max-w-sm py-6">
      <div className="card p-6">
        <h1 className="text-xl font-bold text-white">{isLogin ? 'Welcome back' : 'Join the match'}</h1>
        <p className="mt-1 text-sm text-slate-400">{isLogin ? 'Sign in to predict and chat.' : 'Create a free fan account.'}</p>

        <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
          {!isLogin && (
            <div>
              <label htmlFor="name" className="text-sm font-medium text-slate-300">
                Display name
              </label>
              <input id="name" required maxLength={50} autoComplete="nickname" value={name} onChange={(e) => setName(e.target.value)} className={input} aria-invalid={!!fieldErrors.name} aria-describedby={fieldErrors.name ? 'name-err' : undefined} />
              {fieldErrors.name && <p id="name-err" className="mt-1 text-xs text-rose-300">{fieldErrors.name[0]}</p>}
            </div>
          )}
          <div>
            <label htmlFor="email" className="text-sm font-medium text-slate-300">
              Email
            </label>
            <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={input} aria-invalid={!!fieldErrors.email} aria-describedby={fieldErrors.email ? 'email-err' : undefined} />
            {fieldErrors.email && <p id="email-err" className="mt-1 text-xs text-rose-300">{fieldErrors.email[0]}</p>}
          </div>
          <div>
            <label htmlFor="password" className="text-sm font-medium text-slate-300">
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              minLength={isLogin ? undefined : 8}
              autoComplete={isLogin ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={input}
              aria-invalid={!!fieldErrors.password}
              aria-describedby={fieldErrors.password ? 'password-err' : !isLogin ? 'password-hint' : undefined}
            />
            {fieldErrors.password ? (
              <p id="password-err" className="mt-1 text-xs text-rose-300">{fieldErrors.password[0]}</p>
            ) : (
              !isLogin && <p id="password-hint" className="mt-1 text-xs text-slate-500">At least 8 characters.</p>
            )}
          </div>

          {error && <FormMessage kind="error">{error}</FormMessage>}

          <button type="submit" disabled={busy} className="w-full rounded-xl bg-live py-2.5 text-sm font-semibold text-navy-950 hover:bg-emerald-400 disabled:opacity-50">
            {busy ? 'Please wait…' : isLogin ? 'Sign in' : 'Create account'}
          </button>
        </form>

        <p className="mt-4 text-center text-sm text-slate-400">
          {isLogin ? 'New here? ' : 'Already have an account? '}
          <Link to={isLogin ? '/signup' : '/login'} state={{ from }} className="font-medium text-emerald-300 hover:underline">
            {isLogin ? 'Create an account' : 'Sign in'}
          </Link>
        </p>
      </div>
      {isLogin && (
        <p className="mt-4 text-center text-xs text-slate-500">
          Demo logins: fan@krikbuzz.live / Fan@12345 · admin@krikbuzz.live / Admin@12345
        </p>
      )}
    </div>
  );
}
