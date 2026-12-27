# Krikbuzz Live: architecture

## 1. System diagram

```mermaid
flowchart LR
  subgraph Browser["Fan's browser (Vercel, React)"]
    UI[Match page] --- Hook[useMatchSocket<br/>last processed seq]
  end

  subgraph Render["Node.js server (Render, one process)"]
    API[Express REST API<br/>auth · matches · predictions · chat · ask]
    Hub[WebSocket hub /ws<br/>replay + live fan-out]
    Sim[Simulator<br/>1 ball / 2.5 s, leader lease]
    Bus((Event bus<br/>post-commit))
    CW[Commentary worker<br/>queue + token bucket]
    PS[Prediction scorer]
    AI[AI layer<br/>commentary · moderation · ask]
  end

  DB[(PostgreSQL on Neon<br/>users · balls · predictions · chat)]
  LLM[Groq LLM API]

  UI -- HTTPS JSON + Bearer JWT --> API
  Hook <-- WSS JSON --> Hub
  Sim -- "transaction: lock match, seq+1, insert ball" --> DB
  Sim -- after COMMIT --> Bus
  API -- chat (after moderation + insert) --> Bus
  Bus --> Hub
  Bus --> CW
  Bus --> PS
  CW --> AI
  API --> AI
  AI --> LLM
  CW -- store line --> DB
  CW -- commentary msg --> Hub
  PS -- scores in a transaction --> DB
  PS -- leaderboard msg --> Hub
  Hub -- replay reads --> DB
  API --> DB
```

One Node.js process runs the API, the WebSocket hub, the simulator and the background workers. They talk through an in-process **event bus that only ever carries committed data**: the simulator emits a `delivery` event after its transaction commits, chat emits after the message row is inserted. Every consumer (hub, commentary worker, prediction scorer) subscribes to the bus, so nothing slow sits between the database and the fans.

## 2. Data model

```mermaid
erDiagram
  User ||--o{ Prediction : makes
  User ||--o{ ChatMessage : writes
  Match ||--o{ Innings : has
  Match ||--o{ Ball : has
  Innings ||--o{ Ball : contains
  Ball ||--o| Commentary : "has one line"
  Prediction ||--o| PredictionScore : "scored once"
  Match ||--o{ Prediction : for
  Match ||--o{ ChatMessage : in

  User { string id PK; string email UK; string passwordHash; enum role "fan|admin" }
  Match { string id PK "demo"; int lastSeq "seq counter"; int currentInnings; int oversPerInnings; enum status }
  Innings { string id PK; int number "UK with matchId"; int gameNumber; int runs; int wickets; int legalBalls; int target }
  Ball { string id PK; int seq "UK with matchId"; int overNumber; int ballInOver; int runsBat; enum extraType; int extraRuns; bool isLegal; bool isWicket; int inningsRuns "snapshot after ball"; int inningsWickets; int inningsLegalBalls }
  Commentary { string ballId UK; string text; enum source "ai|fallback" }
  Prediction { string id PK; int inningsNumber; int overNumber; string bucket "UK user+match+innings+over" }
  PredictionScore { string predictionId UK; int points "0|3|10"; int actualRuns }
  ChatMessage { string id PK; string text "1-280"; datetime createdAt }
```

Decisions that matter:

- **Sequence numbers.** `Match.lastSeq` is the counter. Recording a ball runs one transaction: `SELECT … FROM "Match" WHERE id = $1 FOR UPDATE`, compute the ball, insert it with `seq = lastSeq + 1`, update the innings totals and `lastSeq`, commit. The row lock serialises writers, and `UNIQUE (matchId, seq)` is the backstop. Seqs are gap-free and strictly increasing per match.
- **Overs are an integer count of legal balls**, never a float: `51` legal balls is displayed as `51 / 6 = 8`, `51 % 6 = 3` → `"8.3"`. Wides and no-balls are not legal balls; byes and leg byes are.
- **Each ball stores the innings score after it** (`inningsRuns`, `inningsWickets`, `inningsLegalBalls`), so a single ball message is enough to draw the scoreboard, and replay never has to recompute history.
- **CHECK constraints encode cricket rules** in the migration: a wide or no-ball can never be marked legal, a wide/no-ball carries at least the 1-run penalty, wickets stay within 0–10, buckets must be `0-5`, `6-10` or `11+`, points must be 0, 3 or 10. Bad data is rejected by the database itself, not just by application code.
- **Innings numbers are absolute** (1–2 are game 1, 3–4 game 2, …) so the demo match loops forever without resetting seqs.

## 3. How a reconnecting fan gets every missed ball

The client keeps the **seq of the last ball it processed**. On reconnect it opens `/ws?matchId=demo&since=<that seq>`. The danger is the moment between reading history from the database and switching to live messages: a ball committed in that window could be lost or sent twice. The hub (`server/src/realtime/hub.ts`) closes that window like this:

```mermaid
sequenceDiagram
  participant C as Client (last seq = 40)
  participant H as Hub
  participant DB as Postgres
  participant S as Simulator

  C->>H: connect ?since=40
  H->>H: 1. register client as REPLAYING (live msgs now buffered)
  H->>DB: 2. read highWater = Match.lastSeq (= 45)
  S-->>H: ball 46 committed → buffered
  H->>DB: 3. SELECT balls WHERE seq > 40 AND seq <= 45 (pages of 500)
  H->>C: hello, then balls 41..45 in order
  H->>C: 4. flush buffer: ball 46 (skip any seq <= lastSent)
  H->>C: replay_complete
  H->>H: 5. mark LIVE (no await between 4 and 5)
  S-->>H: ball 47 committed
  H->>C: ball 47 (live)
```

**Why no ball is lost:** registration happens *before* the high-water mark is read. A ball committed before that read has `seq <= highWater`, so it is in the database query. A ball committed after it is published after registration, so it lands in the buffer. Balls are only published after COMMIT, and `lastSeq` changes in the same transaction as the ball, so every seq up to `highWater` is already readable.

**Why no ball is sent twice:** each client has `lastSentSeq`, and a ball goes out only if `seq > lastSentSeq`. A ball that is both in the database page and in the buffer is sent once. Flushing the buffer and switching to live happen in one synchronous block, so Node's event loop cannot slip a message in between.

The client adds a second guard (it drops any ball with `seq <=` its last processed seq) and reconnects with exponential backoff plus jitter (0.5 s, 1 s, 2 s … capped at 10 s, plus up to 0.5 s random), immediately when the browser comes back online.

This is covered by tests that connect clients *while* balls are being produced and run repeated disconnect cycles, and by `scripts/live-check.mjs` on the live link.

## 4. How the AI is stopped from inventing stats

The rule: **numbers come from code, words may come from the model.**

**Ask the match** (`server/src/ai/ask.ts`) is a four-step pipeline:

1. **Classify** the question with rules (not the LLM) into an intent: current score, wickets, run rate, target, last over, top scorer, top wicket-taker, boundaries, extras, who is batting, a named player, last result, *speculative* ("who will win?") or *unknown*.
2. **Query** the stored balls for that intent with SQL.
3. **Compute** the answer in TypeScript and write a complete factual draft, e.g. *"Vikram Desai is the top scorer in game 25 with 43 runs off 28 balls."*
4. **Reword** (optional): the LLM gets only the draft and is told to rephrase it without adding facts. The result is accepted only if every number in it appears in the draft (`numbersAreGrounded`); otherwise the draft is returned as is.

Speculative and unknown questions, and questions about data that does not exist yet (no balls in the innings, a player who has not batted), are **refused** with an explicit "I can't answer that from the match data". The response carries `source: ai | template | refusal` so the UI can show where the answer came from.

**Commentary** (`server/src/ai/commentary.ts`) gets only that one ball's facts (bowler, batter, runs, extra, wicket, score after the ball). The same number check applies: any number in the AI's line that is not in the ball facts rejects the line, and a deterministic fallback built from the same facts is used instead. Names are fictional squads stored with the match, so there is no real player whose stats the model could "remember".

**Innings summary (G2)** (`server/src/ai/inningsSummary.ts`) follows the same rule. When the last ball of an innings is committed, a worker on the event bus computes the facts from stored balls: top scorer, best bowling (or most economical if nobody took a wicket), the biggest over, boundary counts and the result. From these, code writes the 3 highlight lines and a draft sentence. The AI may reword the draft. Its text is kept only if every number in it is in the facts **and** it does not claim "all out" with fewer than 10 wickets. Otherwise the draft is stored. One `InningsReport` row per innings (unique `inningsId`, CHECK for exactly 3 highlights), pushed as `innings_summary` and returned as `lastReport` on page load.

The number check reads **number words as well as digits** and compares by value (`3.0` = "three"). In testing, a real model wrote "two fours" when the facts said 1 four. That slipped past a digits-only check, so the check was extended, and the fix applies to commentary and Ask too. "a four" / "1 four" (the name of a boundary) is not read as a count.

**Moderation** (`server/src/ai/moderation.ts`) is the one place the AI makes a decision, and it **fails closed**: a fast blocklist (with leetspeak and spacing normalisation) runs first, then a safety model returns a JSON verdict. No verdict, invalid JSON, or provider down means the message is not posted (HTTP 503), never "allowed by default". Abuse returns 422 and is neither stored nor broadcast.

## 5. Never blocking the live feed

The ball path is: transaction commit → event bus → hub `publish()` → serialise once → `ws.send()` to every client in the room. AI is not on that path.

- The commentary worker receives the same `delivery` event, queues it, and later sends a separate `commentary` message keyed by `seq`. A test uses a model that never answers and checks balls still arrive on time.
- Groq's free tier is about 100 requests per model per day, so the worker uses a token bucket (burst 20, refill 8 per hour), spends AI calls only when at least one fan is connected, and prioritises wickets and boundaries. Every other ball gets the deterministic fallback line immediately, so **every ball always has a line**.
- Model calls have a 6 s timeout, per-task fallback model chains, and respect `retry-after` on 429.

## 6. Predictions: locking and scoring exactly once

- **Open over:** the next over that has not started. "Started" means *any* delivery of it has been bowled, including a wide. The server computes this; the client never decides which over is open.
- **Locking:** submitting takes a `FOR SHARE` lock on the match row, which conflicts with the simulator's `FOR UPDATE`. So a prediction and a ball cannot interleave: either the prediction commits before the over's first ball, or it sees that ball and gets `409 OVER_LOCKED`.
- **One per fan per over:** `UNIQUE (userId, matchId, inningsNumber, overNumber)`. Five simultaneous identical requests produce exactly one row (tested).
- **Scoring once:** when an over completes, the scorer inserts `PredictionScore` rows with `createMany … skipDuplicates`, and `predictionId` is unique, so re-running the scorer (two events, a crash and restart, the periodic sweep) can never double-score. Extras count towards the over's runs. Exact bucket 10, adjacent bucket 3, otherwise 0.
- **Leaderboard** is a `SUM` over persisted scores with competition ranking (1, 1, 3), pushed over the WebSocket after each scored over.

## 7. One simulator, always running

- The simulator starts with the server; it does not depend on any browser.
- **Leader lease:** a `SimulatorLease` row is claimed with `INSERT … ON CONFLICT DO UPDATE … WHERE owner = me OR expiresAt < now() RETURNING`. Only the holder bowls; others stay idle and take over if it stops renewing. Postgres advisory locks were rejected because Neon's pooler does not pin a session to one connection.
- Ticks never overlap, and `stop()` waits for the in-flight tick before releasing the lease (this fixed a real deadlock found in testing, and makes redeploys clean).
- The simulator is stateless: striker, non-striker and bowler are derived from the last stored ball, so a restart continues the match exactly where it stopped.

## 8. What breaks first at 100,000 fans, and how to fix it

Current measured state: one process, 50 clients, fan-out skew p50 9.5 ms, max 205 ms on Render's free tier.

| Order | What breaks | Why | Fix |
|---|---|---|---|
| 1 | **Single Node process: sockets and fan-out** | One process holding 100k sockets spends most of its time in `send()` loops and heartbeats, and is one point of failure; the free instance also has little memory | Run N hub instances behind a load balancer. Replace the in-process event bus with **Redis pub/sub** (or NATS): the simulator publishes each committed ball once, every hub instance subscribes and fans out to its own clients. The bus is already the only seam, so hubs need no other changes. |
| 2 | **Reconnect storms hitting Postgres** | A network blip makes thousands reconnect at once, and each replay reads the database | Client jitter already spreads them. Add a **recent-balls ring buffer in Redis** (last few hundred balls per match) so most replays never touch Postgres; serve `/balls?since=` from it; add read replicas for the rest. |
| 3 | **Database connections** | Every API instance has its own pool | Neon's pooled endpoint (already used), small per-instance pools, and caching of hot reads (`GET /matches`, leaderboard) for a second. |
| 4 | **Chat volume** | 100k fans in one room is unreadable and expensive to moderate | Shard chat into rooms, sample or throttle per room, run moderation through a queue with a larger model quota, and move the rate limiter to Redis so it holds across instances. |
| 5 | **AI quota and cost** | Commentary per ball is cheap; Ask per fan is not | Commentary is per ball, not per fan, so it does not grow with fans. Cache Ask answers per `(intent, last seq)`, since thousands ask the same thing about the same ball. |
| 6 | **Leaderboard recomputation** | A `SUM` over all scores after every over | Keep a Redis sorted set updated incrementally by the scorer. |

The data model already supports this: balls are immutable and sequenced, so any instance can replay from any point, and nothing in the realtime path depends on in-memory state that cannot be rebuilt from the database.

## 9. Trade-offs

| Decision | Why | Cost |
|---|---|---|
| Plain `ws` instead of Socket.IO | The graders' test connects plain WebSocket clients to `/ws`; Socket.IO adds its own protocol on top | Reconnect, heartbeat and backoff written by hand (about 150 lines, tested) |
| Score snapshot stored on every ball | One message draws the scoreboard; replay needs no recomputation | A few extra integer columns per ball |
| Row lock on the match for seq | Simple, correct, gap-free seqs | Serialises ball writes per match; fine at one ball every few seconds |
| Lease row instead of advisory lock | Works through Neon's connection pooler | A renewal query every tick |
| Rule-based Ask classifier, not LLM-based | Predictable, testable, cannot be talked into a made-up intent | Only answers the question types it knows; everything else is refused |
| Fail-closed moderation | Never posts unmoderated abuse | Chat is unavailable when the AI provider is down |
| Fallback commentary under quota | Every ball has a line within the free tier | Many lines are templated rather than AI-written |
| One process, in-memory bus and limiter | Simplest correct design for one instance on a free host | Needs Redis to scale out (section 8) |
| Offline scorecard saved by the page (localStorage), not cached API responses in the service worker | The worker never serves stale live data; the page labels the offline copy with its time | A device only has what it saw the last time it was online |
| Free hosting (Render, Neon, Vercel) | No budget | Render can sleep or restart; a self-ping keeps it awake, and clients replay anything missed during a restart |
