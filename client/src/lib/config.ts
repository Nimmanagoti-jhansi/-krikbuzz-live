/**
 * Where the backend lives. Set VITE_API_URL in Vercel to the Render URL.
 * Locally it defaults to the dev server on port 4000.
 * The WebSocket URL is derived from it (http → ws, https → wss).
 */
export const API_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export const WS_URL = API_URL.replace(/^http/, 'ws');
