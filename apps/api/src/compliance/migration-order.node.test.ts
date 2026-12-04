import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Prisma applies migrations in folder-name order. The repo's migrations are timestamped ahead of the calendar (2027-…), so a new
 * migration named with today's real date would sort BEFORE existing ones and apply out of order. prisma/migration-order.txt is the
 * append-only record of creation order; this test fails when the folders and the record disagree or when the record is not sorted.
 */
const prismaDir = resolve(__dirname, "../../prisma");
const migDir = join(prismaDir, "migrations");

const folders = () =>
  readdirSync(migDir)
    .filter((n) => statSync(join(migDir, n)).isDirectory())
    .sort();
const recorded = () =>
  readFileSync(join(prismaDir, "migration-order.txt"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

export function orderProblems(order: string[], dirs: string[]): string[] {
  const problems: string[] = [];
  for (let i = 1; i < order.length; i++) {
    if (order[i] <= order[i - 1]) {
      problems.push(`${order[i]} was added after ${order[i - 1]} but sorts before it: rename it with a later timestamp`);
    }
  }
  const known = new Set(order);
  for (const d of dirs) if (!known.has(d)) problems.push(`${d} is missing from prisma/migration-order.txt (append it at the end)`);
  const present = new Set(dirs);
  for (const o of order) if (!present.has(o)) problems.push(`${o} is recorded but its folder is gone (migrations are never removed)`);
  return problems;
}

describe("migration order", () => {
  it("every migration is recorded, and creation order equals name order", () => {
    assert.deepEqual(orderProblems(recorded(), folders()), []);
  });

  it("flags a new migration dated earlier than the latest one", () => {
    const p = orderProblems(["20270510220000_a", "20261204090000_b"], ["20261204090000_b", "20270510220000_a"]);
    assert.equal(p.length, 1);
    assert.match(p[0], /sorts before it/);
  });

  it("flags an unrecorded folder and a removed one", () => {
    const p = orderProblems(["20270101000000_a"], ["20270102000000_b"]);
    assert.equal(p.length, 2);
  });
});
