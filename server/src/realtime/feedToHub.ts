import { onDelivery } from '../events/bus';
import { toBallDto } from '../services/ballDto';
import { formatOvers } from '../cricket/scoring';
import type { MatchHub } from './hub';

/** Subscribes the hub to committed deliveries. Returns an unsubscribe function. */
export function connectFeedToHub(hub: MatchHub): () => void {
  return onDelivery('websocket-hub', ({ ball, innings, inningsEnded }) => {
    hub.publish(ball.matchId, { type: 'ball', ...toBallDto(ball, innings) });

    if (inningsEnded) {
      const i = inningsEnded.innings;
      hub.publish(ball.matchId, {
        type: 'innings_end',
        inningsNumber: i.number,
        gameNumber: i.gameNumber,
        battingTeam: i.battingTeam,
        runs: i.runs,
        wickets: i.wickets,
        overs: formatOvers(i.legalBalls),
        result: inningsEnded.result,
      });
    }
  });
}
