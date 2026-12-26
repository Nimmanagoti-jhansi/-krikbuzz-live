import { prisma } from '../db/prisma';

/**
 * Leader lease: a row per simulator. A process may bowl only while it holds an
 * unexpired lease. One SQL statement both acquires and renews it:
 *   - no row yet           → INSERT, we own it
 *   - row is ours          → extend expiry
 *   - row expired (owner died without releasing) → take it over
 *   - row owned by someone else and still valid → WHERE fails, no row returned
 * The statement is atomic, so two processes can never both win.
 *
 * Why not pg_advisory_lock? Session-level advisory locks belong to one database
 * connection, and Neon's pooler hands connections between clients, so the lock
 * could silently move or vanish. A lease row works through any pooler.
 */
export async function tryAcquireLease(name: string, ownerId: string, ttlMs: number): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ ownerId: string }[]>`
    INSERT INTO "SimulatorLease" ("name", "ownerId", "expiresAt", "updatedAt")
    VALUES (${name}, ${ownerId}, now() + make_interval(secs => ${ttlMs / 1000}), now())
    ON CONFLICT ("name") DO UPDATE
      SET "ownerId" = EXCLUDED."ownerId", "expiresAt" = EXCLUDED."expiresAt", "updatedAt" = now()
      WHERE "SimulatorLease"."ownerId" = EXCLUDED."ownerId"
         OR "SimulatorLease"."expiresAt" < now()
    RETURNING "ownerId"`;
  return rows.length === 1;
}

/** Give the lease up on shutdown so the next process starts bowling at once. */
export async function releaseLease(name: string, ownerId: string): Promise<void> {
  await prisma.simulatorLease.deleteMany({ where: { name, ownerId } });
}
