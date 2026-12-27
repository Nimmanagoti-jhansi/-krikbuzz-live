/**
 * Shared contracts between server and client.
 * Both sides import these types so the API and WebSocket shapes are defined once.
 */

/** GET /api/health response, fixed by the challenge contract. */
export interface HealthResponse {
  status: 'ok';
}

/** Roles enforced on the server (M1). The client never decides a role. */
export const ROLES = ['fan', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** Prediction buckets fixed by the contract (M4). Order matters: adjacent = next to each other. */
export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;
export type PredictionBucket = (typeof PREDICTION_BUCKETS)[number];

/** The always-live match required by the challenge. */
export const DEMO_MATCH_ID = 'demo';

/** Shape of every error response the API returns. */
export interface ApiError {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

// ---------------------------------------------------------------- auth

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

/** POST /api/auth/signup and /api/auth/login response (contract). */
export interface AuthResponse {
  token: string;
  user: PublicUser;
}

// ---------------------------------------------------------------- balls & scoreboard

export type ExtraType = 'wide' | 'no_ball' | 'bye' | 'leg_bye';

/** One delivery as sent over REST and WebSocket. */
export interface BallDto {
  seq: number;
  matchId: string;
  inningsNumber: number;
  gameNumber: number;
  battingTeam: string;
  bowlingTeam: string;
  overNumber: number; // 1-based over this delivery belongs to
  ballInOver: number; // legal balls completed in this over after the delivery (0-6)
  batter: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;
  extraType: ExtraType | null;
  extraRuns: number;
  totalRuns: number; // runsBat + extraRuns
  isLegal: boolean;
  isWicket: boolean;
  wicketKind: string | null;
  dismissedBatter: string | null;
  /** Innings scoreboard AFTER this delivery. */
  score: {
    runs: number;
    wickets: number;
    legalBalls: number;
    overs: string; // "8.3", never a float
    runRate: number;
    target: number | null;
  };
  /** Short label for the feed: "4", "W", "1wd", "nb+4", "2lb", ".". */
  label: string;
  /** Commentary line if already generated (replay/REST). Live balls get it later via a "commentary" message. */
  commentary: string | null;
  commentarySource: CommentarySource | null;
  createdAt: string;
}

export type CommentarySource = 'ai' | 'fallback';

// ---------------------------------------------------------------- predictions, leaderboard, chat, ask

export interface PredictionDto {
  id: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  createdAt: string;
  /** Filled in once the over has been bowled and scored. */
  result: null | { points: number; actualRuns: number };
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number; // scored predictions
  exact: number; // predictions that earned 10
}

export interface ChatMessageDto {
  id: string;
  matchId: string;
  user: { id: string; name: string };
  text: string;
  createdAt: string;
}

/** POST /api/matches/:id/ask response. "answer" is the contract; the rest helps the UI. */
export interface AskResponse {
  answer: string;
  intent: string;
  source: 'ai' | 'template' | 'refusal';
}

/** The over fans can currently predict (null between innings when no over is open). */
export interface OpenOver {
  innings: number;
  over: number;
}

// ---------------------------------------------------------------- websocket messages

/** Every ball: "type":"ball" with an increasing integer "seq" (contract). */
export interface WsBallMessage extends BallDto {
  type: 'ball';
}

/** Sent first, right after the connection is accepted. */
export interface WsHelloMessage {
  type: 'hello';
  matchId: string;
  since: number;
  highWater: number;
}

/** Sent once all missed balls have been replayed; everything after is live. */
export interface WsReplayCompleteMessage {
  type: 'replay_complete';
  lastSeq: number;
  replayed: number;
}

export interface WsInningsEndMessage {
  type: 'innings_end';
  inningsNumber: number;
  gameNumber: number;
  battingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  result: string | null; // set when the game ends
}

export interface WsErrorMessage {
  type: 'error';
  code: string;
  message: string;
}

/** AI (or fallback) line for a ball, sent when it is ready (never delays the ball). */
export interface WsCommentaryMessage {
  type: 'commentary';
  seq: number;
  text: string;
  source: CommentarySource;
}

export interface WsChatMessage {
  type: 'chat';
  message: ChatMessageDto;
}

/** An over finished and its predictions were scored. */
export interface WsOverScoredMessage {
  type: 'over_scored';
  inningsNumber: number;
  overNumber: number;
  runs: number;
  bucket: PredictionBucket;
  scored: number;
}

export interface WsLeaderboardMessage {
  type: 'leaderboard';
  leaderboard: LeaderboardEntry[];
}

/** AI innings summary (G2), sent a moment after `innings_end`. */
export interface WsInningsSummaryMessage {
  type: 'innings_summary';
  summary: InningsReportDto;
}

export type WsServerMessage =
  | WsBallMessage
  | WsHelloMessage
  | WsReplayCompleteMessage
  | WsInningsEndMessage
  | WsErrorMessage
  | WsCommentaryMessage
  | WsChatMessage
  | WsOverScoredMessage
  | WsLeaderboardMessage
  | WsInningsSummaryMessage;

/**
 * Summary of a finished innings. The three highlights are computed in code
 * from stored balls; `text` is AI-worded only if every number in it appears
 * in those facts (source 'ai'), otherwise a template (source 'fallback').
 */
export interface InningsReportDto {
  inningsNumber: number;
  gameNumber: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  result: string | null;
  text: string;
  highlights: string[]; // exactly 3
  source: CommentarySource;
  createdAt: string;
}

// ---------------------------------------------------------------- matches

export interface InningsSummary {
  number: number;
  gameNumber: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  target: number | null;
  status: 'in_progress' | 'completed';
}

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
}

export interface MatchSummary {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  venue: string;
  oversPerInnings: number;
  status: 'scheduled' | 'live' | 'completed';
  lastSeq: number;
  currentInnings: InningsSummary | null;
  previousInnings: InningsSummary | null; // first innings of the current game, if any
  lastReport: InningsReportDto | null; // AI summary of the most recently finished innings
}

export interface MatchDetail extends MatchSummary {
  batters: BatterLine[]; // current innings
  bowlers: BowlerLine[]; // current innings
  striker: string | null;
  nonStriker: string | null;
  currentBowler: string | null;
  requiredRunRate: number | null;
  /** The over that predictions are open for right now. */
  openOver: OpenOver | null;
}
