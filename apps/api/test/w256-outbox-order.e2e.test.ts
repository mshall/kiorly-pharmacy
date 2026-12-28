import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "../src/generated/prisma/client";
import { bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { createId } from "../src/common/ids";
import { PrismaOutboxStore } from "../src/outbox/prisma-outbox.store";
import { OUTBOX_ORDER } from "./outbox-order";

/** W256 item 3: events of one aggregate that share an occurredAt (two events in one transaction share the database timestamp) are delivered, and must be asserted, in creation order. */
describe("W256: outbox events with the same occurredAt keep their creation order", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); });

  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

  it("reads by (occurredAt, id) give creation order, the delivery sweep releases only the head, and an occurredAt-only read is NOT a total order", async () => {
    const aggregateId = `agg-${createId()}`;
    const at = new Date(Date.now() - 60_000);
    const created = [createId(), createId(), createId()]; // creation order
    const row = (id: string, type: string) => ({ id, orgId: f.orgId, type, aggregateType: "KiorlyOrder", aggregateId, payload: {} as Prisma.InputJsonValue, occurredAt: at, nextAttemptAt: null, target: "KIORLY" });
    // Insert them in the REVERSE of creation order, then rewrite the first-inserted row, so the physical order is not the logical one. Postgres does not define
    // the physical order (pooled connections fill different pages, an update moves a row), so the test never asserts it, only that the reads do not depend on it.
    for (const [i, id] of [...created].reverse().entries()) await t.prisma.outboxEvent.create({ data: row(id, `Type${3 - i}`) });
    await t.prisma.$executeRaw`UPDATE "OutboxEvent" SET "type" = "type" WHERE id = ${created[2]}`;

    assert.deepEqual(ids(await t.prisma.outboxEvent.findMany({ where: { aggregateId }, orderBy: OUTBOX_ORDER })), created, "(occurredAt, id) = creation order");
    // The old assertion shape: occurredAt alone is a three-way tie here, so it leaves the order to the database (why the specs now tie-break by id).
    const byTime = await t.prisma.outboxEvent.findMany({ where: { aggregateId }, orderBy: { occurredAt: "asc" } });
    assert.deepEqual(new Set(byTime.map((e) => e.occurredAt.getTime())), new Set([at.getTime()]), "all three events share one occurredAt: occurredAt alone is not a total order");
    assert.deepEqual(ids(byTime).sort(), [...created].sort(), "an occurredAt-only read returns the same events, in an order the database chooses");

    const due = await new PrismaOutboxStore(t.prisma).findDueOrdered(new Date(), 500);
    assert.deepEqual(ids(due.filter((d) => created.includes(d.id))), [created[0]], "only the head of the aggregate is due; its followers wait behind it");
  });
});
