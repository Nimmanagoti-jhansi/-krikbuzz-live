import { AiUnavailableError, getLlm } from './llm';

/**
 * Chat moderation in two layers:
 *   1. A local blocklist: instant, free, works even if the AI is down.
 *   2. An AI safety classifier for everything else (insults, threats, hate,
 *      harassment, sexual content, spam), in any language or spelling.
 *
 * FAIL CLOSED: if the AI can't give a verdict, the message is NOT allowed
 * through unmoderated. The caller returns 503 and nothing is stored or sent.
 */

export type ModerationVerdict =
  | { allowed: true }
  | { allowed: false; category: string; reason: string; layer: 'blocklist' | 'ai' };

/** Thrown when no verdict is possible (AI down / out of quota). */
export class ModerationUnavailableError extends Error {
  constructor(cause: string) {
    super(`Moderation unavailable: ${cause}`);
    this.name = 'ModerationUnavailableError';
  }
}

// Common abuse in English and Hinglish. Matched on normalised whole words.
const BLOCKLIST = [
  'fuck', 'fucker', 'fucking', 'motherfucker', 'shit', 'bitch', 'bastard', 'cunt', 'dick', 'asshole', 'slut', 'whore',
  'retard', 'nigger', 'nigga', 'faggot', 'kys', 'killyourself',
  'chutiya', 'chutiye', 'madarchod', 'behenchod', 'bhenchod', 'bhosdike', 'bhosdi', 'gandu', 'randi', 'harami', 'kutta', 'kamina',
  'mc', 'bc',
];
const BLOCKED = new Set(BLOCKLIST);

/** Lowercase, undo common leetspeak, strip accents, collapse repeats ("fuuuck" → "fuck"). */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[@4]/g, 'a')
    .replace(/[3]/g, 'e')
    .replace(/[1!|]/g, 'i')
    .replace(/[0]/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/(.)\1{2,}/g, '$1');
}

export function blocklistHit(text: string): string | null {
  const norm = normalise(text);
  const words = norm.split(/[^a-z]+/).filter(Boolean);
  for (const w of words) if (BLOCKED.has(w)) return w;
  // Catch spaced-out evasions like "f u c k": join runs of SINGLE letters only,
  // so innocent neighbours ("this hit") are never glued into a false match.
  const runs = norm.match(/\b(?:[a-z][^a-z]+){2,}[a-z]\b/g) ?? [];
  for (const run of runs) {
    const joined = run.replace(/[^a-z]/g, '');
    if (BLOCKED.has(joined)) return joined;
  }
  return null;
}

const POLICY = `You moderate a live cricket fan chat. Classify the USER MESSAGE.
VIOLATION (1) if it contains: insults or abuse aimed at a person or group, hate speech or slurs,
threats or encouragement of violence or self-harm, sexual content, harassment, doxxing/personal data,
or spam/scams/advertising. Profanity used to abuse someone is a violation.
SAFE (0): normal fan talk, including strong opinions, banter about teams and players without slurs,
excitement, criticism of play ("terrible shot", "bowler is awful today").
Reply ONLY with JSON: {"violation": 0 or 1, "category": "none|abuse|hate|threat|sexual|harassment|spam|self_harm"}`;

const cache = new Map<string, ModerationVerdict>(); // same text → same verdict, saves quota
const CACHE_MAX = 500;

export async function moderate(text: string): Promise<ModerationVerdict> {
  const hit = blocklistHit(text);
  if (hit) return { allowed: false, category: 'abuse', reason: 'Message contains abusive language', layer: 'blocklist' };

  const key = normalise(text).trim();
  const cached = cache.get(key);
  if (cached) return cached;

  let raw: string;
  try {
    raw = await getLlm().complete('moderation', {
      system: POLICY,
      user: `USER MESSAGE:\n${text}`,
      json: true,
      temperature: 0,
      maxTokens: 300,
    });
  } catch (err) {
    if (err instanceof AiUnavailableError) throw new ModerationUnavailableError(err.message);
    throw err;
  }

  const verdict = parseVerdict(raw);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, verdict);
  return verdict;
}

/** Tolerant parser. Anything we can't read confidently counts as NO verdict (fail closed). */
export function parseVerdict(raw: string): ModerationVerdict {
  let violation: unknown;
  let category: unknown;
  try {
    const json = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { violation?: unknown; category?: unknown };
    violation = json.violation;
    category = json.category;
  } catch {
    throw new ModerationUnavailableError('unreadable moderation response');
  }
  if (violation === 0 || violation === '0' || violation === false) return { allowed: true };
  if (violation === 1 || violation === '1' || violation === true) {
    const cat = typeof category === 'string' && category !== 'none' ? category : 'abuse';
    return { allowed: false, category: cat, reason: 'Message violates the chat rules', layer: 'ai' };
  }
  throw new ModerationUnavailableError('moderation response had no verdict');
}

/** Test hook. */
export function clearModerationCache(): void {
  cache.clear();
}
