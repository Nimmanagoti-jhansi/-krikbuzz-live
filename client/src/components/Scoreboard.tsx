import type { BallDto, MatchDetail } from '@krikbuzz/shared';
import { MapPin, Target } from 'lucide-react';
import { BallChip } from './BallChip';

/**
 * Live scoreboard. The score comes from the latest ball message (instant,
 * every ball carries the post-ball scoreboard); team names and the previous
 * innings come from the match detail.
 */
export function Scoreboard({ match, latest, thisOver }: { match: MatchDetail; latest: BallDto | null; thisOver: BallDto[] }) {
  const inn = match.currentInnings;
  // Use the ball if it is at least as new as the detail snapshot.
  const fromBall = latest && (!inn || latest.inningsNumber >= inn.number);
  const batting = fromBall ? latest.battingTeam : inn?.battingTeam;
  const bowling = fromBall ? latest.bowlingTeam : inn?.bowlingTeam;
  const runs = fromBall ? latest.score.runs : (inn?.runs ?? 0);
  const wickets = fromBall ? latest.score.wickets : (inn?.wickets ?? 0);
  const overs = fromBall ? latest.score.overs : (inn?.overs ?? '0.0');
  const runRate = fromBall ? latest.score.runRate : (inn?.runRate ?? 0);
  const target = fromBall ? latest.score.target : (inn?.target ?? null);
  const gameNumber = fromBall ? latest.gameNumber : inn?.gameNumber;
  const inningsInGame = (fromBall ? latest.inningsNumber : (inn?.number ?? 1)) % 2 === 1 ? '1st' : '2nd';

  const legalBalls = fromBall ? latest.score.legalBalls : (inn?.legalBalls ?? 0);
  const ballsLeft = match.oversPerInnings * 6 - legalBalls;
  const need = target !== null ? Math.max(0, target - runs) : null;
  const rrr = need !== null && ballsLeft > 0 ? ((need * 6) / ballsLeft).toFixed(2) : null;

  if (!batting) {
    return (
      <section className="card p-5" aria-label="Scoreboard">
        <p className="text-sm text-slate-400">The first ball is about to be bowled…</p>
      </section>
    );
  }

  return (
    <section className="card overflow-hidden" aria-label="Scoreboard">
      <div className="bg-gradient-to-br from-navy-800 via-navy-900 to-navy-900 p-5">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>
            Game {gameNumber} · {inningsInGame} innings · {match.oversPerInnings} overs
          </span>
          <span className="flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            {match.venue}
          </span>
        </div>

        <div className="mt-3 flex items-end justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-white">{batting}</h2>
            {/* The score region is announced politely by screen readers. */}
            <p className="mt-1 flex items-baseline gap-2" aria-live="polite" aria-atomic="true">
              <span className="text-5xl font-extrabold tabular-nums tracking-tight text-white">
                {runs}/{wickets}
              </span>
              <span className="text-lg tabular-nums text-slate-300">({overs} ov)</span>
            </p>
          </div>
          <dl className="text-right text-sm">
            <dt className="text-xs uppercase tracking-wide text-slate-500">Run rate</dt>
            <dd className="text-xl font-bold tabular-nums text-emerald-300">{runRate.toFixed(2)}</dd>
          </dl>
        </div>

        {target !== null ? (
          <p className="mt-3 flex items-center gap-2 rounded-lg bg-navy-950/60 px-3 py-2 text-sm text-slate-200">
            <Target className="h-4 w-4 text-extra" aria-hidden="true" />
            {need === 0 ? (
              <span>Target reached</span>
            ) : (
              <span>
                Need <strong className="tabular-nums">{need}</strong> from <strong className="tabular-nums">{ballsLeft}</strong> balls
                {rrr && <span className="text-slate-400"> · RRR {rrr}</span>}
                <span className="text-slate-400"> · Target {target}</span>
              </span>
            )}
          </p>
        ) : (
          <p className="mt-3 text-sm text-slate-400">vs {bowling}</p>
        )}

        {match.previousInnings && fromBall && latest.inningsNumber === match.previousInnings.number + 1 && (
          <p className="mt-2 text-xs text-slate-400">
            {match.previousInnings.battingTeam}: {match.previousInnings.runs}/{match.previousInnings.wickets} ({match.previousInnings.overs} ov)
          </p>
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-line px-5 py-3">
        <span className="text-xs font-medium uppercase tracking-wide text-slate-500">This over</span>
        <ol className="flex flex-wrap gap-1.5" aria-label="Deliveries this over">
          {/* If the detail is newer than our last ball (innings just changed), the strip would show the old innings. */}
          {thisOver.length === 0 || !fromBall ? (
            <li className="text-xs text-slate-500">New over</li>
          ) : (
            thisOver.map((b) => (
              <li key={b.seq}>
                <BallChip ball={b} size="sm" />
              </li>
            ))
          )}
        </ol>
      </div>
    </section>
  );
}
