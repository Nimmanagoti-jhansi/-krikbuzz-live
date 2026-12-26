import type { ExtraType, PredictionBucket } from '@krikbuzz/shared';
import { PREDICTION_BUCKETS } from '@krikbuzz/shared';

/**
 * Pure cricket arithmetic. No database, no randomness, no I/O, so every rule
 * here is covered by unit tests (tests/cricket.scoring.test.ts).
 *
 * Overs are ALWAYS carried as an integer count of legal balls. "8.3 overs"
 * means 8 overs and 3 balls (51 legal balls), not 8.3 as a decimal, so a float
 * would be wrong (8.3 + 0.1 ... 8.6 is not 9.0).
 */

export const BALLS_PER_OVER = 6;

/** What happened on one delivery (before it is applied to the scoreboard). */
export interface DeliveryOutcome {
  runsBat: number; // runs off the bat
  extraType: ExtraType | null;
  extraRuns: number; // wide/no-ball penalty (+ runs run on a wide), or byes / leg byes
  isWicket: boolean;
  wicketKind?: string | null;
}

/** The parts of an innings scoreboard that a delivery changes. */
export interface InningsCounters {
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: number;
}

/** Wides and no-balls must be re-bowled: they don't count toward the over. */
export function isLegalDelivery(extraType: ExtraType | null): boolean {
  return extraType !== 'wide' && extraType !== 'no_ball';
}

/** Every run on a delivery counts to the team total, extras included. */
export function totalRuns(d: Pick<DeliveryOutcome, 'runsBat' | 'extraRuns'>): number {
  return d.runsBat + d.extraRuns;
}

/** 51 → "8.3", 60 → "10.0", 0 → "0.0". */
export function formatOvers(legalBalls: number): string {
  if (!Number.isInteger(legalBalls) || legalBalls < 0) throw new RangeError(`Invalid legal ball count: ${legalBalls}`);
  return `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
}

/** Runs per over, computed from legal balls (not from the "8.3" display value). 2 decimals. */
export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls === 0) return 0;
  return round2((runs * BALLS_PER_OVER) / legalBalls);
}

/** Runs per over needed to reach the target in the balls left. null if not chasing. */
export function requiredRunRate(target: number | null, runs: number, legalBalls: number, maxLegalBalls: number): number | null {
  if (target === null) return null;
  const ballsLeft = maxLegalBalls - legalBalls;
  const needed = target - runs;
  if (needed <= 0) return 0;
  if (ballsLeft <= 0) return null;
  return round2((needed * BALLS_PER_OVER) / ballsLeft);
}

/** Bowler's economy: runs conceded per over. */
export function economy(runsConceded: number, legalBalls: number): number {
  return runRate(runsConceded, legalBalls);
}

/** Batter's strike rate: runs per 100 balls faced. */
export function strikeRate(runs: number, ballsFaced: number): number {
  if (ballsFaced === 0) return 0;
  return round2((runs * 100) / ballsFaced);
}

/**
 * Runs charged to the bowler. Byes and leg byes are not the bowler's fault;
 * wides and no-balls are (penalty and anything scored off them).
 */
export function runsConcededByBowler(d: Pick<DeliveryOutcome, 'runsBat' | 'extraType' | 'extraRuns'>): number {
  if (d.extraType === 'bye' || d.extraType === 'leg_bye') return d.runsBat;
  return d.runsBat + d.extraRuns;
}

/** Does this count as a ball faced by the batter? Everything except a wide. */
export function isBallFaced(extraType: ExtraType | null): boolean {
  return extraType !== 'wide';
}

/** Does the bowler get credit for the wicket? Not for run outs. */
export function isBowlerWicket(wicketKind: string | null | undefined): boolean {
  return !!wicketKind && wicketKind !== 'run out';
}

/** Position of the NEXT delivery: which over it belongs to (1-based). */
export function overNumberForNextBall(legalBallsSoFar: number): number {
  return Math.floor(legalBallsSoFar / BALLS_PER_OVER) + 1;
}

/**
 * Applies one delivery to the innings counters.
 * Returns the new counters plus where the delivery sits in its over.
 */
export function applyDelivery(before: InningsCounters, d: DeliveryOutcome) {
  validateOutcome(d);
  const legal = isLegalDelivery(d.extraType);
  const overNumber = overNumberForNextBall(before.legalBalls);
  const legalBalls = before.legalBalls + (legal ? 1 : 0);
  const after: InningsCounters = {
    runs: before.runs + totalRuns(d),
    wickets: before.wickets + (d.isWicket ? 1 : 0),
    legalBalls,
    extras: before.extras + d.extraRuns,
  };
  return {
    after,
    isLegal: legal,
    overNumber,
    // Legal balls completed in this over after this delivery (0..6).
    ballInOver: legalBalls - (overNumber - 1) * BALLS_PER_OVER,
    overComplete: legal && legalBalls % BALLS_PER_OVER === 0,
  };
}

/** Rejects outcomes that cannot happen, before they reach the database. */
export function validateOutcome(d: DeliveryOutcome): void {
  if (d.runsBat < 0 || d.extraRuns < 0) throw new RangeError('Runs cannot be negative');
  if ((d.extraType === 'wide' || d.extraType === 'no_ball') && d.extraRuns < 1) {
    throw new RangeError(`A ${d.extraType} carries at least a 1-run penalty`);
  }
  if (d.extraType === 'wide' && d.runsBat !== 0) throw new RangeError('Nothing can be scored off the bat on a wide');
  if ((d.extraType === 'bye' || d.extraType === 'leg_bye') && (d.extraRuns < 1 || d.runsBat !== 0)) {
    throw new RangeError('Byes/leg byes need at least 1 extra run and no runs off the bat');
  }
  if (d.extraType === null && d.extraRuns !== 0) throw new RangeError('Extra runs need an extra type');
}

/**
 * How many runs the batters physically ran (decides whether they swap ends).
 * The wide/no-ball penalty run is not a run taken.
 */
export function runsTaken(d: Pick<DeliveryOutcome, 'runsBat' | 'extraType' | 'extraRuns'>): number {
  switch (d.extraType) {
    case 'wide':
      return d.extraRuns - 1;
    case 'no_ball':
      return d.runsBat;
    case 'bye':
    case 'leg_bye':
      return d.extraRuns;
    default:
      return d.runsBat;
  }
}

/**
 * Who faces the next ball. Odd runs taken → batters swap ends; end of over →
 * swap again (the new bowler bowls from the other end). Boundaries (4, 6) are
 * not run, but 4 and 6 are even, so the rule still holds.
 * A dismissed striker is replaced by the incoming batter at the same end.
 */
export function nextStrike(args: {
  striker: string;
  nonStriker: string;
  outcome: Pick<DeliveryOutcome, 'runsBat' | 'extraType' | 'extraRuns' | 'isWicket'>;
  overComplete: boolean;
  incomingBatter: string | null;
}): { striker: string; nonStriker: string } {
  let striker = args.outcome.isWicket && args.incomingBatter ? args.incomingBatter : args.striker;
  let nonStriker = args.nonStriker;
  if (!args.outcome.isWicket && runsTaken(args.outcome) % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
  if (args.overComplete) [striker, nonStriker] = [nonStriker, striker];
  return { striker, nonStriker };
}

/** Short feed label: ".", "4", "W", "1wd", "nb+4", "2lb", "1b". */
export function deliveryLabel(d: DeliveryOutcome): string {
  if (d.isWicket) return 'W';
  switch (d.extraType) {
    case 'wide':
      return `${d.extraRuns}wd`;
    case 'no_ball':
      return d.runsBat > 0 ? `nb+${d.runsBat}` : 'nb';
    case 'bye':
      return `${d.extraRuns}b`;
    case 'leg_bye':
      return `${d.extraRuns}lb`;
    default:
      return d.runsBat === 0 ? '.' : String(d.runsBat);
  }
}

// ---------------------------------------------------------------- predictions

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 for the right bucket, 3 for the bucket next to it, 0 otherwise. */
export function scorePrediction(predicted: PredictionBucket, actualRuns: number): 0 | 3 | 10 {
  const distance = Math.abs(PREDICTION_BUCKETS.indexOf(predicted) - PREDICTION_BUCKETS.indexOf(bucketForRuns(actualRuns)));
  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
