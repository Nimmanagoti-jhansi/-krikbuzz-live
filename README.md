# Krikbuzz Live

A real-time cricket match centre. An always-live demo match is bowled by a server-side simulator (one ball every 2.5 s, forever). Every fan sees each ball in well under a second over WebSockets, and a fan who loses network catches up on every missed ball, in order, before live ones. Around the live feed: over-by-over predictions with a live leaderboard, moderated fan chat, AI commentary for every ball, and an "Ask the match" assistant that answers only from stored data.

Built solo for **AccioJob India AI Open 2026, Round 2 (Full Stack Developer, Build)**.

| | |
|---|---|
| **Live app** | https://krikbuzz-live-rosy-three.vercel.app |
| **Live API** | https://krikbuzz-live-api-n3lg.onrender.com/api/health |
| **WebSocket** | `wss://krikbuzz-live-api-n3lg.onrender.com/ws?matchId=demo&since=0` |
| **Architecture** | [ARCHITECTURE.md](ARCHITECTURE.md) |

## Test logins

| Role | Email | Password |
|---|---|---|
| Admin | `admin@krikbuzz.live` | `Admin@12345` |
| Fan | `fan@krikbuzz.live` | `Fan@12345` |

These are deliberately public demo accounts (created by `prisma/seed.ts`). Anyone can also sign up; new accounts are always `fan`, and the server never accepts a role from the client.

## Feature status

| Requirement | Status | Where |
|---|---|---|
| **M1** Auth and roles | ✅ Signup, login, bcrypt (cost 12), JWT (HS256, pinned algorithm), Bearer auth. Role is re-read from the database on every request; `/simulate` is admin-only (403 for fans). | `server/src/services/auth.service.ts`, `middleware/auth.ts` |
| **M2** Live feed and scorecard | ✅ Every delivery stored with a per-match `seq` (unique `(matchId, seq)`, allocated under a row lock). Scoreboard: runs, wickets, overs from legal balls only (`51` legal balls → `8.3`), run rate, target, required rate. Wides, no-balls, byes, leg byes, wickets, innings and game transitions. | `server/src/cricket/scoring.ts`, `services/ball.service.ts` |
| **M3** Realtime and reconnect | ✅ Plain WebSocket hub at `/ws`. Reconnect with `since=<last seq>` replays every missed ball in order, then goes live, with no gaps or duplicates (register → high-water mark → replay → flush buffer). Measured on the live link with 50 clients. | `server/src/realtime/hub.ts`, `client/src/hooks/useMatchSocket.ts` |
| **M4** Predictions and leaderboard | ✅ One prediction per fan per over (DB unique constraint), locked as soon as the over's first delivery is bowled, scored after the over (10 exact, 3 adjacent, 0 otherwise) exactly once, leaderboard from persisted scores, pushed live. | `server/src/services/prediction.service.ts`, `workers/predictionScorer.ts` |
| **M5** Fan chat | ✅ Realtime per match, 5 messages per 10 s per user (429), AI moderation blocks abuse with **422**. Rejected messages are never stored or broadcast. If the moderator is down the server returns 503: it fails closed, never posts unmoderated text. | `server/src/services/chat.service.ts`, `ai/moderation.ts` |
| **M6a** AI commentary | ✅ One line for every ball, generated after the ball is committed and broadcast (never blocks the feed). Built from that ball's data only; any number not in the ball data rejects the AI line in favour of a deterministic fallback. | `server/src/ai/commentary.ts`, `workers/commentaryWorker.ts` |
| **M6b** Ask the match | ✅ Classify the question → SQL over stored balls → answer computed in code → LLM may only reword it, and the reworded text must contain exactly the computed numbers. Speculative or unanswerable questions are refused. | `server/src/ai/ask.ts` |
| **M7** Product quality | ✅ Mobile-first (tabs on phones, two columns on desktop), loading, empty and error states everywhere, connection and reconnecting status, ARIA tabs with arrow keys, live regions for score and chat, labelled forms, skip link, visible focus, reduced-motion support. | `client/src/` |
| G1 Redis across 2 instances | ❌ Not built. The in-process event bus is the single seam where Redis pub/sub would go (see ARCHITECTURE.md). |  |
| G2 Innings summary | ✅ When an innings ends, a summary with **3 highlights** (top scorer, best bowling, biggest over) is pushed as `innings_summary` and shown above the feed. Highlights and the draft sentence are computed in code from stored balls; the AI may only reword the draft, and its text is kept only if every number in it (digits **or words**) is in the facts. One row per innings (unique + CHECK for exactly 3 highlights). | `server/src/ai/inningsSummary.ts`, `workers/inningsSummaryWorker.ts` |
| Bonus: PWA, offline scorecard | ✅ Installable (manifest + icons). A service worker caches the app shell; the page saves each fresh scorecard on the device, and with no network shows it with an "offline, saved at" banner, then goes live again with replay. API/WebSocket traffic is never cached. | `client/public/sw.js`, `client/src/lib/offline.ts` |
| Bonus: push, voice | ❌ Not built. |  |

## Results from the live link

`node scripts/live-check.mjs https://krikbuzz-live-api-n3lg.onrender.com 50 30`, run on 26 Dec against the deployed server:

| Check | Result |
|---|---|
| 50 WebSocket clients connected and live | 1.1 s |
| Every client got the same balls, in order, no gaps or duplicates | PASS |
| Fan-out skew (first → last of 50 clients receiving a ball) | p50 9.5 ms, max 205 ms (limit 1000 ms) |
| Ball interval | avg 2500 ms, max 2614 ms (limit 3000 ms) |
| Disconnect, miss 4 balls, reconnect with last seq | Replayed 1523–1526 in order, then live 1527: PASS |

Locally (test suite, 50 clients × 20 balls, commit → client): p50 2.0 ms, p95 5.0 ms, p99 8.0 ms.

## API

Base URL: `https://krikbuzz-live-api-n3lg.onrender.com`. JSON in and out. Errors are always `{"error":{"code","message","details?"}}`.

| Method and path | Auth | Body | Response |
|---|---|---|---|
| `GET /api/health` | – | – | `{"status":"ok"}` |
| `POST /api/auth/signup` | – | `{email,password,name}` | `201 {"token","user"}` (409 if the email exists) |
| `POST /api/auth/login` | – | `{email,password}` | `200 {"token","user"}` (401 on bad credentials) |
| `GET /api/auth/me` | Bearer | – | `{"user"}` |
| `GET /api/matches` | – | – | `{"matches":[...]}` |
| `GET /api/matches/:id` | – | – | `{"match"}` with batting/bowling figures, the open prediction over and `lastReport` (latest innings summary) |
| `GET /api/matches/:id/balls?since=<seq>` | – | – | `{"balls":[...]}` every ball with `seq > since`, ascending (pages of 5000 with `hasMore`/`nextSince`) |
| `POST /api/matches/:id/predictions` | Bearer | `{innings,over,bucket}` bucket `0-5`, `6-10` or `11+` | `201 {"prediction"}`; 409 `OVER_LOCKED` / `ALREADY_PREDICTED` |
| `GET /api/matches/:id/predictions` | Bearer | – | `{"predictions"}` (your own, with results) |
| `GET /api/matches/:id/leaderboard` | – | – | `{"leaderboard":[{rank,userId,name,points,predictions,exact}]}` |
| `POST /api/matches/:id/chat` | Bearer | `{text}` (1–280 chars) | `201 {"message"}`; 422 blocked, 429 rate limited, 503 moderator unavailable |
| `GET /api/matches/:id/chat` | – | – | `{"messages"}` recent history |
| `POST /api/matches/:id/ask` | – | `{question}` | `{"answer","intent","source"}` |
| `POST /api/matches/:id/simulate` | Bearer, **admin** | `{balls?}` 1–30, default 1 | `201 {"balls":[...]}`; 401 without token, 403 for fans |

### WebSocket: `/ws?matchId=<id>&since=<seq>`

Every message is one JSON object with a `type`.

| `type` | When | Fields |
|---|---|---|
| `hello` | First message | `matchId, since, highWater` |
| `ball` | Every delivery, replayed or live | integer `seq` (strictly increasing), batter, bowler, runs, extras, wicket, and the full scoreboard after the ball in `score` |
| `replay_complete` | All missed balls sent; everything after is live | `lastSeq, replayed` |
| `commentary` | AI or fallback line ready for a ball | `seq, text, source` |
| `innings_end` | An innings finished | final score, `result` when the game ends |
| `innings_summary` | Shortly after `innings_end` (G2) | `summary`: score, `result`, `text`, 3 `highlights`, `source` (`ai`/`fallback`) |
| `over_scored` | An over's predictions were scored | `overNumber, runs, bucket` |
| `leaderboard` | After scoring | `leaderboard` |
| `chat` | A message passed moderation | `message` |
| `error` | Bad `matchId`/`since` (then the socket closes with 1008) | `code, message` |

## Tech stack

- **Monorepo:** npm workspaces with `shared/` (TypeScript contracts), `server/`, `client/`.
- **Server:** Node 22+, Express 5, TypeScript, `ws` (plain WebSockets, which is what the graders' clients speak), Prisma 7 with the `pg` driver adapter, PostgreSQL (Neon), Zod, jsonwebtoken, bcryptjs.
- **AI:** Groq through an OpenAI-compatible client (any OpenAI-compatible provider works via `AI_BASE_URL`). Per-task model chains with fallback.
- **Client:** React 19, Vite 8, Tailwind CSS 4, React Router 7, Lucide icons.
- **Tests:** Vitest, Supertest, real WebSocket clients, against a separate Neon `test` branch.
- **Hosting:** Render (API, free tier, Singapore), Vercel (frontend), Neon (Postgres, Singapore).

## Running it locally

Requirements: Node 22+, a Postgres database (a free Neon project is easiest), optionally a Groq API key.

```bash
git clone https://github.com/Nimmanagoti-jhansi/-krikbuzz-live.git
cd -krikbuzz-live
npm install

# 1. Configure the server
cp server/.env.example server/.env
#    - set JWT_SECRET (generate with the command in the file)
#    - set GROQ_API_KEY (optional; without it commentary uses fallback lines,
#      Ask uses template answers, and chat returns 503 because moderation fails closed)
#    - put DATABASE_URL (pooled) and DATABASE_URL_UNPOOLED (direct) either in
#      server/.env or in a root .env.local (that is where `neon init` writes them)

# 2. Create the tables and the demo data
npm run db:deploy -w server
npm run db:seed -w server

# 3. Run
npm run dev:server   # API + WebSocket + simulator on http://localhost:4000
npm run dev:client   # UI on http://localhost:5173
```

### Tests

```bash
# server/.env.test must point at a SEPARATE database (it is truncated between tests):
#   NODE_ENV=test
#   DATABASE_URL=...       DATABASE_URL_UNPOOLED=...       JWT_SECRET=<32+ chars>
npm test               # applies migrations to the test DB, then runs all suites
npm run typecheck
```

The test runner refuses to start if the test database URL equals the development one, and it blanks `GROQ_API_KEY` so tests never spend AI quota (AI paths are tested with stub models).

| Suite | Covers |
|---|---|
| `cricket.scoring` | Overs display, legal balls, extras, run rate, required rate, strike rotation, over transition, bucket scoring |
| `db.constraints` | Unique seq, one prediction per over (5 concurrent inserts → exactly 1), CHECK constraints for cricket rules |
| `auth` | Signup (client-sent role ignored), login, invalid credentials, validation, missing/forged/`alg: none` tokens, deleted users, fan vs admin on `/simulate`, role read from the DB |
| `ball.service`, `simulator` | Seq allocation under concurrency, innings and game transitions, target chase, single simulator via lease |
| `realtime` | 50 concurrent clients, ordering, latency percentiles, per-match isolation, reconnect replay, clients connecting while balls are being produced, repeated disconnect cycles, no gaps or duplicates |
| `predictions` | Locking at over start (including a wide), duplicates, 10/3/0 scoring, idempotent re-scoring, leaderboard ranks |
| `chat` | Valid messages, rate limit, 422 moderation, nothing stored or broadcast on rejection, 503 when the moderator is down |
| `ai` | Commentary grounding and fallback, never blocking ball delivery, Ask intents, grounded rewording, refusals |
| `inningsSummary` | Highlights from a hand-built innings, number words caught by the grounding check, false "all out" rejected, AI down → template, one row under concurrent requests, worker push and AI gating, `lastReport` in the API |
| `health` | Health contract, CORS allow/deny, 404, malformed JSON |

Live-link check (no setup needed): `node scripts/live-check.mjs <api-url> [clients=50] [seconds=30]`.

## Deployment

**Backend (Render):** `render.yaml` is a Blueprint. In Render choose *New → Blueprint*, pick the repo, then set the secret variables in the dashboard: `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `GROQ_API_KEY`, `CORS_ORIGINS` (the Vercel URL plus `http://localhost:5173`), `KEEPALIVE_URL` (`https://<service>.onrender.com/api/health`). `JWT_SECRET` is generated by Render. The start command runs `prisma migrate deploy` before the server, and `/api/health` is the health check.

**Frontend (Vercel):** `vercel.json` at the repo root builds the client from the monorepo (`npm run build -w client`, output `client/dist`) and rewrites all paths to the SPA. The API URL is in `client/.env.production` (a public URL, not a secret). Deploy with the Vercel dashboard or `npx vercel deploy --prod`.

**Secrets** live only in the hosting dashboards and in git-ignored local files (`server/.env`, `server/.env.test`, `.env.local`). None are in the repository or its history.

## Known limitations

- **Free hosting:** Render's free tier sleeps after 15 minutes without inbound HTTP traffic. The server pings its own health URL every 10 minutes (`KEEPALIVE_URL`) to stay awake so the simulator keeps bowling; a Render restart pauses the match for under a minute, and fans then reconnect and replay what they missed.
- **Innings summaries** use the AI only when someone is watching and at most once per 30 minutes (quota); otherwise the computed template text is used. Highlights are always computed.
- **Offline scorecard** shows the copy saved on that device the last time it was online; a device that never opened the app online has nothing to show.
- **AI quota:** the Groq free tier allows about 100 requests per day per model. Commentary spends AI calls only while someone is watching, prioritises wickets and boundaries, and is capped by a token bucket (burst 20, 8 per hour); every other ball gets the deterministic fallback line. Every ball always has a line.
- **Single instance:** the event bus, chat rate limiter and moderation cache are in memory. Two server instances would need Redis (see ARCHITECTURE.md, "Scaling").
- **Storage growth:** about 35,000 balls a day. Fine for the challenge period on Neon's free plan; production would archive old games.
- **`npm audit`** reports high-severity advisories in `mysql2` and `effect`, which are bundled inside the Prisma CLI (dev tooling, never loaded by the running server). The only offered fix is downgrading to Prisma 6.
- `bcryptjs` (pure JS bcrypt) is used instead of native `bcrypt` so installs need no compiler on Windows or Render. Same algorithm and hash format.
- Dev and production share one Neon database branch (the simulator lease guarantees only one process bowls at a time). Tests use a separate branch.
- The frontend on Vercel is deployed from the CLI, not linked to GitHub, so it is redeployed by command after frontend changes.

## AI usage log

I built this with **Claude Code** (Anthropic's coding agent, model Claude Opus) as a pair programmer, working phase by phase and reviewing each piece before it was committed.

| Area | What the AI did | What I did and checked |
|---|---|---|
| Planning | Broke the problem statement into requirements, proposed the monorepo layout, schema and reconnect algorithm | Chose the stack and hosting (free tiers), chose `ws` over Socket.IO because the graders use plain WebSockets |
| Database | Wrote the Prisma schema, migration CHECK constraints and seed | Reviewed constraints against cricket rules, ran migrations and seed on Neon |
| Cricket engine and simulator | Wrote the pure scoring functions, the simulator and the lease | Checked extras and overs rules (`8.3`, wides not counting) against the tests |
| Realtime | Wrote the hub with the register → high-water → replay → flush algorithm and the 50-client tests | Ran the tests locally and against the live link; can explain why no ball is lost or duplicated |
| Predictions, chat, AI | Wrote the services, the moderation policy, the grounding checks and the tests | Tested moderation and commentary against the real Groq API |
| Frontend | Wrote the React components and the socket hook | Tested in the browser against the live API |
| Deployment | Wrote `render.yaml`, `vercel.json` and the live-check script | Created the Neon, Render and Vercel projects and set secrets in the dashboards |
| Debugging | Found and fixed a simulator/test deadlock (stop() now waits for the in-flight tick), a CORS trailing-slash issue | Reported the symptoms, confirmed the fixes |

Inside the product, AI is used only for wording and classification of safety: commentary text, rewording of Ask answers whose numbers are already computed, and chat moderation. It never produces a statistic that is shown to a fan.

## Repository layout

```
shared/src/index.ts           API and WebSocket contracts used by both sides
server/
  prisma/                     schema, migration (with CHECK constraints), seed
  src/config/                 Zod-validated environment
  src/routes, controllers/    HTTP layer
  src/middleware/             auth, validation, errors, rate limits
  src/services/               auth, balls, matches, predictions, chat
  src/cricket/scoring.ts      pure cricket rules (unit tested)
  src/simulator/              always-live match, leader lease
  src/realtime/               WebSocket hub and replay
  src/events/bus.ts           post-commit event bus (the Redis seam)
  src/ai/                     LLM client, commentary, moderation, ask
  src/workers/                commentary queue, prediction scorer
  tests/                      Vitest suites
client/src/
  hooks/useMatchSocket.ts     WebSocket client with replay-aware reconnect
  components/, pages/         UI
scripts/live-check.mjs        50-client live-link test
```
