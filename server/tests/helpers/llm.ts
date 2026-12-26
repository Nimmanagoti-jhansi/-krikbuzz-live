import { AiUnavailableError, type AiTask, type Llm, type LlmRequest } from '../../src/ai/llm';

/** Scriptable fake LLM: decide the reply per task, or make it fail. Records every call. */
export class StubLlm implements Llm {
  readonly calls: Array<{ task: AiTask; req: LlmRequest }> = [];
  constructor(private readonly reply: (task: AiTask, req: LlmRequest) => string | Error) {}

  available(): boolean {
    return true;
  }

  async complete(task: AiTask, req: LlmRequest): Promise<string> {
    this.calls.push({ task, req });
    const r = this.reply(task, req);
    if (r instanceof Error) throw r;
    return r;
  }
}

/** An LLM that is always down (provider outage / quota exhausted). */
export const downLlm = (): StubLlm => new StubLlm(() => new AiUnavailableError('provider down'));
