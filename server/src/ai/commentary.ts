import type { BallDto, CommentarySource } from '@krikbuzz/shared';
import { getLlm, numbersAreGrounded } from './llm';

/**
 * One line of commentary per ball, built ONLY from that ball's data.
 * The AI gets a plain list of facts; its reply is checked (single line, short,
 * no numbers we didn't give it). Anything else → deterministic fallback.
 */

/** The facts we allow the model to use, as text. Nothing else is in the prompt. */
export function ballFacts(b: BallDto): string {
  const outcome = describeOutcome(b);
  const lines = [
    `Bowler: ${b.bowler}`,
    `Batter on strike: ${b.batter}`,
    `Batting team: ${b.battingTeam}`,
    `Delivery: over ${b.overNumber}, ${b.isLegal ? `legal ball ${b.ballInOver} of the over` : 'not a legal delivery (must be re-bowled)'}`,
    `Outcome: ${outcome}`,
    `Team score after this ball: ${b.score.runs}/${b.score.wickets} in ${b.score.overs} overs`,
  ];
  if (b.score.target !== null) lines.push(`Target: ${b.score.target}`);
  return lines.join('\n');
}

function describeOutcome(b: BallDto): string {
  if (b.isWicket) return `WICKET, ${b.dismissedBatter} is out (${b.wicketKind})`;
  switch (b.extraType) {
    case 'wide':
      return b.extraRuns > 1 ? `wide, ${b.extraRuns} runs added` : 'wide, 1 run added';
    case 'no_ball':
      return b.runsBat > 0 ? `no-ball, and ${b.runsBat} runs off the bat (${b.totalRuns} in total)` : 'no-ball, 1 run added';
    case 'bye':
      return `${b.extraRuns} bye${b.extraRuns > 1 ? 's' : ''}`;
    case 'leg_bye':
      return `${b.extraRuns} leg bye${b.extraRuns > 1 ? 's' : ''}`;
    default:
      if (b.runsBat === 0) return 'dot ball, no run';
      if (b.runsBat === 4) return 'FOUR runs, boundary';
      if (b.runsBat === 6) return 'SIX runs, over the boundary';
      return `${b.runsBat} run${b.runsBat > 1 ? 's' : ''}`;
  }
}

const SYSTEM_PROMPT = [
  'You are a lively but factual cricket commentator.',
  'Write exactly ONE sentence of live commentary, at most 25 words, for the delivery described.',
  'Use ONLY the facts provided. Do not invent anything: no other players, no fielders, no shot',
  'descriptions beyond the outcome, no crowd, no records, no statistics, no numbers that are not in the facts.',
  'Output just the sentence, no quotes, no emojis.',
].join(' ');

/** Deterministic line from the ball data alone. Used whenever the AI is not. */
export function fallbackCommentary(b: BallDto): string {
  const pick = (options: string[]) => options[b.seq % options.length]!;
  const score = `${b.battingTeam} ${b.score.runs}/${b.score.wickets} (${b.score.overs})`;
  if (b.isWicket) {
    return pick([
      `OUT! ${b.dismissedBatter} is ${b.wicketKind === 'run out' ? 'run out' : `out ${b.wicketKind}`}, ${b.bowler} strikes. ${score}.`,
      `Wicket! ${b.bowler} removes ${b.dismissedBatter}, ${b.wicketKind}. ${score}.`,
    ]);
  }
  switch (b.extraType) {
    case 'wide':
      return `${b.bowler} strays down the leg side, wide${b.extraRuns > 1 ? `, ${b.extraRuns} runs added` : ''}. ${score}.`;
    case 'no_ball':
      return `No-ball from ${b.bowler}${b.runsBat ? `, and ${b.batter} takes ${b.runsBat} off it` : ''}. ${score}.`;
    case 'bye':
      return `${b.extraRuns} bye${b.extraRuns > 1 ? 's' : ''} as it beats everyone. ${score}.`;
    case 'leg_bye':
      return `Off the pad, ${b.extraRuns} leg bye${b.extraRuns > 1 ? 's' : ''}. ${score}.`;
  }
  switch (b.runsBat) {
    case 0:
      return pick([`${b.bowler} to ${b.batter}, defended, no run.`, `Dot ball, ${b.bowler} keeps ${b.batter} quiet.`]);
    case 4:
      return pick([`FOUR! ${b.batter} finds the rope off ${b.bowler}. ${score}.`, `Boundary for ${b.batter}! ${score}.`]);
    case 6:
      return pick([`SIX! ${b.batter} clears the ropes off ${b.bowler}. ${score}.`, `Maximum! ${b.batter} goes big. ${score}.`]);
    default:
      return `${b.batter} works ${b.bowler} away for ${b.runsBat}. ${score}.`;
  }
}

/** Calls the AI; returns null if the AI is unavailable or its text fails the checks. */
export async function aiCommentary(b: BallDto): Promise<string | null> {
  const facts = ballFacts(b);
  try {
    const text = await getLlm().complete('commentary', {
      system: SYSTEM_PROMPT,
      user: `Facts:\n${facts}`,
      temperature: 0.8,
      maxTokens: 300,
    });
    const line = text.split('\n')[0]!.trim();
    const ok = line.length > 0 && line.length <= 200 && numbersAreGrounded(line, facts);
    return ok ? line : null;
  } catch {
    return null; // logged by the caller's stats; the fallback covers it
  }
}

export interface GeneratedCommentary {
  text: string;
  source: CommentarySource;
}

/** AI if allowed and it passes the checks, otherwise the fallback. Never throws. */
export async function generateCommentary(b: BallDto, useAi: boolean): Promise<GeneratedCommentary> {
  if (useAi) {
    const text = await aiCommentary(b);
    if (text) return { text, source: 'ai' };
  }
  return { text: fallbackCommentary(b), source: 'fallback' };
}
