import { Prisma, type PrismaClient } from "../src/generated/prisma/client";

/**
 * Test helper (W256): forces the PHYSICAL row order of one parent's child rows so a read without ORDER BY provably returns them in a chosen order.
 * Deletes the rows and inserts them again in `wanted` order inside ONE statement (new tuples are appended behind the dead ones; foreign keys are checked at the end of the statement).
 * A no-op UPDATE is not enough (a HOT update keeps the old position). Bounded retry, then a hard failure: the precondition of every test that uses this helper.
 */
const IDENT = /^[A-Za-z][A-Za-z0-9_]*$/;
const ident = (s: string) => { if (!IDENT.test(s)) throw new Error(`bad identifier ${s}`); return Prisma.raw(`"${s}"`); };

/** The ids as an UNORDERED read returns them (the physical order). */
export async function physicalIds(prisma: PrismaClient, table: string, parentCol: string, parentId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM ${ident(table)} WHERE ${ident(parentCol)} = ${parentId}`);
  return rows.map((r) => r.id);
}

export async function forcePhysicalOrder(prisma: PrismaClient, table: string, parentCol: string, parentId: string, wanted: string[]): Promise<void> {
  for (let i = 0; i < 25; i++) {
    const have = await physicalIds(prisma, table, parentCol, parentId);
    if (have.length === wanted.length && have.every((id, k) => id === wanted[k])) return;
    await prisma.$executeRaw(Prisma.sql`WITH m AS (DELETE FROM ${ident(table)} WHERE ${ident(parentCol)} = ${parentId} RETURNING *) INSERT INTO ${ident(table)} SELECT * FROM m ORDER BY array_position(${wanted}::text[], m."id")`);
  }
  throw new Error(`could not force the physical order of ${table} for ${parentId}: ${JSON.stringify(await physicalIds(prisma, table, parentCol, parentId))} vs ${JSON.stringify(wanted)}`);
}

/** Reverses the current physical order of a parent's children (the order an unordered read would return becomes the opposite of the logical one). */
export async function reversePhysicalOrder(prisma: PrismaClient, table: string, parentCol: string, parentId: string, logicalIds: string[]): Promise<void> {
  await forcePhysicalOrder(prisma, table, parentCol, parentId, [...logicalIds].reverse());
}
