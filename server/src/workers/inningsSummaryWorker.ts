import { onDelivery } from '../events/bus';
import { generateInningsReport } from '../ai/inningsSummary';
import type { MatchHub } from '../realtime/hub';

export interface InningsSummaryWorkerOptions {
  /** Minimum time between AI-worded summaries (free-tier quota). Others use the template. */
  minAiIntervalMs?: number;
  now?: () => number;
}

/**
 * When an innings ends: build its summary (G2), store it once, push it to fans.
 * Runs off the event bus AFTER the final ball was committed and broadcast, so
 * it never delays the live feed. AI wording is spent only when someone is
 * watching and at most once per `minAiIntervalMs`; every innings still gets a
 * summary with its three computed highlights.
 */
export function startInningsSummaryWorker(hub: MatchHub, opts: InningsSummaryWorkerOptions = {}): () => void {
  const minAiIntervalMs = opts.minAiIntervalMs ?? 30 * 60_000;
  const now = opts.now ?? Date.now;
  let lastAiAt = -Infinity;

  return onDelivery('innings-summary', async ({ ball, inningsEnded }) => {
    if (!inningsEnded) return;
    const useAi = hub.clientCount(ball.matchId) > 0 && now() - lastAiAt >= minAiIntervalMs;
    if (useAi) lastAiAt = now();
    const summary = await generateInningsReport(inningsEnded.innings.id, { useAi });
    hub.publish(ball.matchId, { type: 'innings_summary', summary });
  });
}
