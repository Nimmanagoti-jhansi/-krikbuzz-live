import { Link, useLocation } from 'react-router-dom';
import { LogIn } from 'lucide-react';

/** Shown in panels that need an account (predictions, chat). */
export function SignInPrompt({ action }: { action: string }) {
  const location = useLocation();
  return (
    <div className="card flex flex-col items-center gap-3 p-6 text-center">
      <LogIn className="h-6 w-6 text-slate-400" aria-hidden="true" />
      <p className="text-sm text-slate-300">Sign in to {action}.</p>
      <div className="flex gap-2">
        <Link to="/login" state={{ from: location.pathname }} className="rounded-lg bg-live px-4 py-2 text-sm font-semibold text-navy-950 hover:bg-emerald-400">
          Sign in
        </Link>
        <Link to="/signup" state={{ from: location.pathname }} className="rounded-lg border border-line px-4 py-2 text-sm text-slate-200 hover:bg-navy-800">
          Create account
        </Link>
      </div>
    </div>
  );
}
