import type { InningsReportDto } from '@krikbuzz/shared';
import { prisma, type Innings, type InningsReport } from '../db/prisma';
import { formatOvers, isBallFaced, isBowlerWicket, runsConcededByBowler } from '../cricket/scoring';
import { gameResult } from '../services/ball.service';
import { AiUnavailableError, getLlm, numbersAreGrounded } from './llm';

/**
 * G2: a summary with 3 highlights when an innings ends.
 *
 * Same rule as Ask the match: NUMBERS COME FROM CODE, WORDS MAY COME FROM THE MODEL.
 *   1. computeInningsFacts() reads the innings' stored balls and works out the
 *      top scorer, the best bowler and the biggest over (pure arithmetic).
 *   2. Those become three highlight lines and a factual draft sentence.
 *   3. Optionally the LLM rewords the draft into two sentences; the result is
 *      kept only if every number in it appears in the facts. Otherwise, or if
 *      the AI is unavailable, the draft is used. Highlights are never AI text.
 */

export interface InningsFacts {
  innings: Innings;
  result: string | null;
  fours: number;
  sixes: number;
  topScorer: { name: string; runs: number; balls: number; fours: number; sixes: number };
  bestBowler: { name: string; wickets: number; runs: number; legalBalls: number };
  biggestOver: { over: number; runs: number; bowler: string };
}

/** Pure computation over the innings' balls. Throws if the innings has no balls. */
export async function computeInningsFacts(inningsId: number): Promise<InningsFacts> {
  const innings = await prisma.innings.findUniqueOrThrow({ where: { id: inningsId } });
  const balls = await prisma.ball.findMany({
    where: { inningsId },
    orderBy: { seq: 'asc' },
    select: { batter: true, bowler: true, runsBat: true, extraType: true, extraRuns: true, isLegal: true, isWicket: true, wicketKind: true, overNumber: true },
  });
  if (balls.length === 0) throw new Error(`Innings ${inningsId} has no balls to summarise`);

  const bat = new Map<string, InningsFacts['topScorer']>();
  const bowl = new Map<string, InningsFacts['bestBowler']>();
  const overs = new Map<number, { runs: number; bowler: string }>();
  let fours = 0;
  let sixes = 0;

  for (const b of balls) {
    const x = bat.get(b.batter) ?? { name: b.batter, runs: 0, balls: 0, fours: 0, sixes: 0 };
    x.runs += b.runsBat;
    if (isBallFaced(b.extraType)) x.balls += 1;
    if (b.runsBat === 4) (x.fours += 1), (fours += 1);
    if (b.runsBat === 6) (x.sixes += 1), (sixes += 1);
    bat.set(b.batter, x);

    const y = bowl.get(b.bowler) ?? { name: b.bowler, wickets: 0, runs: 0, legalBalls: 0 };
    y.runs += runsConcededByBowler(b);
    if (b.isLegal) y.legalBalls += 1;
    if (b.isWicket && isBowlerWicket(b.wicketKind)) y.wickets += 1;
    bowl.set(b.bowler, y);

    const o = overs.get(b.overNumber) ?? { runs: 0, bowler: b.bowler };
    o.runs += b.runsBat + b.extraRuns;
    overs.set(b.overNumber, o);
  }

  // Ties: more runs, then fewer balls. More wickets, then fewer runs. Earlier over wins.
  const topScorer = [...bat.values()].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0]!;
  const bestBowler = [...bowl.values()].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0]!;
  const [overNo, over] = [...overs.entries()].sort((a, b) => b[1].runs - a[1].runs || a[0] - b[0])[0]!;

  const finished = innings.status === 'completed';
  return {
    innings,
    result: finished && innings.target !== null ? gameResult(innings) : null,
    fours,
    sixes,
    topScorer,
    bestBowler,
    biggestOver: { over: overNo, runs: over.runs, bowler: over.bowler },
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The three highlight lines: always computed, never AI-written. */
export function highlightsFor(f: InningsFacts): string[] {
  const t = f.topScorer;
  const w = f.bestBowler;
  return [
    `Top scorer: ${t.name} ${t.runs} off ${plural(t.balls, 'ball')} (${plural(t.fours, 'four')}, ${plural(t.sixes, 'six', 'sixes')})`,
    `${w.wickets > 0 ? 'Best bowling' : 'Most economical'}: ${w.name} ${w.wickets}/${w.runs} in ${formatOvers(w.legalBalls)} overs`,
    `Biggest over: over ${f.biggestOver.over} went for ${plural(f.biggestOver.runs, 'run')}, bowled by ${f.biggestOver.bowler}`,
  ];
}

/** Deterministic summary sentence(s), used as the AI's input and as the fallback. */
export function draftSummary(f: InningsFacts): string {
  const i = f.innings;
  const score = `${i.battingTeam} finished on ${i.runs}/${i.wickets} in ${formatOvers(i.legalBalls)} overs, with ${plural(f.fours, 'four')} and ${plural(f.sixes, 'six', 'sixes')}.`;
  if (f.result) return `${score} ${f.result}.`;
  if (i.target === null) return `${score} ${i.bowlingTeam} need ${i.runs + 1} to win.`;
  return score;
}

const SYSTEM = [
  'You write a two-sentence summary of a finished cricket innings for fans.',
  'Use ONLY the facts provided. Do not add any number, player, event or opinion that is not in the facts.',
  'Write every number as digits (9, not nine) and copy numbers exactly as given.',
  'A first innings is not a chase; only a second innings is. Say \"all out\" or \"bowled out\" only if 10 wickets fell.',
  'Mention the final score and at least one of the highlights. Plain text, at most 60 words, no lists.',
].join(' ');

/** Ask the model to word the summary; null if it is unavailable or invents a number. */
async function aiWording(draft: string, highlights: string[], kind: string, wickets: number): Promise<string | null> {
  const facts = [kind, draft, ...highlights].join('\n');
  try {
    const text = await getLlm().complete('ask', { system: SYSTEM, user: `Facts:\n${facts}`, maxTokens: 300, temperature: 0.4 });
    const oneLine = text.replace(/\s+/g, ' ').trim();
    // 'bowled out for 15/1' is a claim the facts do not support: reject it like an invented number.
    const falseAllOut = wickets < 10 && /\b(all|bowled) out\b/i.test(oneLine);
    if (oneLine.length > 0 && oneLine.length <= 450 && !falseAllOut && numbersAreGrounded(oneLine, facts)) return oneLine;
    console.warn('[summary] AI text rejected by the grounding check; using the template');
    return null;
  } catch (err) {
    if (!(err instanceof AiUnavailableError)) console.error('[summary] AI call failed:', err);
    return null;
  }
}

export function toReportDto(r: InningsReport, i: Innings): InningsReportDto {
  return {
    inningsNumber: i.number,
    gameNumber: i.gameNumber,
    battingTeam: i.battingTeam,
    bowlingTeam: i.bowlingTeam,
    runs: i.runs,
    wickets: i.wickets,
    overs: formatOvers(i.legalBalls),
    result: i.status === 'completed' && i.target !== null ? gameResult(i) : null,
    text: r.text,
    highlights: r.highlights,
    source: r.source,
    createdAt: r.createdAt.toISOString(),
  };
}

/**
 * Builds and stores the summary for a finished innings, at most once
 * (inningsId is unique; a second call returns the stored one, so two racing
 * events cannot produce two different summaries).
 */
export async function generateInningsReport(inningsId: number, opts: { useAi: boolean }): Promise<InningsReportDto> {
  const existing = await prisma.inningsReport.findUnique({ where: { inningsId }, include: { innings: true } });
  if (existing) return toReportDto(existing, existing.innings);

  const facts = await computeInningsFacts(inningsId);
  const highlights = highlightsFor(facts);
  const draft = draftSummary(facts);
  const kind = facts.innings.target === null ? 'This was the first innings; the other team bats next.' : 'This was the second innings, the chase.';
  const worded = opts.useAi ? await aiWording(draft, highlights, kind, facts.innings.wickets) : null;

  await prisma.inningsReport.createMany({
    data: [{ inningsId, matchId: facts.innings.matchId, text: worded ?? draft, highlights, source: worded ? 'ai' : 'fallback' }],
    skipDuplicates: true,
  });
  const stored = await prisma.inningsReport.findUniqueOrThrow({ where: { inningsId }, include: { innings: true } });
  return toReportDto(stored, stored.innings);
}

/** The most recent summary for a match (shown on page load), or null. */
export async function latestReport(matchId: string): Promise<InningsReportDto | null> {
  const r = await prisma.inningsReport.findFirst({ where: { matchId }, orderBy: { createdAt: 'desc' }, include: { innings: true } });
  return r ? toReportDto(r, r.innings) : null;
}
