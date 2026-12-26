import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ChatMessageDto } from '@krikbuzz/shared';
import { Send } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Empty, ErrorState, FormMessage, Loading } from './StateViews';
import { SignInPrompt } from './SignInPrompt';

/** Match chat: history over REST, new messages over the WebSocket, posting over REST. */
export function ChatPanel({ matchId, live }: { matchId: string; live: ChatMessageDto[] }) {
  const { user } = useAuth();
  const [history, setHistory] = useState<ChatMessageDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    api
      .chat(matchId)
      .then((r) => setHistory(r.messages))
      .catch(() => setLoadError('Could not load chat.'));
  }, [matchId]);

  // History + live, de-duplicated by id (our own message comes back over the socket too).
  const messages = useMemo(() => {
    const seen = new Set<string>();
    return [...(history ?? []), ...live].filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  }, [history, live]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    setError(null);
    try {
      const { message } = await api.sendChat(matchId, trimmed);
      setHistory((h) => [...(h ?? []), message]);
      setText('');
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) setError('Message blocked by moderation. Keep it friendly.');
      else if (err instanceof ApiError && err.status === 429) setError('Slow down: at most 5 messages every 10 seconds.');
      else setError(err instanceof ApiError ? err.message : 'Could not send your message.');
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="card flex h-[28rem] flex-col" aria-label="Fan chat">
      {loadError ? (
        <ErrorState message={loadError} />
      ) : history === null ? (
        <Loading label="Loading chat…" />
      ) : messages.length === 0 ? (
        <div className="flex-1">
          <Empty title="No messages yet" hint="Say hello to the other fans." />
        </div>
      ) : (
        <ol ref={listRef} className="flex-1 space-y-2 overflow-y-auto p-3" aria-live="polite" aria-relevant="additions">
          {messages.map((m) => (
            <li key={m.id} className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${m.user.id === user?.id ? 'ml-auto bg-live/15 text-emerald-50' : 'bg-navy-800 text-slate-100'}`}>
              <p className="flex items-baseline gap-2 text-xs">
                <span className="font-semibold text-slate-300">{m.user.name}</span>
                <time className="text-slate-500" dateTime={m.createdAt}>
                  {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </time>
              </p>
              <p className="mt-0.5 break-words">{m.text}</p>
            </li>
          ))}
        </ol>
      )}

      <div className="border-t border-line p-3">
        {user ? (
          <form onSubmit={send} className="space-y-2">
            {error && <FormMessage kind="error">{error}</FormMessage>}
            <div className="flex gap-2">
              <label htmlFor="chat-input" className="sr-only">
                Message
              </label>
              <input
                id="chat-input"
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={280}
                placeholder="Cheer for your team…"
                className="min-w-0 flex-1 rounded-xl border border-line bg-navy-850 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-live"
              />
              <button type="submit" disabled={sending || !text.trim()} aria-label="Send message" className="rounded-xl bg-live px-3 text-navy-950 hover:bg-emerald-400 disabled:opacity-40">
                <Send className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </form>
        ) : (
          <SignInPrompt action="chat with other fans" />
        )}
      </div>
    </section>
  );
}
