import request from 'supertest';
import type { Express } from 'express';
import type { AuthResponse } from '@krikbuzz/shared';
import { prisma } from '../../src/db/prisma';

/** Signs up a fan through the real endpoint. */
export async function signupFan(app: Express, email: string, password = 'password123', name = 'Test Fan'): Promise<AuthResponse> {
  const res = await request(app).post('/api/auth/signup').send({ email, password, name });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as AuthResponse;
}

/** Signs up, then promotes to admin directly in the DB (there is no API to become admin). */
export async function createAdmin(app: Express, email = 'admin@test.dev'): Promise<AuthResponse> {
  const auth = await signupFan(app, email, 'password123', 'Test Admin');
  await prisma.user.update({ where: { id: auth.user.id }, data: { role: 'admin' } });
  return { ...auth, user: { ...auth.user, role: 'admin' } };
}
