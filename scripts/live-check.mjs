#!/usr/bin/env node
/**
 * Live-link check: the same test the evaluators describe.
 *   node scripts/live-check.mjs https://your-api.onrender.com [clients=50] [seconds=30]
 *
 * 1. Opens N WebSocket clients to /ws?matchId=demo&since=<current>.
 * 2. For `seconds`, records every ball each client receives.
 * 3. Verifies every client got the same contiguous seq range, in order, no duplicates.
 * 4. Measures fan-out skew: for each ball, time between the first and the last
 *    client receiving it (all clients are on this machine, so this isolates the
 *    server's fan-out; the requirement is every client within 1 s).
 * 5. Disconnects one client, waits, reconnects with its last seq and checks
 *    the missed balls are replayed in order before live ones.
 *
 * Uses Node's built-in WebSocket (Node 22+), i.e. a plain WebSocket client.
 */
const base = (process.argv[2] ?? 'http://localhost:4000').replace(/\/$/, '');
const CLIENTS = Number(process.argv[3] ?? 50);
const SECONDS = Number(process.argv[4] ?? 30);
const wsBase = base.replace(/^http/, 'ws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function currentSeq() {
  const res = await fetch(`${base}/api/matches`);
  const { matches } = await res.json();
  return matches.find((m) => m.id === 'demo').lastSeq;
}

function open(since) {
  const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${since}`);
  const client = { ws, balls: [], types: [], replayDone: false, opened: false };
  ws.onopen = () => (client.opened = true);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    client.types.push(msg.type === 'ball' ? msg.seq : msg.type);
    if (msg.type === 'ball') client.balls.push({ seq: msg.seq, at: performance.now() });
    if (msg.type === 'replay_complete') client.replayDone = true;
  };
  ws.onerror = () => undefined;
  return client;
}

function contiguous(seqs) {
  return seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1);
}

const health = await (await fetch(`${base}/api/health`)).json();
console.log(`health: ${JSON.stringify(health)}`);

const start = await currentSeq();
console.log(`demo match at seq ${start}; connecting ${CLIENTS} clients...`);
const connectStarted = performance.now();
const clients = Array.from({ length: CLIENTS }, () => open(start));
while (!clients.every((c) => c.replayDone)) {
  if (performance.now() - connectStarted > 30_000) throw new Error('clients did not finish connecting in 30 s');
  await sleep(50);
}
console.log(`all ${CLIENTS} connected and live in ${Math.round(performance.now() - connectStarted)} ms; listening ${SECONDS}s...`);

await sleep(SECONDS * 1000);

// Reconnect test on client 0.
const victim = clients[0];
const lastSeen = victim.balls.at(-1)?.seq ?? start;
victim.ws.close();
await sleep(8000); // miss a few balls
const back = open(lastSeen);
while (!back.replayDone) await sleep(50);
await sleep(4000);

for (const c of clients) c.ws.close();
back.ws.close();

// ---- analysis
const reference = clients[1].balls.map((b) => b.seq);
let allSame = true;
for (const c of clients.slice(1)) {
  const seqs = c.balls.map((b) => b.seq);
  const common = Math.min(seqs.length, reference.length);
  if (!contiguous(seqs) || seqs.slice(0, common).join() !== reference.slice(0, common).join()) allSame = false;
}

const arrivals = new Map(); // seq → [times]
for (const c of clients.slice(1)) for (const b of c.balls) (arrivals.get(b.seq) ?? arrivals.set(b.seq, []).get(b.seq)).push(b.at);
const skews = [...arrivals.values()].filter((t) => t.length === CLIENTS - 1).map((t) => Math.max(...t) - Math.min(...t)).sort((a, b) => a - b);
const pct = (p) => skews[Math.min(skews.length - 1, Math.ceil((p / 100) * skews.length) - 1)]?.toFixed(1);

const intervals = [];
for (let i = 1; i < clients[1].balls.length; i++) intervals.push(clients[1].balls[i].at - clients[1].balls[i - 1].at);

const replayed = back.types.slice(back.types.indexOf('hello') + 1, back.types.indexOf('replay_complete'));
const afterReplay = back.types.slice(back.types.indexOf('replay_complete') + 1).filter((t) => typeof t === 'number');
const backSeqs = back.balls.map((b) => b.seq);

console.log('\n==== RESULTS ====');
console.log(`balls received per client: ${reference.length} (seq ${reference[0]}..${reference.at(-1)})`);
console.log(`every client: same balls, in order, no gaps/duplicates: ${allSame ? 'PASS' : 'FAIL'}`);
console.log(`fan-out skew first→last client per ball (ms): p50=${pct(50)} p95=${pct(95)} max=${skews.at(-1)?.toFixed(1)}  (limit 1000)`);
console.log(`ball interval (ms): avg=${(intervals.reduce((a, b) => a + b, 0) / intervals.length).toFixed(0)} max=${Math.max(...intervals).toFixed(0)}  (limit 3000)`);
console.log(`reconnect from seq ${lastSeen}: replayed ${replayed.length} missed balls [${replayed.join(',')}], then live [${afterReplay.join(',')}]`);
console.log(`reconnect contiguous from ${lastSeen + 1} with no duplicates: ${backSeqs[0] === lastSeen + 1 && contiguous(backSeqs) ? 'PASS' : 'FAIL'}`);
process.exit(0);
