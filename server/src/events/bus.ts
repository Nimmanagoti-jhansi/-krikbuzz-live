import { EventEmitter } from 'node:events';
import type { ChatMessageDto } from '@krikbuzz/shared';
import type { RecordedDelivery } from '../services/ball.service';

/**
 * In-process event bus. The ball producer emits ONE event after each COMMIT;
 * independent consumers subscribe without knowing about each other:
 *   - WebSocket hub      → broadcast the ball
 *   - commentary worker  → queue an AI line (Phase 7)
 *   - prediction scorer  → score the over when it completes (Phase 6)
 *
 * To scale to several server instances, this is the piece that would be
 * replaced by Redis pub/sub (good-to-have G1).
 */
interface BusEvents {
  delivery: [RecordedDelivery];
  /** A chat message passed moderation and was stored. */
  chat: [ChatMessageDto];
}

class TypedBus extends EventEmitter<BusEvents> {}

export const bus = new TypedBus();
// Several subscribers per event (and per test server) are expected.
bus.setMaxListeners(50);

/**
 * Subscribe with error isolation: one failing consumer must never stop the
 * others or crash the ball producer. Returns an unsubscribe function.
 */
export function onDelivery(name: string, handler: (d: RecordedDelivery) => void | Promise<void>): () => void {
  const wrapped = (d: RecordedDelivery) => {
    try {
      const maybe = handler(d);
      if (maybe instanceof Promise) maybe.catch((err: unknown) => console.error(`[bus] ${name} failed:`, err));
    } catch (err) {
      console.error(`[bus] ${name} failed:`, err);
    }
  };
  bus.on('delivery', wrapped);
  return () => bus.off('delivery', wrapped);
}
