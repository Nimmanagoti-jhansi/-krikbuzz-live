# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed over WebSockets with reconnect replay, over-by-over predictions with a leaderboard, moderated fan chat, AI commentary and grounded "Ask the match".

> Work in progress. Built for AccioJob India AI Open 2026, Round 2. Full documentation (setup, test logins, feature status, AI usage log) is added as features land; see also `ARCHITECTURE.md` (coming).

## Monorepo layout

| Package | What it is |
|---|---|
| `shared/` | TypeScript contracts used by both server and client |
| `server/` | Express API, WebSocket hub, ball simulator, AI workers |
| `client/` | React + Vite + Tailwind mobile-first web app |

## Quick start (development)

```bash
npm install
cp server/.env.example server/.env
npm run dev:server   # http://localhost:4000/api/health
npm run dev:client   # http://localhost:5173
npm test
```
