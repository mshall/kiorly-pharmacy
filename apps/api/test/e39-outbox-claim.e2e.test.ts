// E39/E46 (Phase 0 estimate-engine test pass): Pharmacy outbox delivery run in parallel delivers each event once (mock Kiorly mode: the mock inbox counts deliveries).
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { OutboxDeliveryService } from "../src/outbox/outbox-delivery.service";
import { bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("E39 Pharmacy outbox: one delivery per event under parallel runs", () => {
  let t: TestApp, f: Fixture;
  before(async () => { process.env.KIORLY_MODE = "mock"; t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); });
  it("4 parallel delivery runs deliver each of 25 events exactly once", async () => {
    const svc = t.app.get(OutboxDeliveryService);
    svc.mockInbox.length = 0;
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) ids.push((await t.prisma.outboxEvent.create({ data: { orgId: f.orgId, type: "StockLevelChanged", aggregateType: "Stock", aggregateId: `e39-${i}`, payload: { i }, status: "PENDING", nextAttemptAt: new Date(Date.now() - 1000) } })).id);
    await Promise.all(Array.from({ length: 4 }, () => svc.deliverDue(50)));
    const counts = ids.map((id) => svc.mockInbox.filter((m) => m.eventId === id).length);
    assert.ok(counts.every((c) => c === 1), `deliveries per event: max ${Math.max(...counts)}, total ${counts.reduce((a, b) => a + b, 0)} for ${ids.length} events`);
    assert.equal(await t.prisma.outboxEvent.count({ where: { id: { in: ids }, status: "SENT" } }), 25);
  });
});
