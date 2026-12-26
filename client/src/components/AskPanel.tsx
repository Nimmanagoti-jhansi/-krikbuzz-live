import { useState, type FormEvent } from 'react';
import type { AskResponse } from '@krikbuzz/shared';
import { Database, HelpCircle, Sparkles } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { FormMessage } from './StateViews';

const SUGGESTIONS = [
  'Who is the top scorer?',
  'What is the current score?',
  'How many wickets have fallen?',
  'What is the current run rate?',
  'How many runs were scored in the last over?',
  'Who has taken the most wickets?',
];

/** "Ask the match": answers are computed from stored data; the AI only rewords them. */
export function AskPanel({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Array<{ q: string; a: AskResponse }>>([]);
  const [error, setError] = useState<string | null>(null);

  async function ask(q: string) {
    const trimmed = q.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const a = await api.ask(matchId, trimmed);
      setHistory((h) => [{ q: trimmed, a }, ...h].slice(0, 10));
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not get an answer.');
    } finally {
      setBusy(false);
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  return (
    <div className="space-y-3">
      <section className="card p-4" aria-labelledby="ask-heading">
        <h3 id="ask-heading" className="text-sm font-semibold text-white">
          Ask the match
        </h3>
        <p className="mt-1 text-xs text-slate-400">Answers come only from this match's recorded balls. No guesses.</p>
        <form onSubmit={onSubmit} className="mt-3 flex gap-2">
          <label htmlFor="ask-input" className="sr-only">
            Your question
          </label>
          <input
            id="ask-input"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={300}
            placeholder="e.g. Who is the top scorer?"
            className="min-w-0 flex-1 rounded-xl border border-line bg-navy-850 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-live"
          />
          <button type="submit" disabled={busy || !question.trim()} className="rounded-xl bg-live px-4 text-sm font-semibold text-navy-950 hover:bg-emerald-400 disabled:opacity-40">
            {busy ? '…' : 'Ask'}
          </button>
        </form>
        <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Suggested questions">
          {SUGGESTIONS.map((s) => (
            <li key={s}>
              <button onClick={() => void ask(s)} disabled={busy} className="rounded-full border border-line px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-40">
                {s}
              </button>
            </li>
          ))}
        </ul>
        {error && (
          <div className="mt-3">
            <FormMessage kind="error">{error}</FormMessage>
          </div>
        )}
      </section>

      <ol className="space-y-2" aria-live="polite" aria-label="Answers">
        {history.map(({ q, a }, i) => (
          <li key={`${i}-${q}`} className="card p-4">
            <p className="text-xs text-slate-400">{q}</p>
            <p className="mt-1 text-sm text-white">{a.answer}</p>
            <p className="mt-2 inline-flex items-center gap-1 text-[11px] text-slate-500">
              {a.source === 'ai' ? (
                <>
                  <Sparkles className="h-3 w-3 text-violet-300" aria-hidden="true" /> AI-worded, numbers verified from match data
                </>
              ) : a.source === 'template' ? (
                <>
                  <Database className="h-3 w-3 text-sky-300" aria-hidden="true" /> From match data
                </>
              ) : (
                <>
                  <HelpCircle className="h-3 w-3 text-amber-300" aria-hidden="true" /> Not answerable from the data
                </>
              )}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}
