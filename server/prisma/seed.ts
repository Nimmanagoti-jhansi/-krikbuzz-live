/**
 * Seeds the data the app needs to exist before anything else runs:
 * - the always-live "demo" match (the simulator plays it forever)
 * - one fan and one admin test login (listed in the README for evaluators)
 *
 * Idempotent: uses upsert, so running it twice changes nothing.
 * Run with: npm run db:seed -w server
 */
import bcrypt from 'bcryptjs';
import { prisma } from '../src/db/prisma';
import { DEMO_MATCH_ID } from '@krikbuzz/shared';

// These are PUBLIC test credentials: the challenge asks for them in the README.
// Override them with env vars if you ever want private ones.
const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL ?? 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'Admin@12345';
const FAN_EMAIL = process.env.SEED_FAN_EMAIL ?? 'fan@krikbuzz.live';
const FAN_PASSWORD = process.env.SEED_FAN_PASSWORD ?? 'Fan@12345';

const BCRYPT_COST = 12;

async function main() {
  // Fictional teams and venue: the app must not invent real players or stats.
  const match = await prisma.match.upsert({
    where: { id: DEMO_MATCH_ID },
    update: {}, // never reset a live match's counters on re-seed
    create: {
      id: DEMO_MATCH_ID,
      title: 'Krikbuzz Demo Series',
      teamA: 'Deccan Falcons',
      teamB: 'Coastal Cyclones',
      venue: 'Riverside Stadium',
      oversPerInnings: 10,
    },
  });
  console.log(`[seed] match "${match.id}": ${match.teamA} vs ${match.teamB}, ${match.oversPerInnings} overs`);

  const users = [
    { email: ADMIN_EMAIL, name: 'Demo Admin', password: ADMIN_PASSWORD, role: 'admin' as const },
    { email: FAN_EMAIL, name: 'Demo Fan', password: FAN_PASSWORD, role: 'fan' as const },
  ];
  for (const u of users) {
    const passwordHash = await bcrypt.hash(u.password, BCRYPT_COST);
    await prisma.user.upsert({
      where: { email: u.email },
      // Keep the role and password in sync with the seed on every run.
      update: { role: u.role, passwordHash, name: u.name },
      create: { email: u.email, name: u.name, passwordHash, role: u.role },
    });
    console.log(`[seed] user ${u.email} (${u.role})`);
  }
}

main()
  .catch((err: unknown) => {
    console.error('[seed] failed:', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
