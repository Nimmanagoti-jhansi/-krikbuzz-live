import type { ChatMessageDto } from '@krikbuzz/shared';
import { prisma } from '../db/prisma';
import { HttpError } from '../middleware/errors';
import { moderate, ModerationUnavailableError } from '../ai/moderation';
import { SlidingWindowLimiter } from './rateLimiter';
import { getMatchOrThrow } from './match.service';

/** 5 messages per 10 seconds per user (challenge requirement). */
export const chatLimiter = new SlidingWindowLimiter(5, 10_000);

type Row = { id: string; matchId: string; text: string; createdAt: Date; user: { id: string; name: string } };

function toDto(m: Row): ChatMessageDto {
  return { id: m.id, matchId: m.matchId, user: m.user, text: m.text, createdAt: m.createdAt.toISOString() };
}

/**
 * Order matters:
 *   1. rate limit (cheap; stops spam before it costs an AI call)
 *   2. moderation (blocked → 422; no verdict → 503)
 *   3. persist
 * Only a message that passed all three is stored and returned for broadcast;
 * a rejected message is never written or sent.
 */
export async function postMessage(userId: string, matchId: string, text: string): Promise<ChatMessageDto> {
  await getMatchOrThrow(matchId);

  const limit = chatLimiter.hit(userId);
  if (!limit.allowed) {
    throw new HttpError(429, 'RATE_LIMITED', 'Slow down: at most 5 messages every 10 seconds', {
      retryAfterMs: limit.retryAfterMs,
    });
  }

  let verdict;
  try {
    verdict = await moderate(text);
  } catch (err) {
    if (err instanceof ModerationUnavailableError) {
      console.error('[chat]', err.message);
      throw new HttpError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation is temporarily unavailable, please try again shortly');
    }
    throw err;
  }
  if (!verdict.allowed) {
    throw new HttpError(422, 'MESSAGE_REJECTED', 'Your message was blocked by moderation', {
      category: verdict.category,
      layer: verdict.layer,
    });
  }

  const message = await prisma.chatMessage.create({
    data: { matchId, userId, text },
    select: { id: true, matchId: true, text: true, createdAt: true, user: { select: { id: true, name: true } } },
  });
  return toDto(message);
}

/** Most recent messages, returned oldest-first for display. */
export async function recentMessages(matchId: string, limit = 50): Promise<ChatMessageDto[]> {
  await getMatchOrThrow(matchId);
  const rows = await prisma.chatMessage.findMany({
    where: { matchId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: { id: true, matchId: true, text: true, createdAt: true, user: { select: { id: true, name: true } } },
  });
  return rows.reverse().map(toDto);
}
