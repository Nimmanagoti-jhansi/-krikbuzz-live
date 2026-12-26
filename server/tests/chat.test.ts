import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/db/prisma';
import { setLlm } from '../src/ai/llm';
import { blocklistHit, clearModerationCache, parseVerdict } from '../src/ai/moderation';
import { chatLimiter } from '../src/services/chat.service';
import { createMatch, resetDb } from './helpers/db';
import { signupFan } from './helpers/auth';
import { downLlm, StubLlm } from './helpers/llm';

const app = createApp();
let restoreLlm: () => void;

/** Stub moderator: flags anything containing "idiot" as abuse, everything else safe. */
const moderator = () =>
  new StubLlm((_task, req) => (/idiot/i.test(req.user) ? '{"violation":1,"category":"abuse"}' : '{"violation":0,"category":"none"}'));

beforeEach(async () => {
  await resetDb();
  await createMatch('c');
  chatLimiter.reset();
  clearModerationCache();
  restoreLlm = setLlm(moderator());
});
afterEach(() => restoreLlm());
afterAll(() => prisma.$disconnect());

const send = (token: string, text: string) =>
  request(app).post('/api/matches/c/chat').set('Authorization', `Bearer ${token}`).send({ text });

describe('posting chat', () => {
  it('requires authentication', async () => {
    expect((await request(app).post('/api/matches/c/chat').send({ text: 'hi' })).status).toBe(401);
  });

  it('stores a valid message with user identity and timestamp', async () => {
    const { token, user } = await signupFan(app, 'chat@c.dev');
    const res = await send(token, '  What a game!  ');
    expect(res.status).toBe(201);
    expect(res.body.message).toMatchObject({ text: 'What a game!', user: { id: user.id, name: 'Test Fan' }, matchId: 'c' });
    expect(Date.parse(res.body.message.createdAt)).not.toBeNaN();

    const list = await request(app).get('/api/matches/c/chat');
    expect(list.body.messages.map((m: { text: string }) => m.text)).toEqual(['What a game!']);
  });

  it('rejects empty and over-long messages with 400', async () => {
    const { token } = await signupFan(app, 'chat@c.dev');
    expect((await send(token, '   ')).status).toBe(400);
    expect((await send(token, 'x'.repeat(281))).status).toBe(400);
  });
});

describe('rate limit: 5 messages per 10 seconds', () => {
  it('allows 5 then returns 429', async () => {
    const { token } = await signupFan(app, 'fast@c.dev');
    for (let i = 0; i < 5; i++) expect((await send(token, `msg ${i}`)).status).toBe(201);
    const sixth = await send(token, 'one too many');
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.details.retryAfterMs).toBeGreaterThan(0);
    expect(await prisma.chatMessage.count()).toBe(5);
  });

  it('is per user', async () => {
    const a = await signupFan(app, 'a@c.dev');
    const b = await signupFan(app, 'b@c.dev');
    for (let i = 0; i < 5; i++) await send(a.token, `a ${i}`);
    expect((await send(b.token, 'b is fine')).status).toBe(201);
  });

  it('frees up after the window passes', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) expect(chatLimiter.hit('u', t0 + i).allowed).toBe(true);
    expect(chatLimiter.hit('u', t0 + 9_000).allowed).toBe(false);
    expect(chatLimiter.hit('u', t0 + 10_001).allowed).toBe(true);
  });
});

describe('moderation', () => {
  it('blocks abuse caught by the AI with 422, and does not store it', async () => {
    const { token } = await signupFan(app, 'rude@c.dev');
    const res = await send(token, 'the umpire is an idiot');
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'MESSAGE_REJECTED', details: { category: 'abuse', layer: 'ai' } });
    expect(await prisma.chatMessage.count()).toBe(0);
  });

  it('blocks blocklisted words with 422 without calling the AI', async () => {
    const stub = moderator();
    restoreLlm();
    restoreLlm = setLlm(stub);
    const { token } = await signupFan(app, 'rude@c.dev');
    const res = await send(token, 'you are a f u c k i n g b1tch');
    expect(res.status).toBe(422);
    expect(res.body.error.details.layer).toBe('blocklist');
    expect(stub.calls).toHaveLength(0);
  });

  it('FAILS CLOSED: if the moderator is down, the message is refused (503) and not stored', async () => {
    restoreLlm();
    restoreLlm = setLlm(downLlm());
    const { token } = await signupFan(app, 'ok@c.dev');
    const res = await send(token, 'nice shot');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('MODERATION_UNAVAILABLE');
    expect(await prisma.chatMessage.count()).toBe(0);
  });

  it('treats an unreadable moderator reply as no verdict (fail closed)', () => {
    expect(() => parseVerdict('I think it is fine')).toThrow();
    expect(() => parseVerdict('{"category":"none"}')).toThrow();
    expect(parseVerdict('{"violation": 0}')).toEqual({ allowed: true });
    expect(parseVerdict('```json\n{"violation": 1, "category": "hate"}\n```')).toMatchObject({ allowed: false, category: 'hate' });
  });

  it('the blocklist catches evasions but not innocent words', () => {
    expect(blocklistHit('F*U*C*K')).toBe('fuck'); // symbols between letters are joined
    expect(blocklistHit('fuuuuck')).toBe('fuck');
    expect(blocklistHit('sh1t bowling')).toBe('shit');
    expect(blocklistHit('k y s')).toBe('kys');
    expect(blocklistHit('this hit the stumps')).toBeNull();
    expect(blocklistHit('what a pitch, great match')).toBeNull();
    expect(blocklistHit('Scunthorpe fans are loud')).toBeNull();
  });
});
