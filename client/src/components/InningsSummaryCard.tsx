import type { InningsReportDto } from '@krikbuzz/shared';
import { Award, Flame, Sparkles, Target } from 'lucide-react';

const ICONS = [Award, Target, Flame];

/**
 * G2: summary of the last finished innings with 3 highlights.
 * Highlights are computed on the server; the text is AI-worded only when its
 * numbers matched the facts (badge "AI"), otherwise it is the template.
 */
export function InningsSummaryCard({ report }: { report: InningsReportDto }) {
  const inningsInGame = report.inningsNumber % 2 === 1 ? '1st' : '2nd';
  return (
    <section className="card overflow-hidden" aria-labelledby="summary-heading">
      <div className="border-b border-line bg-gradient-to-r from-live/10 to-transparent px-4 py-3">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
          Innings summary · Game {report.gameNumber}, {inningsInGame} innings
        </p>
        <h2 id="summary-heading" className="mt-0.5 text-base font-bold text-white">
          {report.battingTeam} {report.runs}/{report.wickets} <span className="font-normal text-slate-400">({report.overs} ov)</span>
        </h2>
        {report.result && <p className="mt-0.5 text-sm font-semibold text-emerald-200">{report.result}</p>}
      </div>
      <div className="space-y-3 px-4 py-3">
        <p className="text-sm leading-relaxed text-slate-200">
          {report.source === 'ai' && (
            <span className="mr-1.5 inline-flex items-center gap-0.5 rounded bg-six/15 px-1 py-px align-middle text-[10px] font-semibold text-violet-300">
              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
              AI
            </span>
          )}
          {report.text}
        </p>
        <ol className="space-y-1.5" aria-label="Highlights">
          {report.highlights.map((h, i) => {
            const Icon = ICONS[i] ?? Award;
            return (
              <li key={h} className="flex items-start gap-2 text-sm text-slate-300">
                <Icon className="mt-0.5 h-4 w-4 shrink-0 text-live" aria-hidden="true" />
                <span>{h}</span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
