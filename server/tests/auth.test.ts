import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import { prisma } from '../src/db/prisma';
import { createMatch, resetDb } from './helpers/db';
import { createAdmin, signupFan } from './helpers/auth';

const app = createApp();

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe('POST /api/auth/signup', () => {
  it('creates a fan and returns {token, user} (contract)', async () => {
    const res = await request(app).post('/api/auth/signup').send({ email: 'New@Fan.dev ', password: 'password123', name: 'New Fan' });
    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({ email: 'new@fan.dev', name: 'New Fan', role: 'fan' });
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it('stores a bcrypt hash, never the password', async () => {
    await request(app).post('/api/auth/signup').send({ email: 'hash@fan.dev', password: 'password123', name: 'H' });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'hash@fan.dev' } });
    expect(user.passwordHash).not.toContain('password123');
    expect(user.passwordHash).toMatch(/^\$2[aby]\$12\$/);
  });

  it('ignores a role sent by the client: signup is always a fan', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'sneaky@fan.dev', password: 'password123', name: 'Sneaky', role: 'admin' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('fan');
  });

  it('rejects a duplicate email with 409', async () => {
    await signupFan(app, 'dup@fan.dev');
    const res = await request(app).post('/api/auth/signup').send({ email: 'dup@fan.dev', password: 'password123', name: 'Dup' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('validates input with 400 and field errors', async () => {
    const res = await request(app).post('/api/auth/signup').send({ email: 'not-an-email', password: 'short', name: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(res.body.error.details)).toEqual(expect.arrayContaining(['email', 'password', 'name']));
  });
});

describe('POST /api/auth/login', () => {
  it('returns {token, user} for valid credentials', async () => {
    await signupFan(app, 'login@fan.dev', 'password123');
    const res = await request(app).post('/api/auth/login').send({ email: 'login@fan.dev', password: 'password123' });
    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({ email: 'login@fan.dev', role: 'fan' });
  });

  it('rejects a wrong password with 401', async () => {
    await signupFan(app, 'wrong@fan.dev', 'password123');
    const res = await request(app).post('/api/auth/login').send({ email: 'wrong@fan.dev', password: 'nope-nope' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('gives an unknown email the same 401 as a wrong password', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'ghost@fan.dev', password: 'password123' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });
});

describe('protected routes', () => {
  it('rejects a request with no token (401)', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
  });

  it('rejects a forged token signed with another secret (401)', async () => {
    const forged = jwt.sign({ sub: 'someone' }, 'not-the-real-secret-not-the-real-secret');
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  it('rejects an unsigned "alg: none" token (401)', async () => {
    const unsigned = jwt.sign({ sub: 'someone' }, '', { algorithm: 'none' });
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${unsigned}`);
    expect(res.status).toBe(401);
  });

  it('accepts a valid token', async () => {
    const { token } = await signupFan(app, 'me@fan.dev');
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('me@fan.dev');
  });

  it('rejects the token of a deleted user (401)', async () => {
    const { token, user } = await signupFan(app, 'gone@fan.dev');
    await prisma.user.delete({ where: { id: user.id } });
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });
});

describe('admin-only: POST /api/matches/:id/simulate', () => {
  it('401 without a token', async () => {
    await createMatch('sim');
    expect((await request(app).post('/api/matches/sim/simulate')).status).toBe(401);
  });

  it('403 for a fan', async () => {
    await createMatch('sim');
    const { token } = await signupFan(app, 'fan@sim.dev');
    const res = await request(app).post('/api/matches/sim/simulate').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('role comes from the database: a fan promoted to admin is allowed at once, with the same token', async () => {
    await createMatch('sim');
    const { token, user } = await signupFan(app, 'promoted@sim.dev');
    await prisma.user.update({ where: { id: user.id }, data: { role: 'admin' } });
    const res = await request(app).post('/api/matches/sim/simulate').set('Authorization', `Bearer ${token}`).send({ balls: 2 });
    expect(res.status).toBe(201);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2]);
  });

  it('201 for an admin; 404 for an unknown match', async () => {
    await createMatch('sim');
    const { token } = await createAdmin(app);
    const ok = await request(app).post('/api/matches/sim/simulate').set('Authorization', `Bearer ${token}`);
    expect(ok.status).toBe(201);
    expect(ok.body.balls).toHaveLength(1);
    const missing = await request(app).post('/api/matches/nope/simulate').set('Authorization', `Bearer ${token}`);
    expect(missing.status).toBe(404);
  });
});
