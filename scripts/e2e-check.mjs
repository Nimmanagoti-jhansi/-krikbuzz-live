#!/usr/bin/env node
/**
 * End-to-end check of every feature through the public API and WebSocket.
 *
 *   node scripts/e2e-check.mjs <api-url>
 *
 * Creates one throw-away fan account (random email), then checks:
 * health, auth (signup/login/me/bad password/no token), matches + balls,
 * WebSocket replay, predictions (submit, duplicate, locked over),
 * chat (post, moderation 422, rate limit 429), Ask (answers + refusal),
 * leaderboard, and admin-only /simulate (401 / 403 / 201).
 *
 * Admin credentials default to the public demo admin from prisma/seed.ts;
 * override with ADMIN_EMAIL / ADMIN_PASSWORD.
 */
const base = (process.argv[2] ?? 'http://localhost:4000').replace(/\/$/, '');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'Admin@12345';

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

async function call(method, path, { body, token } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`E2E against ${base}\n`);

// ---- health
const health = await call('GET', '/api/health');
check('GET /api/health returns {"status":"ok"}', health.status === 200 && health.json?.status === 'ok');

// ---- auth
const email = `e2e-${Date.now()}@example.test`;
const password = 'e2e-pass-' + Math.random().toString(36).slice(2, 10);
const signup = await call('POST', '/api/auth/signup', { body: { email, password, name: 'E2E Fan', role: 'admin' } });
check('signup returns 201 {token, user}', signup.status === 201 && !!signup.json?.token && !!signup.json?.user);
check('signup ignores a client-sent role (user is fan)', signup.json?.user?.role === 'fan');
const dup = await call('POST', '/api/auth/signup', { body: { email, password, name: 'E2E Fan' } });
check('duplicate signup returns 409', dup.status === 409);
const login = await call('POST', '/api/auth/login', { body: { email, password } });
check('login returns 200 {token, user}', login.status === 200 && !!login.json?.token);
const fan = login.json?.token;
const bad = await call('POST', '/api/auth/login', { body: { email, password: 'wrong-password' } });
check('wrong password returns 401', bad.status === 401);
const me = await call('GET', '/api/auth/me', { token: fan });
check('GET /api/auth/me with token returns the user', me.status === 200 && me.json?.user?.email === email);
const noTok = await call('POST', '/api/matches/demo/predictions', { body: { innings: 1, over: 1, bucket: '0-5' } });
check('protected route without token returns 401', noTok.status === 401);

// ---- matches and balls
const matches = await call('GET', '/api/matches');
const demo = matches.json?.matches?.find((m) => m.id === 'demo');
check('GET /api/matches includes the live demo match', !!demo && demo.status === 'live', demo ? `lastSeq ${demo.lastSeq}` : '');
const since = Math.max(0, (demo?.lastSeq ?? 0) - 5);
const balls = await call('GET', `/api/matches/demo/balls?since=${since}`);
const seqs = (balls.json?.balls ?? []).map((b) => b.seq);
check(
  `GET /balls?since=${since} returns balls after seq, ascending`,
  seqs.length > 0 && seqs[0] === since + 1 && seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1),
  `${seqs.length} balls`,
);
const b0 = balls.json?.balls?.[0];
check('each ball carries a scoreboard with overs as a string', typeof b0?.score?.overs === 'string' && /^\d+\.[0-5]$/.test(b0.score.overs), b0?.score?.overs);

// ---- WebSocket replay then live
const wsUrl = `${base.replace(/^http/, 'ws')}/ws?matchId=demo&since=${since}`;
const wsTypes = [];
await new Promise((resolve) => {
  const ws = new WebSocket(wsUrl);
  const done = () => {
    ws.close();
    resolve();
  };
  const timer = setTimeout(done, 8000);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    wsTypes.push(msg.type === 'ball' ? msg.seq : msg.type);
    if (msg.type === 'ball' && wsTypes.includes('replay_complete')) {
      clearTimeout(timer);
      done(); // got at least one live ball after replay
    }
  };
  ws.onerror = () => {
    clearTimeout(timer);
    done();
  };
});
const replayed = wsTypes.slice(wsTypes.indexOf('hello') + 1, wsTypes.indexOf('replay_complete'));
const wsSeqs = wsTypes.filter((t) => typeof t === 'number');
check('WebSocket: hello, replay of missed balls, replay_complete, then live', wsTypes[0] === 'hello' && wsTypes.includes('replay_complete') && replayed[0] === since + 1);
check('WebSocket: seqs contiguous, no duplicates', wsSeqs.every((s, i) => i === 0 || s === wsSeqs[i - 1] + 1), `${replayed.length} replayed, ${wsSeqs.length - replayed.length} live`);

// ---- predictions
const detail = await call('GET', '/api/matches/demo');
const open = detail.json?.match?.openOver;
if (open) {
  const p = await call('POST', '/api/matches/demo/predictions', { token: fan, body: { innings: open.innings, over: open.over, bucket: '6-10' } });
  check(`predict over ${open.over} (innings ${open.innings}) returns 201`, p.status === 201, p.json?.error?.code);
  const p2 = await call('POST', '/api/matches/demo/predictions', { token: fan, body: { innings: open.innings, over: open.over, bucket: '0-5' } });
  check('second prediction for the same over returns 409', p2.status === 409, p2.json?.error?.code);
  const past = open.over > 1 ? open.over - 1 : null;
  if (past) {
    const p3 = await call('POST', '/api/matches/demo/predictions', { token: fan, body: { innings: open.innings, over: past, bucket: '0-5' } });
    check(`over ${past} already started is locked (409)`, p3.status === 409, p3.json?.error?.code);
  }
} else {
  console.log('SKIP  predictions: no over open right now (between innings)');
}
const badBucket = await call('POST', '/api/matches/demo/predictions', { token: fan, body: { innings: 1, over: 1, bucket: '7-9' } });
check('invalid bucket returns 400', badBucket.status === 400);
const board = await call('GET', '/api/matches/demo/leaderboard');
check('GET /leaderboard returns a list', board.status === 200 && Array.isArray(board.json?.leaderboard), `${board.json?.leaderboard?.length} fans`);

// ---- chat
const ok1 = await call('POST', '/api/matches/demo/chat', { token: fan, body: { text: 'What a match this is!' } });
check('clean chat message returns 201', ok1.status === 201, ok1.json?.error?.code ?? '');
const abuse = await call('POST', '/api/matches/demo/chat', { token: fan, body: { text: 'you are a f*cking idiot' } });
check('abusive chat message returns 422', abuse.status === 422, abuse.json?.error?.code ?? '');
const history = await call('GET', '/api/matches/demo/chat');
const texts = (history.json?.messages ?? []).map((m) => m.text);
check('blocked message is not stored', !texts.includes('you are a f*cking idiot'));
const burst = [];
for (let i = 0; i < 6; i++) burst.push((await call('POST', '/api/matches/demo/chat', { token: fan, body: { text: 'Six burst ' + i } })).status);
check('rate limit: 5 messages per 10 s, then 429', burst.includes(429), burst.join(','));

// ---- ask
for (const q of ['Who is the top scorer?', 'What is the current score?', 'What is the current run rate?']) {
  const a = await call('POST', '/api/matches/demo/ask', { body: { question: q } });
  check(`ask "${q}" answers from data`, a.status === 200 && typeof a.json?.answer === 'string' && a.json.source !== 'refusal', a.json?.answer?.slice(0, 90));
}
const refuse = await call('POST', '/api/matches/demo/ask', { body: { question: 'Who will win the match?' } });
check('ask "Who will win the match?" is refused', refuse.status === 200 && refuse.json?.source === 'refusal', refuse.json?.answer?.slice(0, 60));

// ---- admin
const simNo = await call('POST', '/api/matches/demo/simulate', { body: {} });
check('simulate without token returns 401', simNo.status === 401);
const simFan = await call('POST', '/api/matches/demo/simulate', { token: fan, body: {} });
check('simulate as fan returns 403', simFan.status === 403);
const admin = await call('POST', '/api/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
if (admin.status === 200) {
  const sim = await call('POST', '/api/matches/demo/simulate', { token: admin.json.token, body: { balls: 1 } });
  check('simulate as admin returns 201 with the new ball', sim.status === 201 && sim.json?.balls?.length === 1);
} else {
  console.log('SKIP  admin simulate: admin login failed (set ADMIN_EMAIL / ADMIN_PASSWORD)');
}

await sleep(100);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
