import type { DeliveryOutcome } from '../cricket/scoring';

/** Random number source in [0, 1). Injected so tests can make outcomes deterministic. */
export type Rng = () => number;

/**
 * Rough T20 frequencies per delivery (weights, not percentages).
 * Over a few overs this gives realistic scores (around 8 an over) and a wicket
 * every 20-25 balls.
 */
const WEIGHTED_OUTCOMES: ReadonlyArray<readonly [number, () => DeliveryOutcome]> = [
  [33, () => normal(0)], // dot ball
  [32, () => normal(1)],
  [8, () => normal(2)],
  [1, () => normal(3)],
  [10, () => normal(4)],
  [4.5, () => normal(6)],
  [4.5, () => ({ runsBat: 0, extraType: null, extraRuns: 0, isWicket: true })], // kind chosen below
  [3.5, () => ({ runsBat: 0, extraType: 'wide', extraRuns: 1, isWicket: false })],
  [0.5, () => ({ runsBat: 0, extraType: 'wide', extraRuns: 5, isWicket: false })], // wide to the boundary
  [1, () => ({ runsBat: 0, extraType: 'no_ball', extraRuns: 1, isWicket: false })],
  [0.5, () => ({ runsBat: 4, extraType: 'no_ball', extraRuns: 1, isWicket: false })],
  [0.7, () => ({ runsBat: 0, extraType: 'leg_bye', extraRuns: 1, isWicket: false })],
  [0.3, () => ({ runsBat: 0, extraType: 'bye', extraRuns: 1, isWicket: false })],
  [0.5, () => ({ runsBat: 0, extraType: 'leg_bye', extraRuns: 4, isWicket: false })],
];

const WICKET_KINDS: ReadonlyArray<readonly [number, string]> = [
  [40, 'caught'],
  [25, 'bowled'],
  [17, 'lbw'],
  [12, 'run out'],
  [6, 'stumped'],
];

function normal(runs: number): DeliveryOutcome {
  return { runsBat: runs, extraType: null, extraRuns: 0, isWicket: false };
}

function pickWeighted<T>(items: ReadonlyArray<readonly [number, T]>, rng: Rng): T {
  const total = items.reduce((sum, [w]) => sum + w, 0);
  let roll = rng() * total;
  for (const [weight, item] of items) {
    roll -= weight;
    if (roll < 0) return item;
  }
  return items[items.length - 1]![1];
}

/** One random, rule-valid delivery outcome. */
export function randomOutcome(rng: Rng = Math.random): DeliveryOutcome {
  const outcome = pickWeighted(WEIGHTED_OUTCOMES, rng)();
  if (outcome.isWicket) outcome.wicketKind = pickWeighted(WICKET_KINDS, rng);
  return outcome;
}
