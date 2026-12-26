import type { MatchDetail } from '@krikbuzz/shared';

/** Current batters and bowler with their figures for this innings. */
export function Crease({ match }: { match: MatchDetail }) {
  if (!match.striker) return null;
  const batter = (name: string | null) => match.batters.find((b) => b.name === name) ?? { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0 };
  const rows = [
    { ...batter(match.striker), onStrike: true },
    { ...batter(match.nonStriker), onStrike: false },
  ];
  const bowler = match.bowlers.find((b) => b.name === match.currentBowler) ?? { name: match.currentBowler, overs: '0.0', runs: 0, wickets: 0, economy: 0 };

  return (
    <section className="card p-4" aria-label="Current batters and bowler">
      <table className="w-full text-sm">
        <caption className="sr-only">Batters at the crease</caption>
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
            <th scope="col" className="pb-2 font-medium">Batter</th>
            <th scope="col" className="pb-2 text-right font-medium">R</th>
            <th scope="col" className="pb-2 text-right font-medium">B</th>
            <th scope="col" className="pb-2 text-right font-medium">4s</th>
            <th scope="col" className="pb-2 text-right font-medium">6s</th>
            <th scope="col" className="pb-2 text-right font-medium">SR</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((r) => (
            <tr key={r.name ?? 'unknown'} className="border-t border-line/60">
              <th scope="row" className="py-2 text-left font-medium text-white">
                {r.name}
                {r.onStrike && (
                  <span className="ml-1 text-live" aria-label="on strike">
                    *
                  </span>
                )}
              </th>
              <td className="py-2 text-right font-semibold text-white">{r.runs}</td>
              <td className="py-2 text-right text-slate-300">{r.balls}</td>
              <td className="py-2 text-right text-slate-300">{r.fours}</td>
              <td className="py-2 text-right text-slate-300">{r.sixes}</td>
              <td className="py-2 text-right text-slate-400">{r.strikeRate.toFixed(1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex items-center justify-between rounded-lg bg-navy-950/60 px-3 py-2 text-sm">
        <span className="text-slate-400">
          Bowling: <span className="font-medium text-white">{bowler.name}</span>
        </span>
        <span className="tabular-nums text-slate-300">
          {bowler.overs}-{bowler.runs}-{bowler.wickets} · Econ {bowler.economy.toFixed(1)}
        </span>
      </div>
    </section>
  );
}
