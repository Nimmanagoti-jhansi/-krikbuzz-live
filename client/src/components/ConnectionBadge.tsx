import { Wifi, WifiOff, RefreshCw } from 'lucide-react';
import type { ConnectionStatus } from '../hooks/useMatchSocket';

const CONFIG: Record<ConnectionStatus, { label: string; dot: string; text: string }> = {
  connecting: { label: 'Connecting', dot: 'bg-amber-400', text: 'text-amber-300' },
  replaying: { label: 'Catching up', dot: 'bg-sky-400', text: 'text-sky-300' },
  live: { label: 'Live', dot: 'bg-live', text: 'text-emerald-300' },
  reconnecting: { label: 'Reconnecting', dot: 'bg-amber-400', text: 'text-amber-300' },
  offline: { label: 'Offline', dot: 'bg-wicket', text: 'text-rose-300' },
};

/** Shows the realtime connection state; announced to screen readers when it changes. */
export function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  const c = CONFIG[status];
  const Icon = status === 'offline' ? WifiOff : status === 'live' ? Wifi : RefreshCw;
  return (
    <span
      role="status"
      aria-live="polite"
      aria-label={`Connection: ${c.label}`}
      className={`inline-flex items-center gap-1.5 rounded-full border border-line bg-navy-900 px-2.5 py-1 text-xs font-semibold ${c.text}`}
    >
      <span className={`h-2 w-2 rounded-full ${c.dot} ${status === 'live' ? 'animate-live' : ''}`} aria-hidden="true" />
      <Icon className={`h-3.5 w-3.5 ${status === 'reconnecting' || status === 'connecting' ? 'animate-spin' : ''}`} aria-hidden="true" />
      {c.label}
    </span>
  );
}
