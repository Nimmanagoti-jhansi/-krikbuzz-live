import { useCallback, useEffect, useState } from 'react';
import type { OpenOver, PredictionBucket, PredictionDto, WsOverScoredMessage } from '@krikbuzz/shared';
import { PREDICTION_BUCKETS } from '@krikbuzz/shared';
import { Lock, Send } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { FormMessage, Loading } from './StateViews';
import { SignInPrompt } from './SignInPrompt';

/**
 * Predict the runs bucket of the next over. The server decides which over is
 * open and locks it at its first delivery; the UI just reflects that.
 */
export function PredictionPanel({ matchId, openOver, overScored }: { matchId: string; openOver: OpenOver | null; overScored: WsOverScoredMessage | null }) {
  const { user } = useAuth();
  const [mine, setMine] = useState<PredictionDto[] | null>(null);
  const [bucket, setBucket] = useState<PredictionBucket | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const load = useCallback(() => {
    if (!user) return;
    api
      .myPredictions(matchId)
      .then((r) => setMine(r.predictions))
      .catch(() => setMine([]));
  }, [matchId, user]);

  // Reload when an over is scored (results arrive) or the user changes.
  useEffect(load, [load, overScored]);

  if (!user) return <SignInPrompt action="predict each over and climb the leaderboard" />;

  const alreadyPredicted = openOver && mine?.some((p) => p.innings === openOver.innings && p.over === openOver.over);

  async function submit() {
    if (!openOver || !bucket) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.predict(matchId, openOver.innings, openOver.over, bucket);
      setMessage({ kind: 'success', text: `Locked in ${bucket} for over ${openOver.over}. Good luck!` });
      setBucket(null);
      load();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not submit your prediction.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <section className="card p-4" aria-labelledby="predict-heading">
        <h3 id="predict-heading" className="text-sm font-semibold text-white">
          {openOver ? `How many runs in over ${openOver.over}?` : 'Predictions'}
        </h3>
        {openOver ? (
          <>
            <p className="mt-1 flex items-center gap-1 text-xs text-slate-400">
              <Lock className="h-3 w-3" aria-hidden="true" />
              Locks when over {openOver.over} starts. Exact bucket 10 pts, next bucket 3 pts.
            </p>
            {alreadyPredicted ? (
              <div className="mt-3">
                <FormMessage kind="info">You have predicted this over. The next over opens as soon as this one starts.</FormMessage>
              </div>
            ) : (
              <>
                <div role="radiogroup" aria-label="Runs bucket" className="mt-3 grid grid-cols-3 gap-2">
                  {PREDICTION_BUCKETS.map((b) => (
                    <button
                      key={b}
                      role="radio"
                      aria-checked={bucket === b}
                      onClick={() => setBucket(b)}
                      className={`rounded-xl border px-3 py-3 text-center text-lg font-bold tabular-nums transition-colors ${
                        bucket === b ? 'border-live bg-live/15 text-emerald-200' : 'border-line bg-navy-850 text-slate-200 hover:border-slate-500'
                      }`}
                    >
                      {b}
                      <span className="block text-[10px] font-medium uppercase tracking-wide text-slate-500">runs</span>
                    </button>
                  ))}
                </div>
                <button
                  onClick={submit}
                  disabled={!bucket || busy}
                  className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-live py-2.5 text-sm font-semibold text-navy-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                  {busy ? 'Submitting…' : 'Lock in prediction'}
                </button>
              </>
            )}
          </>
        ) : (
          <p className="mt-2 text-sm text-slate-400">No over is open right now. The next innings opens for predictions as soon as it starts.</p>
        )}
        {message && (
          <div className="mt-3">
            <FormMessage kind={message.kind}>{message.text}</FormMessage>
          </div>
        )}
      </section>

      {overScored && (
        <p className="rounded-lg border border-line bg-navy-850 px-3 py-2 text-sm text-slate-300" role="status">
          Over {overScored.overNumber} went for <strong className="text-white">{overScored.runs}</strong> runs ({overScored.bucket}).
        </p>
      )}

      <section className="card p-4" aria-labelledby="mine-heading">
        <h3 id="mine-heading" className="text-sm font-semibold text-white">
          Your predictions
        </h3>
        {mine === null ? (
          <Loading />
        ) : mine.length === 0 ? (
          <p className="mt-2 text-sm text-slate-400">None yet. Pick a bucket above.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line/60 text-sm">
            {mine.map((p) => (
              <li key={p.id} className="flex items-center justify-between py-2">
                <span className="text-slate-300">
                  Inn {p.innings % 2 === 1 ? 1 : 2}, over {p.over}: <strong className="text-white">{p.bucket}</strong>
                </span>
                {p.result ? (
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${p.result.points === 10 ? 'bg-live/20 text-emerald-300' : p.result.points === 3 ? 'bg-extra/20 text-amber-300' : 'bg-navy-700 text-slate-400'}`}>
                    +{p.result.points} · {p.result.actualRuns} runs
                  </span>
                ) : (
                  <span className="text-xs text-slate-500">pending</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
