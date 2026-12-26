import { useEffect, useState } from 'react';
import type { LeaderboardEntry } from '@krikbuzz/shared';
import { Medal, Trophy } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Empty, ErrorState, Loading } from './StateViews';

/** Initial load over REST; live updates arrive over the WebSocket (`live` prop). */
export function Leaderboard({ matchId, live }: { matchId: string; live: LeaderboardEntry[] | null }) {
  const { user } = useAuth();
  const [initial, setInitial] = useState<LeaderboardEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(null);
    api
      .leaderboard(matchId)
      .then((r) => setInitial(r.leaderboard))
      .catch(() => setError('Could not load the leaderboard.'));
  }, [matchId, attempt]);

  const rows = live ?? initial;
  if (error && !rows) return <ErrorState message={error} onRetry={() => setAttempt((a) => a + 1)} />;
  if (!rows) return <Loading label="Loading leaderboard…" />;
  if (rows.length === 0) return <Empty icon={<Trophy className="h-6 w-6" />} title="No scores yet" hint="Predict the next over to get on the board." />;

  return (
    <section className="card p-2" aria-label="Prediction leaderboard">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
            <th scope="col" className="px-2 py-2 font-medium">#</th>
            <th scope="col" className="px-2 py-2 font-medium">Fan</th>
            <th scope="col" className="px-2 py-2 text-right font-medium">Exact</th>
            <th scope="col" className="px-2 py-2 text-right font-medium">Pts</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((r) => (
            <tr key={r.userId} className={`border-t border-line/60 ${r.userId === user?.id ? 'bg-live/10' : ''}`}>
              <td className="px-2 py-2 text-slate-400">
                {r.rank <= 3 ? <Medal className={`h-4 w-4 ${['text-amber-300', 'text-slate-300', 'text-orange-400'][r.rank - 1]}`} aria-label={`Rank ${r.rank}`} /> : r.rank}
              </td>
              <td className="px-2 py-2 font-medium text-white">
                {r.name}
                {r.userId === user?.id && <span className="ml-1 text-xs text-emerald-300">(you)</span>}
              </td>
              <td className="px-2 py-2 text-right text-slate-300">{r.exact}</td>
              <td className="px-2 py-2 text-right font-bold text-white">{r.points}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
