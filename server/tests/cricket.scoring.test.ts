import { describe, expect, it } from 'vitest';
import {
  applyDelivery,
  bucketForRuns,
  deliveryLabel,
  economy,
  formatOvers,
  isLegalDelivery,
  nextStrike,
  requiredRunRate,
  runRate,
  runsConcededByBowler,
  scorePrediction,
  strikeRate,
  validateOutcome,
  type DeliveryOutcome,
  type InningsCounters,
} from '../src/cricket/scoring';
import { randomOutcome } from '../src/simulator/outcomes';
import { bowlerForOver } from '../src/simulator/squads';

const start: InningsCounters = { runs: 0, wickets: 0, legalBalls: 0, extras: 0 };
const dot: DeliveryOutcome = { runsBat: 0, extraType: null, extraRuns: 0, isWicket: false };
const runs = (n: number): DeliveryOutcome => ({ ...dot, runsBat: n });
const wide = (extra = 1): DeliveryOutcome => ({ ...dot, extraType: 'wide', extraRuns: extra });
const noBall = (bat = 0): DeliveryOutcome => ({ ...dot, extraType: 'no_ball', extraRuns: 1, runsBat: bat });
const legBye = (n: number): DeliveryOutcome => ({ ...dot, extraType: 'leg_bye', extraRuns: n });
const bye = (n: number): DeliveryOutcome => ({ ...dot, extraType: 'bye', extraRuns: n });
const wicket: DeliveryOutcome = { ...dot, isWicket: true, wicketKind: 'bowled' };

function play(deliveries: DeliveryOutcome[], from = start) {
  return deliveries.reduce((acc, d) => applyDelivery(acc, d).after, from);
}

describe('overs display (never decimal arithmetic)', () => {
  it.each([
    [0, '0.0'],
    [1, '0.1'],
    [5, '0.5'],
    [6, '1.0'],
    [51, '8.3'],
    [60, '10.0'],
    [119, '19.5'],
  ])('%i legal balls → %s overs', (balls, display) => {
    expect(formatOvers(balls)).toBe(display);
  });

  it('rejects negative or fractional ball counts', () => {
    expect(() => formatOvers(-1)).toThrow();
    expect(() => formatOvers(1.5)).toThrow();
  });
});

describe('singles and boundaries', () => {
  it('a single adds 1 run and 1 legal ball', () => {
    expect(play([runs(1)])).toEqual({ runs: 1, wickets: 0, legalBalls: 1, extras: 0 });
  });

  it('a four and a six add 10 runs in 2 balls', () => {
    expect(play([runs(4), runs(6)])).toEqual({ runs: 10, wickets: 0, legalBalls: 2, extras: 0 });
  });

  it('a dot ball adds a ball but no runs', () => {
    expect(play([dot])).toEqual({ runs: 0, wickets: 0, legalBalls: 1, extras: 0 });
  });
});

describe('extras', () => {
  it('a wide adds 1 run and does NOT count as a legal ball', () => {
    const r = applyDelivery(start, wide());
    expect(r.after).toEqual({ runs: 1, wickets: 0, legalBalls: 0, extras: 1 });
    expect(r.isLegal).toBe(false);
  });

  it('a wide that runs to the boundary adds 5 extras', () => {
    expect(play([wide(5)])).toEqual({ runs: 5, wickets: 0, legalBalls: 0, extras: 5 });
  });

  it('a no-ball adds the penalty plus runs off the bat, and is not a legal ball', () => {
    expect(play([noBall(4)])).toEqual({ runs: 5, wickets: 0, legalBalls: 0, extras: 1 });
  });

  it('byes and leg byes count as legal balls; runs are extras', () => {
    expect(play([bye(2), legBye(1)])).toEqual({ runs: 3, wickets: 0, legalBalls: 2, extras: 3 });
  });

  it('only wides and no-balls are illegal deliveries', () => {
    expect(isLegalDelivery(null)).toBe(true);
    expect(isLegalDelivery('bye')).toBe(true);
    expect(isLegalDelivery('leg_bye')).toBe(true);
    expect(isLegalDelivery('wide')).toBe(false);
    expect(isLegalDelivery('no_ball')).toBe(false);
  });

  it('rejects impossible outcomes', () => {
    expect(() => validateOutcome({ ...dot, extraType: 'wide', extraRuns: 0 })).toThrow();
    expect(() => validateOutcome({ ...dot, extraType: 'wide', extraRuns: 1, runsBat: 4 })).toThrow();
    expect(() => validateOutcome({ ...dot, extraRuns: 2 })).toThrow();
    expect(() => validateOutcome({ ...dot, runsBat: -1 })).toThrow();
  });
});

describe('wickets', () => {
  it('a wicket adds a wicket and a legal ball, no runs', () => {
    expect(play([wicket])).toEqual({ runs: 0, wickets: 1, legalBalls: 1, extras: 0 });
  });
});

describe('legal balls per over and over transition', () => {
  it('an over needs 6 LEGAL balls: wides and no-balls are re-bowled', () => {
    const over = [dot, wide(), runs(1), noBall(), dot, runs(4), dot, runs(2)];
    const after = play(over);
    expect(after.legalBalls).toBe(6);
    expect(formatOvers(after.legalBalls)).toBe('1.0');
    expect(after.runs).toBe(1 + 1 + 1 + 4 + 2);
  });

  it('reports over number and position within the over', () => {
    const fifthBall = applyDelivery({ ...start, legalBalls: 4 }, dot);
    expect(fifthBall).toMatchObject({ overNumber: 1, ballInOver: 5, overComplete: false });

    const sixthBall = applyDelivery({ ...start, legalBalls: 5 }, dot);
    expect(sixthBall).toMatchObject({ overNumber: 1, ballInOver: 6, overComplete: true });

    const firstOfSecond = applyDelivery({ ...start, legalBalls: 6 }, dot);
    expect(firstOfSecond).toMatchObject({ overNumber: 2, ballInOver: 1, overComplete: false });
  });

  it('a wide as the first delivery of an over belongs to that over at position 0', () => {
    expect(applyDelivery({ ...start, legalBalls: 6 }, wide())).toMatchObject({ overNumber: 2, ballInOver: 0, overComplete: false });
  });

  it('a wide after the 5th ball does not complete the over', () => {
    expect(applyDelivery({ ...start, legalBalls: 5 }, wide())).toMatchObject({ overComplete: false, ballInOver: 5 });
  });
});

describe('run rate', () => {
  it('uses legal balls, not the display value', () => {
    // 50 runs in 8.3 overs = 50 / (51/6) = 5.88, NOT 50 / 8.3 = 6.02
    expect(runRate(50, 51)).toBe(5.88);
  });

  it('is 0 before any legal ball', () => {
    expect(runRate(1, 0)).toBe(0);
  });

  it('required run rate for a chase', () => {
    // need 30 off the last 3 overs (18 balls) → 10.00
    expect(requiredRunRate(101, 71, 42, 60)).toBe(10);
    expect(requiredRunRate(null, 10, 6, 60)).toBeNull();
    expect(requiredRunRate(50, 60, 30, 60)).toBe(0);
  });

  it('economy and strike rate', () => {
    expect(economy(24, 18)).toBe(8);
    expect(strikeRate(45, 30)).toBe(150);
    expect(strikeRate(0, 0)).toBe(0);
  });

  it('byes and leg byes are not charged to the bowler', () => {
    expect(runsConcededByBowler(legBye(4))).toBe(0);
    expect(runsConcededByBowler(wide(1))).toBe(1);
    expect(runsConcededByBowler(noBall(4))).toBe(5);
  });
});

describe('strike rotation', () => {
  const base = { striker: 'A', nonStriker: 'B', incomingBatter: null, overComplete: false };

  it('odd runs swap ends, even runs do not', () => {
    expect(nextStrike({ ...base, outcome: runs(1) })).toEqual({ striker: 'B', nonStriker: 'A' });
    expect(nextStrike({ ...base, outcome: runs(2) })).toEqual({ striker: 'A', nonStriker: 'B' });
    expect(nextStrike({ ...base, outcome: runs(4) })).toEqual({ striker: 'A', nonStriker: 'B' });
  });

  it('the end of an over swaps ends', () => {
    expect(nextStrike({ ...base, outcome: dot, overComplete: true })).toEqual({ striker: 'B', nonStriker: 'A' });
    expect(nextStrike({ ...base, outcome: runs(1), overComplete: true })).toEqual({ striker: 'A', nonStriker: 'B' });
  });

  it('a single wide (penalty only) does not swap; a wide with a run taken does', () => {
    expect(nextStrike({ ...base, outcome: wide(1) })).toEqual({ striker: 'A', nonStriker: 'B' });
    expect(nextStrike({ ...base, outcome: wide(2) })).toEqual({ striker: 'B', nonStriker: 'A' });
  });

  it('a wicket brings the incoming batter to the striker end', () => {
    expect(nextStrike({ ...base, outcome: wicket, incomingBatter: 'C' })).toEqual({ striker: 'C', nonStriker: 'B' });
  });
});

describe('feed labels', () => {
  it.each([
    [dot, '.'],
    [runs(4), '4'],
    [wicket, 'W'],
    [wide(), '1wd'],
    [noBall(4), 'nb+4'],
    [noBall(0), 'nb'],
    [legBye(2), '2lb'],
    [bye(1), '1b'],
  ])('%o → %s', (d, label) => {
    expect(deliveryLabel(d)).toBe(label);
  });
});

describe('prediction scoring', () => {
  it('maps runs to buckets', () => {
    expect([0, 5, 6, 10, 11, 25].map(bucketForRuns)).toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
  });

  it('exact bucket = 10, adjacent = 3, two away = 0', () => {
    expect(scorePrediction('6-10', 8)).toBe(10);
    expect(scorePrediction('6-10', 3)).toBe(3);
    expect(scorePrediction('6-10', 14)).toBe(3);
    expect(scorePrediction('0-5', 12)).toBe(0);
    expect(scorePrediction('11+', 2)).toBe(0);
  });
});

describe('simulator outcomes', () => {
  it('every random outcome is valid under the rules', () => {
    for (let i = 0; i < 5000; i++) expect(() => validateOutcome(randomOutcome())).not.toThrow();
  });

  it('produces every kind of delivery over many balls', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) {
      const o = randomOutcome();
      seen.add(o.isWicket ? 'wicket' : (o.extraType ?? `runs-${o.runsBat}`));
    }
    for (const kind of ['wicket', 'wide', 'no_ball', 'bye', 'leg_bye', 'runs-0', 'runs-1', 'runs-2', 'runs-4', 'runs-6']) {
      expect(seen).toContain(kind);
    }
  });

  it('no bowler bowls two overs in a row', () => {
    for (let over = 1; over < 20; over++) {
      expect(bowlerForOver('Deccan Falcons', over)).not.toBe(bowlerForOver('Deccan Falcons', over + 1));
    }
  });
});
