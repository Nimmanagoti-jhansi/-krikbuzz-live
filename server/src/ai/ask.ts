import type { AskResponse } from '@krikbuzz/shared';
import { prisma, type Innings } from '../db/prisma';
import { getMatchOrThrow } from '../services/match.service';
import { currentBatters, gameResult } from '../services/ball.service';
import {
  BALLS_PER_OVER,
  formatOvers,
  isBallFaced,
  isBowlerWicket,
  requiredRunRate,
  runRate,
  runsConcededByBowler,
} from '../cricket/scoring';
import { bowlerForOver, squadFor } from '../simulator/squads';
import { getLlm, numbersAreGrounded } from './llm';

/**
 * "Ask the match": answers ONLY from stored data, in four steps.
 *
 *   1. CLASSIFY the question into a fixed set of intents (rules, deterministic).
 *   2. QUERY the database for exactly the data that intent needs.
 *   3. COMPUTE the answer in code, producing a factual draft sentence + facts.
 *   4. PHRASE: the LLM may only reword the draft. Its reply is rejected if it
 *      contains any number not in the facts; then the draft is used as-is.
 *
 * The LLM never sees the question alone and never computes a statistic, so it
 * has nothing to invent from. Unknown questions or missing data → explicit refusal.
 */

export type Intent =
  | 'current_score'
  | 'wickets'
  | 'run_rate'
  | 'target'
  | 'last_over'
  | 'top_scorer'
  | 'top_wicket_taker'
  | 'boundaries'
  | 'extras'
  | 'at_crease'
  | 'player'
  | 'last_result'
  | 'speculative'
  | 'unknown';

interface Classified {
  intent: Intent;
  player?: string;
}

/** Finds a player mentioned by full, first or last name. */
export function findPlayer(question: string, players: string[]): string | undefined {
  const q = question.toLowerCase();
  return (
    players.find((p) => q.includes(p.toLowerCase())) ??
    players.find((p) => p.split(' ').some((part) => part.length > 2 && new RegExp(`\\b${part.toLowerCase()}\\b`).test(q)))
  );
}

/** Step 1: rules, in priority order. */
export function classify(question: string, players: string[]): Classified {
  const q = question.toLowerCase();
  const has = (re: RegExp) => re.test(q);

  // Things the data cannot answer: predictions about the future, opinions, the outside world.
  if (has(/\b(will|going to|predict|chance|odds|likely|should|weather|pitch report|toss|crowd|stadium capacity|real life|ipl|world cup)\b/)) {
    return { intent: 'speculative' };
  }
  if (has(/\b(top|highest|leading|most)\b.*\b(scorer|runs|run.?getter|batter|batsman)\b|\bwho.*(scored|scoring) (the )?most\b/)) return { intent: 'top_scorer' };
  if (has(/\b(most|top|leading|best)\b.*\b(wickets?|bowler|wicket.?taker)\b|\bwho.*taken.*most\b/)) return { intent: 'top_wicket_taker' };

  const player = findPlayer(question, players);
  if (player) return { intent: 'player', player };

  if (has(/\blast over\b|\bprevious over\b|\bthat over\b/)) return { intent: 'last_over' };
  if (has(/\b(required|asking)\b.*\brate\b|\btarget\b|\bneed(s|ed)?\b|\bto win\b|\bchase\b/)) return { intent: 'target' };
  if (has(/\brun ?rate\b|\brr\b|\bcrr\b|\bper over\b/)) return { intent: 'run_rate' };
  if (has(/\bwho won\b|\bresult\b|\bwinner\b|\blast (game|match)\b/)) return { intent: 'last_result' };
  if (has(/\bfours?\b|\bsix(es)?\b|\bboundar(y|ies)\b/)) return { intent: 'boundaries' };
  if (has(/\bextras?\b|\bwides?\b|\bno.?balls?\b|\bbyes?\b/)) return { intent: 'extras' };
  if (has(/\bwho('s| is)? (batting|bowling|on strike|at the crease)\b|\bstriker\b|\bcurrent (batter|batsman|bowler)\b/)) return { intent: 'at_crease' };
  if (has(/\bwickets?\b|\bhow many (are )?out\b|\bdismiss/)) return { intent: 'wickets' };
  if (has(/\bscore\b|\bhow many runs\b|\btotal\b|\bovers?\b/)) return { intent: 'current_score' };
  return { intent: 'unknown' };
}

const REFUSAL_UNKNOWN =
  "I can only answer questions about this match's recorded data, for example: the score, wickets, run rate, target, the last over, the top scorer or the leading wicket-taker.";
const REFUSAL_SPECULATIVE =
  "I can't answer that from the match data. I only report what has actually happened, not predictions, opinions or anything outside this match.";

interface Computed {
  draft: string; // factual sentence built in code
  facts: string; // the only material the LLM may use
}

/** Step 2+3: query and compute. Returns null when the data needed doesn't exist (yet). */
async function compute(matchId: string, c: Classified): Promise<Computed | null> {
  const match = await getMatchOrThrow(matchId);
  if (match.currentInnings === 0) return null;
  const current = await prisma.innings.findUnique({ where: { matchId_number: { matchId, number: match.currentInnings } } });
  if (!current) return null;

  const inningsLabel = (i: Innings) => `${i.battingTeam} (game ${i.gameNumber}, innings ${i.number % 2 === 1 ? 1 : 2})`;
  const scoreOf = (i: Innings) => `${i.runs}/${i.wickets} in ${formatOvers(i.legalBalls)} overs`;
  const done = (draft: string): Computed => ({ draft, facts: draft });

  switch (c.intent) {
    case 'current_score': {
      const chase = current.target !== null ? ` chasing ${current.target}` : '';
      return done(`${inningsLabel(current)} are ${scoreOf(current)}${chase}.`);
    }
    case 'wickets': {
      const last = await prisma.ball.findFirst({
        where: { inningsId: current.id, isWicket: true },
        orderBy: { seq: 'desc' },
        select: { dismissedBatter: true, wicketKind: true, bowler: true },
      });
      const lastText = last ? ` The most recent was ${last.dismissedBatter}, ${last.wicketKind}, off ${last.bowler}.` : '';
      return done(`${current.wickets} wicket${current.wickets === 1 ? ' has' : 's have'} fallen for ${current.battingTeam} (${scoreOf(current)}).${lastText}`);
    }
    case 'run_rate': {
      if (current.legalBalls === 0) return null;
      const rrr = requiredRunRate(current.target, current.runs, current.legalBalls, match.oversPerInnings * BALLS_PER_OVER);
      const req = rrr !== null ? ` The required run rate is ${rrr.toFixed(2)}.` : '';
      return done(`${current.battingTeam}'s current run rate is ${runRate(current.runs, current.legalBalls).toFixed(2)} (${scoreOf(current)}).${req}`);
    }
    case 'target': {
      if (current.target === null) {
        return done(`There is no target yet: ${current.battingTeam} are batting first, ${scoreOf(current)}.`);
      }
      const need = Math.max(0, current.target - current.runs);
      const ballsLeft = match.oversPerInnings * BALLS_PER_OVER - current.legalBalls;
      const rrr = requiredRunRate(current.target, current.runs, current.legalBalls, match.oversPerInnings * BALLS_PER_OVER);
      return done(
        `${current.battingTeam} need ${need} run${need === 1 ? '' : 's'} from ${ballsLeft} ball${ballsLeft === 1 ? '' : 's'} to reach the target of ${current.target}` +
          (rrr !== null ? ` (required rate ${rrr.toFixed(2)}).` : '.'),
      );
    }
    case 'last_over': {
      // The most recent COMPLETED over of the current innings (or the previous innings' last over).
      const lastLegal = await prisma.ball.findFirst({
        where: { matchId, isLegal: true, ballInOver: 6 },
        orderBy: { seq: 'desc' },
        select: { inningsNumber: true, overNumber: true, bowler: true },
      });
      if (!lastLegal) return null;
      const balls = await prisma.ball.findMany({
        where: { matchId, inningsNumber: lastLegal.inningsNumber, overNumber: lastLegal.overNumber },
        select: { runsBat: true, extraRuns: true, isWicket: true },
      });
      const runs = balls.reduce((s, b) => s + b.runsBat + b.extraRuns, 0);
      const wkts = balls.filter((b) => b.isWicket).length;
      return done(
        `The last completed over (over ${lastLegal.overNumber}, bowled by ${lastLegal.bowler}) went for ${runs} run${runs === 1 ? '' : 's'}` +
          (wkts ? ` and ${wkts} wicket${wkts === 1 ? '' : 's'}.` : '.'),
      );
    }
    case 'top_scorer':
    case 'top_wicket_taker':
    case 'player': {
      // Scope: the current game (both innings), stated in the answer.
      const gameInnings = await prisma.innings.findMany({ where: { matchId, gameNumber: current.gameNumber }, select: { id: true } });
      const balls = await prisma.ball.findMany({
        where: { inningsId: { in: gameInnings.map((i) => i.id) } },
        select: { batter: true, bowler: true, runsBat: true, extraType: true, extraRuns: true, isWicket: true, wicketKind: true, isLegal: true },
      });
      if (balls.length === 0) return null;
      const bat = new Map<string, { runs: number; balls: number; fours: number; sixes: number }>();
      const bowl = new Map<string, { wickets: number; runs: number; legal: number }>();
      for (const b of balls) {
        const x = bat.get(b.batter) ?? { runs: 0, balls: 0, fours: 0, sixes: 0 };
        x.runs += b.runsBat;
        if (isBallFaced(b.extraType)) x.balls += 1;
        if (b.runsBat === 4) x.fours += 1;
        if (b.runsBat === 6) x.sixes += 1;
        bat.set(b.batter, x);
        const y = bowl.get(b.bowler) ?? { wickets: 0, runs: 0, legal: 0 };
        if (b.isWicket && isBowlerWicket(b.wicketKind)) y.wickets += 1;
        y.runs += runsConcededByBowler(b);
        if (b.isLegal) y.legal += 1;
        bowl.set(b.bowler, y);
      }
      const scope = `in game ${current.gameNumber}`;

      if (c.intent === 'top_scorer') {
        const [name, s] = [...bat.entries()].sort((a, b) => b[1].runs - a[1].runs || a[1].balls - b[1].balls)[0]!;
        return done(`The top scorer ${scope} is ${name} with ${s.runs} run${s.runs === 1 ? '' : 's'} off ${s.balls} ball${s.balls === 1 ? '' : 's'} (${s.fours} fours, ${s.sixes} sixes).`);
      }
      if (c.intent === 'top_wicket_taker') {
        const [name, s] = [...bowl.entries()].sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs)[0]!;
        if (s.wickets === 0) return done(`No bowler has taken a wicket ${scope} yet.`);
        return done(`The leading wicket-taker ${scope} is ${name} with ${s.wickets} wicket${s.wickets === 1 ? '' : 's'} for ${s.runs} run${s.runs === 1 ? '' : 's'} in ${formatOvers(s.legal)} overs.`);
      }
      const p = c.player!;
      const parts: string[] = [];
      const b = bat.get(p);
      if (b) parts.push(`has scored ${b.runs} run${b.runs === 1 ? '' : 's'} off ${b.balls} ball${b.balls === 1 ? '' : 's'} (${b.fours} fours, ${b.sixes} sixes)`);
      const w = bowl.get(p);
      if (w) parts.push(`has bowling figures of ${w.wickets}/${w.runs} in ${formatOvers(w.legal)} overs`);
      if (!parts.length) return done(`${p} has not batted or bowled ${scope} yet.`);
      return done(`${p} ${parts.join(' and ')} ${scope}.`);
    }
    case 'boundaries': {
      const [fours, sixes] = await Promise.all([
        prisma.ball.count({ where: { inningsId: current.id, runsBat: 4 } }),
        prisma.ball.count({ where: { inningsId: current.id, runsBat: 6 } }),
      ]);
      return done(`${current.battingTeam} have hit ${fours} four${fours === 1 ? '' : 's'} and ${sixes} six${sixes === 1 ? '' : 'es'} this innings.`);
    }
    case 'extras': {
      const [wides, noBalls] = await Promise.all([
        prisma.ball.count({ where: { inningsId: current.id, extraType: 'wide' } }),
        prisma.ball.count({ where: { inningsId: current.id, extraType: 'no_ball' } }),
      ]);
      return done(`There have been ${current.extras} extras this innings, including ${wides} wide${wides === 1 ? '' : 's'} and ${noBalls} no-ball${noBalls === 1 ? '' : 's'}.`);
    }
    case 'at_crease': {
      if (current.status !== 'in_progress') return null;
      const { striker, nonStriker } = await currentBatters(prisma, current);
      const bowler = bowlerForOver(current.bowlingTeam, Math.floor(current.legalBalls / BALLS_PER_OVER) + 1);
      return done(`${striker} is on strike with ${nonStriker} at the other end; ${bowler} is bowling for ${current.bowlingTeam}.`);
    }
    case 'last_result': {
      const chase = await prisma.innings.findFirst({
        where: { matchId, status: 'completed', target: { not: null } },
        orderBy: { number: 'desc' },
      });
      if (!chase) return null;
      return done(`Game ${chase.gameNumber}: ${gameResult(chase)}.`);
    }
    default:
      return null;
  }
}

const PHRASE_SYSTEM = [
  'You rewrite a factual cricket answer to sound natural and friendly, in one or two short sentences.',
  'Use ONLY the facts given. Keep every name and number exactly as written. Do not add any new numbers,',
  'players, records, predictions or opinions. Output only the rewritten answer.',
].join(' ');

/** Step 4: optional rewording, guarded. Falls back to the draft on any doubt. */
async function phrase(question: string, computed: Computed): Promise<{ answer: string; source: 'ai' | 'template' }> {
  const llm = getLlm();
  if (!llm.available('ask')) return { answer: computed.draft, source: 'template' };
  try {
    const text = await llm.complete('ask', {
      system: PHRASE_SYSTEM,
      user: `Question: ${question}\nFacts: ${computed.facts}`,
      temperature: 0.4,
      maxTokens: 400,
    });
    if (text.length <= 400 && numbersAreGrounded(text, computed.facts)) return { answer: text, source: 'ai' };
  } catch {
    // AI unavailable: the draft is already a correct answer.
  }
  return { answer: computed.draft, source: 'template' };
}

export async function askMatch(matchId: string, question: string): Promise<AskResponse> {
  const match = await getMatchOrThrow(matchId); // 404 for unknown matches, before anything else
  const c = classify(question, [...squadFor(match.teamA), ...squadFor(match.teamB)]);
  if (c.intent === 'speculative') return { answer: REFUSAL_SPECULATIVE, intent: c.intent, source: 'refusal' };
  if (c.intent === 'unknown') return { answer: REFUSAL_UNKNOWN, intent: c.intent, source: 'refusal' };

  const computed = await compute(matchId, c);
  if (!computed) {
    return {
      answer: "I don't have the data to answer that yet: it hasn't happened in this match so far.",
      intent: c.intent,
      source: 'refusal',
    };
  }
  const { answer, source } = await phrase(question, computed);
  return { answer, intent: c.intent, source };
}
