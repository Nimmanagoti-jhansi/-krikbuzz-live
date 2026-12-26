import type { BallDto, WsInningsEndMessage } from '@krikbuzz/shared';
import { Sparkles, Trophy } from 'lucide-react';
import { BallChip, describeBall } from './BallChip';
import { Empty } from './StateViews';

/** Ball-by-ball feed, newest first, with AI commentary as it arrives. */
export function BallFeed({
  balls,
  commentary,
  inningsEnd,
}: {
  balls: BallDto[];
  commentary: Record<number, { text: string; source: 'ai' | 'fallback' }>;
  inningsEnd: WsInningsEndMessage | null;
}) {
  if (balls.length === 0) return <Empty title="Waiting for the next delivery" hint="Balls appear here the moment they are bowled." />;

  const newestFirst = [...balls].reverse();
  return (
    <section aria-label="Ball by ball" className="card">
      {inningsEnd && (
        <div className="flex items-start gap-2 border-b border-line bg-live/10 px-4 py-3 text-sm text-emerald-100" role="status">
          <Trophy className="mt-0.5 h-4 w-4 shrink-0 text-live" aria-hidden="true" />
          <span>
            Innings over: {inningsEnd.battingTeam} {inningsEnd.runs}/{inningsEnd.wickets} ({inningsEnd.overs} ov)
            {inningsEnd.result && <strong className="block text-white">{inningsEnd.result}</strong>}
          </span>
        </div>
      )}
      <ol className="divide-y divide-line/60" aria-label="Deliveries, newest first">
        {newestFirst.map((b, i) => {
          const line = commentary[b.seq];
          const overEnded = b.isLegal && b.ballInOver === 6;
          return (
            <li key={b.seq} className={`flex gap-3 px-4 py-3 ${i === 0 ? 'animate-ball-in' : ''}`}>
              <div className="flex w-12 shrink-0 flex-col items-center gap-1">
                <BallChip ball={b} />
                <span className="text-[11px] tabular-nums text-slate-500">
                  {b.overNumber - 1}.{b.ballInOver}
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm text-slate-300">
                  <span className="font-medium text-white">{b.bowler}</span> to <span className="font-medium text-white">{b.batter}</span>
                  <span className="text-slate-500"> · {describeBall(b)}</span>
                </p>
                {line ? (
                  <p className="mt-1 text-sm leading-snug text-slate-200">
                    {line.source === 'ai' && (
                      <span className="mr-1.5 inline-flex items-center gap-0.5 rounded bg-six/15 px-1 py-px align-middle text-[10px] font-semibold text-violet-300">
                        <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                        AI
                      </span>
                    )}
                    {line.text}
                  </p>
                ) : i < 3 ? (
                  // Only the newest balls are still waiting for their line.
                  <p className="mt-1 h-4 w-2/3 animate-pulse rounded bg-navy-800" aria-label="Commentary loading" />
                ) : null}
                {overEnded && (
                  <p className="mt-2 text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    End of over {b.overNumber} · {b.battingTeam} {b.score.runs}/{b.score.wickets}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
