import type { BallDto, MatchDetail } from '@krikbuzz/shared';

/**
 * Offline scorecard (PWA bonus). Every time the page gets a fresh scorecard
 * it saves a copy on the device; if the network is gone on the next visit,
 * the page shows that copy with the time it was saved, never pretending it
 * is live. The service worker (public/sw.js) only caches the app itself.
 */
export interface ScorecardSnapshot {
  match: MatchDetail;
  balls: BallDto[]; // the most recent balls, for the "this over" strip and feed
  savedAt: string; // ISO time
}

const key = (matchId: string) => `krikbuzz.scorecard.${matchId}`;
const MAX_BALLS = 36;

export function saveSnapshot(matchId: string, match: MatchDetail, balls: BallDto[]): void {
  const snapshot: ScorecardSnapshot = { match, balls: balls.slice(-MAX_BALLS), savedAt: new Date().toISOString() };
  try {
    localStorage.setItem(key(matchId), JSON.stringify(snapshot));
  } catch (err) {
    // Storage full or disabled (private mode): the offline copy is a bonus, not an error for the user.
    console.warn('[pwa] could not save the offline scorecard:', err);
  }
}

export function loadSnapshot(matchId: string): ScorecardSnapshot | null {
  try {
    const raw = localStorage.getItem(key(matchId));
    if (!raw) return null;
    const s = JSON.parse(raw) as ScorecardSnapshot;
    return s.match && Array.isArray(s.balls) && s.savedAt ? s : null;
  } catch (err) {
    console.warn('[pwa] ignoring an unreadable offline scorecard:', err);
    return null;
  }
}

/** Registers the service worker in production builds (dev uses Vite's server). */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err: unknown) => console.warn('[pwa] service worker not registered:', err));
  });
}
