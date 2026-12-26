import { bus } from '../events/bus';
import type { DeliveryOutcome } from '../cricket/scoring';
import type { Rng } from '../simulator/outcomes';
import { recordNextDelivery, type RecordedDelivery } from './ball.service';

/**
 * The ONLY way balls are produced (simulator ticks and the admin /simulate
 * endpoint both call this).
 *
 * Calls for the same match are chained one after another, so the order in
 * which balls are announced on the bus is exactly seq order. Without this, two
 * transactions could commit as 41, 42 but their "after commit" code could run
 * as 42, 41.
 */
const chains = new Map<string, Promise<unknown>>();

export function produceBall(matchId: string, opts: { outcome?: DeliveryOutcome; rng?: Rng } = {}): Promise<RecordedDelivery> {
  const previous = chains.get(matchId) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined) // a failed previous ball must not block the next one
    .then(() => recordNextDelivery(matchId, opts))
    .then((delivery) => {
      // Committed. Now, and only now, tell everyone.
      bus.emit('delivery', delivery);
      return delivery;
    });
  chains.set(
    matchId,
    run.catch(() => undefined),
  );
  return run;
}
