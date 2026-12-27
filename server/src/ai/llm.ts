import { env } from '../config/env';

/**
 * The only module that talks to an LLM provider. Business logic depends on the
 * small `Llm` interface below, never on Groq directly, so:
 *   - tests swap in a stub (setLlm), never spending real quota
 *   - another OpenAI-compatible provider (Gemini, OpenRouter, ...) is a config change
 */

export type AiTask = 'commentary' | 'moderation' | 'ask';

export interface LlmRequest {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  json?: boolean; // ask for a JSON object response
}

export interface Llm {
  /** Returns the model's text, or throws AiUnavailableError. */
  complete(task: AiTask, req: LlmRequest): Promise<string>;
  /** Is any model for this task usable right now (key set, not cooling down)? */
  available(task: AiTask): boolean;
}

/** Provider down, timed out, rate-limited, or no key. Callers must handle it. */
export class AiUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiUnavailableError';
  }
}

/** Removes reasoning blocks some models emit, and surrounding whitespace/quotes. */
export function cleanModelText(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^["'\u201c]+|["'\u201d]+$/g, '')
    .trim();
}

/**
 * OpenAI-compatible chat completions client with a per-task model chain.
 * If a model is rate-limited (429), it "cools down" until the provider's
 * retry-after time and the next model in the chain is tried.
 */
export class OpenAiCompatibleLlm implements Llm {
  private readonly coolingUntil = new Map<string, number>();

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string,
    private readonly models: Record<AiTask, string[]>,
    private readonly timeoutMs: number,
  ) {}

  available(task: AiTask): boolean {
    return !!this.apiKey && this.models[task].some((m) => !this.isCooling(m));
  }

  async complete(task: AiTask, req: LlmRequest): Promise<string> {
    if (!this.apiKey) throw new AiUnavailableError('No AI API key configured');
    const errors: string[] = [];
    for (const model of this.models[task]) {
      if (this.isCooling(model)) {
        errors.push(`${model}: cooling down`);
        continue;
      }
      try {
        return await this.call(model, req);
      } catch (err) {
        errors.push(`${model}: ${(err as Error).message}`);
      }
    }
    throw new AiUnavailableError(`All models failed for ${task}: ${errors.join('; ')}`);
  }

  private isCooling(model: string): boolean {
    return (this.coolingUntil.get(model) ?? 0) > Date.now();
  }

  private async call(model: string, req: LlmRequest): Promise<string> {
    const body: Record<string, unknown> = {
      model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
      temperature: req.temperature ?? 0.3,
      // Reasoning models spend tokens "thinking" before answering, so leave room.
      max_completion_tokens: req.maxTokens ?? 400,
      ...(req.json ? { response_format: { type: 'json_object' } } : {}),
      // Hide reasoning; we only want the final answer.
      ...(model.startsWith('openai/gpt-oss') ? { include_reasoning: false, reasoning_effort: 'low' } : {}),
      ...(model.startsWith('qwen/') ? { reasoning_format: 'hidden' } : {}),
    };

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new Error(`network/timeout: ${(err as Error).message}`);
    }

    if (res.status === 429) {
      // Respect the provider's retry-after; default to 60 s.
      const retryAfterSec = Number(res.headers.get('retry-after')) || 60;
      this.coolingUntil.set(model, Date.now() + retryAfterSec * 1000);
      throw new Error(`rate limited, retry after ${retryAfterSec}s`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string | null } }> };
    const text = cleanModelText(data.choices?.[0]?.message?.content ?? '');
    if (!text) throw new Error('empty response');
    return text;
  }
}

const splitModels = (s: string) =>
  s
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

let current: Llm = new OpenAiCompatibleLlm(
  env.GROQ_API_KEY,
  env.AI_BASE_URL,
  {
    commentary: splitModels(env.AI_MODELS_COMMENTARY),
    moderation: splitModels(env.AI_MODELS_MODERATION),
    ask: splitModels(env.AI_MODELS_ASK),
  },
  env.AI_TIMEOUT_MS,
);

export function getLlm(): Llm {
  return current;
}

/** Test hook: replace the provider. Returns a function that restores the previous one. */
export function setLlm(llm: Llm): () => void {
  const previous = current;
  current = llm;
  return () => {
    current = previous;
  };
}

/**
 * Grounding guardrail: every number in the AI's text must appear in the facts
 * we gave it. If the model "invents" a statistic (a number we never supplied),
 * the output is discarded and the deterministic text is used instead.
 */
export function numbersAreGrounded(output: string, facts: string): boolean {
  const allowed = new Set(numbersIn(facts));
  return numbersIn(output).every((n) => allowed.has(n));
}

const WORD_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};
// "six-run", "nine‑run" (any dash) or the glued "sixrun" still count as numbers.
const WORD_RE = new RegExp(`(?<![a-z])(${Object.keys(WORD_NUMBERS).join('|')})(?=$|[^a-z]|runs?\\b|overs?\\b|balls?\\b|wickets?\\b)`, 'g');

/**
 * Every number a text states, as values: digits ("3.0" and "3" are the same
 * value) and number words ("two fours" states 2). A model that writes numbers
 * as words must not slip past the check. "four"/"six" as the name of a
 * boundary ("hit a four", "1 four") is not a count, so those are only read as
 * numbers when not preceded by "a"/"another"/"the" or a digit.
 */
export function numbersIn(text: string): number[] {
  const lower = text.toLowerCase().replace(/[\u2010-\u2015]/g, '-');
  const digits = (lower.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const words: number[] = [];
  for (const m of lower.matchAll(WORD_RE)) {
    const before = lower.slice(Math.max(0, m.index - 9), m.index);
    // "a four", "another six", "1 four": the name of a boundary, not a count
    // ("a six-run over" is still a count: 6).
    const after = lower.slice(m.index + m[0].length);
    const isCount = /^[-\s]?(runs?|overs?|balls?|wickets?)\b/.test(after);
    if ((m[1] === 'four' || m[1] === 'six') && !isCount && /(\b(a|another|the)|\d)\s+$/.test(before)) continue;
    words.push(WORD_NUMBERS[m[1]!]!);
  }
  return [...digits, ...words];
}
