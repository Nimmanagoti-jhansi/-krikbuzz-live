import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { BallDto, MatchDetail } from '@krikbuzz/shared';
import { DEMO_MATCH_ID } from '@krikbuzz/shared';
import { ListOrdered, MessageCircle, MessagesSquare, Radio, Target, Trophy } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { loadSnapshot, saveSnapshot } from '../lib/offline';
import { useAuth } from '../lib/auth';
import { useMatchSocket } from '../hooks/useMatchSocket';
import { Scoreboard } from '../components/Scoreboard';
import { Crease } from '../components/Crease';
import { BallFeed } from '../components/BallFeed';
import { InningsSummaryCard } from '../components/InningsSummaryCard';
import { PredictionPanel } from '../components/PredictionPanel';
import { Leaderboard } from '../components/Leaderboard';
import { ChatPanel } from '../components/ChatPanel';
import { AskPanel } from '../components/AskPanel';
import { ConnectionBadge } from '../components/ConnectionBadge';
import { Tabs } from '../components/Tabs';
import { ErrorState, FormMessage, Loading } from '../components/StateViews';

/** How many recent balls to load when the page opens (the socket replays them). */
const HISTORY = 36;

export function MatchPage() {
  const { id = DEMO_MATCH_ID } = useParams();
  const { user } = useAuth();
  const [match, setMatch] = useState<MatchDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [since, setSince] = useState<number | null>(null);
  const [tab, setTab] = useState('feed');
  const [sideTab, setSideTab] = useState('predict');
  // PWA: when the first load fails for lack of network, the scorecard saved on this device.
  const [offlineSavedAt, setOfflineSavedAt] = useState<string | null>(null);
  const [snapshotBalls, setSnapshotBalls] = useState<BallDto[]>([]);
  const hasMatch = useRef(false);

  const loadMatch = useCallback(async () => {
    try {
      const { match } = await api.match(id);
      setMatch(match);
      hasMatch.current = true;
      setError(null);
      setOfflineSavedAt(null);
      return match;
    } catch (err) {
      const snapshot = err instanceof ApiError && err.status === 0 ? loadSnapshot(id) : null;
      // Only fall back on the first load: a failed refresh never replaces fresher data on screen.
      if (snapshot && !hasMatch.current) {
        setMatch(snapshot.match);
        hasMatch.current = true;
        setSnapshotBalls(snapshot.balls);
        setOfflineSavedAt(snapshot.savedAt);
        setError(null);
        return snapshot.match;
      }
      setError(err instanceof ApiError && err.status === 404 ? 'This match does not exist.' : 'Could not load the match. Is the server reachable?');
      return null;
    }
  }, [id]);

  // First load: get the match, then start the socket a few balls back so the feed has history.
  useEffect(() => {
    setMatch(null);
    setSince(null);
    hasMatch.current = false;
    void loadMatch().then((m) => m && setSince(Math.max(0, m.lastSeq - HISTORY)));
  }, [loadMatch]);

  const live = useMatchSocket(id, since);
  // Live balls once the socket delivers; until then (offline), the saved ones.
  const balls = live.balls.length > 0 ? live.balls : snapshotBalls;
  const latest = balls.at(-1) ?? null;

  // Keep the offline copy fresh while we have live data.
  useEffect(() => {
    if (match && !offlineSavedAt) saveSnapshot(id, match, live.balls);
  }, [id, match, live.balls, offlineSavedAt]);

  // Batter/bowler figures and the open prediction over come from the REST detail.
  // Refresh it after new balls, at most once every 2 s.
  const lastRefresh = useRef(0);
  useEffect(() => {
    if (!latest) return;
    const wait = Math.max(0, 2000 - (Date.now() - lastRefresh.current));
    const t = setTimeout(() => {
      lastRefresh.current = Date.now();
      void loadMatch();
    }, wait);
    return () => clearTimeout(t);
  }, [latest?.seq, loadMatch]); // eslint-disable-line react-hooks/exhaustive-deps

  const thisOver = useMemo(
    () => (latest ? balls.filter((b) => b.inningsNumber === latest.inningsNumber && b.overNumber === latest.overNumber) : []),
    [balls, latest],
  );

  if (error && !match) return <ErrorState message={error} onRetry={() => void loadMatch().then((m) => m && setSince(Math.max(0, m.lastSeq - HISTORY)))} />;
  if (!match) return <Loading label="Loading match…" className="min-h-[50vh]" />;

  // G2: the live summary if one arrived on this socket, else the latest stored one.
  const report = live.inningsSummary ?? match.lastReport;
  const feed = (
    <div className="space-y-4">
      {report && <InningsSummaryCard report={report} />}
      <BallFeed balls={balls} commentary={live.commentary} inningsEnd={live.inningsEnd} />
    </div>
  );
  const predict = <PredictionPanel matchId={id} openOver={match.openOver} overScored={live.overScored} />;
  const board = <Leaderboard matchId={id} live={live.leaderboard} />;
  const chat = <ChatPanel matchId={id} live={live.chat} />;
  const ask = <AskPanel matchId={id} />;

  return (
    <div className="space-y-4">
      {/* 1. Match header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-300">
            <Radio className="h-3.5 w-3.5 animate-live" aria-hidden="true" />
            {match.status === 'live' ? 'Live' : match.status}
          </p>
          <h1 className="text-xl font-bold text-white sm:text-2xl">
            {match.teamA} <span className="text-slate-500">vs</span> {match.teamB}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <ConnectionBadge status={live.status} />
          {user?.role === 'admin' && <AdminSimulate matchId={id} />}
        </div>
      </header>

      {live.status === 'reconnecting' && (
        <FormMessage kind="info">Connection lost. Reconnecting; you will get every ball you missed, in order.</FormMessage>
      )}
      {offlineSavedAt ? (
        <FormMessage kind="info">
          You are offline. Showing the scorecard saved at{' '}
          {new Date(offlineSavedAt).toLocaleString([], { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}. It goes live again as soon as
          you reconnect, with every missed ball.
        </FormMessage>
      ) : (
        live.status === 'offline' && <FormMessage kind="error">You are offline. The score will catch up as soon as you reconnect.</FormMessage>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-4">
          {/* 2. Live scoreboard  3. Batting and bowling */}
          <Scoreboard match={match} latest={latest} thisOver={thisOver} />
          <Crease match={match} />

          {/* Mobile: everything else in tabs. Desktop: feed here, the rest in the side column. */}
          <div className="lg:hidden">
            <Tabs
              label="Match sections"
              active={tab}
              onChange={setTab}
              tabs={[
                { id: 'feed', label: 'Live', icon: <ListOrdered className="h-4 w-4" aria-hidden="true" />, content: feed },
                { id: 'predict', label: 'Predict', icon: <Target className="h-4 w-4" aria-hidden="true" />, content: predict },
                { id: 'board', label: 'Board', icon: <Trophy className="h-4 w-4" aria-hidden="true" />, content: board },
                { id: 'chat', label: 'Chat', icon: <MessagesSquare className="h-4 w-4" aria-hidden="true" />, content: chat },
                { id: 'ask', label: 'Ask', icon: <MessageCircle className="h-4 w-4" aria-hidden="true" />, content: ask },
              ]}
            />
          </div>
          {/* 4. Ball-by-ball feed (desktop) */}
          <div className="hidden lg:block">{feed}</div>
        </div>

        {/* 5-8. Predictions, leaderboard, chat, ask (desktop) */}
        <aside className="hidden space-y-4 lg:block" aria-label="Fan zone">
          <Tabs
            label="Fan zone"
            active={sideTab}
            onChange={setSideTab}
            tabs={[
              { id: 'predict', label: 'Predict', content: predict },
              { id: 'board', label: 'Board', content: board },
              { id: 'ask', label: 'Ask', content: ask },
            ]}
          />
          {chat}
        </aside>
      </div>
    </div>
  );
}

/** Admin-only control. The server checks the role; the button is just a convenience. */
function AdminSimulate({ matchId }: { matchId: string }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setNote(null);
    try {
      const { balls } = await api.simulate(matchId, 6);
      setNote(`+${balls.length} balls`);
    } catch (err) {
      setNote(err instanceof ApiError ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="flex items-center gap-2">
      <button onClick={run} disabled={busy} className="rounded-full border border-extra/50 px-3 py-1 text-xs font-semibold text-amber-300 hover:bg-extra/10 disabled:opacity-50">
        {busy ? 'Bowling…' : 'Admin: bowl an over'}
      </button>
      {note && (
        <span role="status" className="text-xs text-slate-400">
          {note}
        </span>
      )}
    </span>
  );
}
