/**
 * Fictional squads for the demo match. Batting order is the array order; the
 * last five of each squad bowl. All names are made up: the app never uses
 * real players, so neither the commentary nor "Ask the match" can repeat real stats.
 */
export const SQUADS: Record<string, readonly string[]> = {
  'Deccan Falcons': [
    'Arjun Rao',
    'Kabir Menon',
    'Vikram Desai',
    'Rohan Pillai',
    'Siddharth Iyer',
    'Aditya Kulkarni',
    'Nikhil Reddy',
    'Farhan Qureshi',
    'Manav Joshi',
    'Tejas Nair',
    'Ishaan Bhat',
  ],
  'Coastal Cyclones': [
    'Dev Malhotra',
    'Karan Sethi',
    'Pranav Hegde',
    'Omkar Shetty',
    'Rehan Sheikh',
    'Aryan Kapoor',
    'Varun Gowda',
    'Sameer Bansal',
    'Akash Verma',
    'Neel Chatterjee',
    'Kunal Bhatia',
  ],
};

const BOWLERS_PER_SIDE = 5;

/** Any team name works: unknown teams get generic "<Team> Player N" names (used by tests). */
export function squadFor(team: string): readonly string[] {
  return SQUADS[team] ?? Array.from({ length: 11 }, (_, i) => `${team} Player ${i + 1}`);
}

export function bowlersFor(team: string): readonly string[] {
  return squadFor(team).slice(-BOWLERS_PER_SIDE);
}

/**
 * Bowler for a given over: rotate through the five bowlers, so nobody bowls
 * two overs in a row (a cricket law) and each bowls an equal share.
 */
export function bowlerForOver(bowlingTeam: string, overNumber: number): string {
  const bowlers = bowlersFor(bowlingTeam);
  return bowlers[(overNumber - 1) % bowlers.length]!;
}
