import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { LogOut, Shield, UserRound } from 'lucide-react';
import { AuthProvider, useAuth } from './lib/auth';
import { MatchPage } from './pages/MatchPage';
import { AuthPage } from './pages/AuthPage';

function TopBar() {
  const { user, loading, logout } = useAuth();
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-navy-950/85 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
        <Link to="/" className="flex items-center gap-2 text-base font-extrabold tracking-tight text-white">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-live text-sm text-navy-950" aria-hidden="true">
            K
          </span>
          Krikbuzz <span className="text-live">Live</span>
        </Link>
        <nav aria-label="Account" className="flex items-center gap-2 text-sm">
          {loading ? null : user ? (
            <>
              <span className="hidden items-center gap-1 text-slate-300 sm:flex">
                {user.role === 'admin' ? <Shield className="h-4 w-4 text-amber-300" aria-hidden="true" /> : <UserRound className="h-4 w-4" aria-hidden="true" />}
                {user.name}
                {user.role === 'admin' && <span className="text-xs text-amber-300">(admin)</span>}
              </span>
              <button onClick={logout} className="flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-slate-300 hover:bg-navy-800" aria-label="Sign out">
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </>
          ) : (
            <>
              <Link to="/login" className="rounded-lg px-2.5 py-1.5 text-slate-300 hover:bg-navy-800">
                Sign in
              </Link>
              <Link to="/signup" className="rounded-lg bg-live px-3 py-1.5 font-semibold text-navy-950 hover:bg-emerald-400">
                Join
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-live focus:px-3 focus:py-1 focus:text-navy-950">
          Skip to content
        </a>
        <TopBar />
        <main id="main" className="mx-auto max-w-6xl px-4 py-5">
          <Routes>
            <Route path="/" element={<MatchPage />} />
            <Route path="/match/:id" element={<MatchPage />} />
            <Route path="/login" element={<AuthPage mode="login" />} />
            <Route path="/signup" element={<AuthPage mode="signup" />} />
            <Route
              path="*"
              element={
                <div className="py-16 text-center">
                  <p className="text-slate-300">Page not found.</p>
                  <Link to="/" className="mt-2 inline-block text-emerald-300 hover:underline">
                    Go to the live match
                  </Link>
                </div>
              }
            />
          </Routes>
        </main>
      </AuthProvider>
    </BrowserRouter>
  );
}
