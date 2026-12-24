// F-03 follow-up (V20.2 section 12): the Pharmacy outbox survives a long Kiorly outage. Real Postgres, fake clock (deliverDue takes `now`), injected sender failure.
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OutboxDeliveryService } from "../src/outbox/outbox-delivery.service";
import { OutboxPermanentRefusal } from "../src/outbox/outbox-resilience";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

const H = 3_600_000;
const ENV = ["OUTBOX_DEAD_AFTER_MS", "OUTBOX_BREAKER_THRESHOLD", "OUTBOX_BREAKER_COOLDOWN_MS", "OUTBOX_PARKED_RETRY_MS"];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

describe("F-03 Pharmacy outbox: long outage, ordering, breaker, replay", () => {
  let t: TestApp, f: Fixture, svc: OutboxDeliveryService;
  const mine = new Set<string>();
  const realSend = () => (OutboxDeliveryService.prototype as unknown as { send: (ev: unknown) => Promise<void> }).send;
  let calls: string[] = [];
  let outage: (id: string) => Error | null = () => null;
  before(async () => {
    process.env.KIORLY_MODE = "mock"; t = await bootApp(); f = await seedTenant(t); svc = t.app.get(OutboxDeliveryService);
    // the injected failure only touches this file's rows; any other pending row of the shared test database goes through the real (mock-mode) sender
    (svc as unknown as { send: (ev: { id: string }) => Promise<void> }).send = async function (this: OutboxDeliveryService, ev: { id: string }) {
      if (!mine.has(ev.id)) return realSend().call(this, ev);
      calls.push(ev.id); const err = outage(ev.id); if (err) throw err;
    }.bind(svc);
  });
  afterEach(() => { svc.breaker.reset(); calls = []; outage = () => null; for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]!; } });
  after(async () => { await t.prisma.outboxEvent.deleteMany({ where: { id: { in: [...mine] } } }); await t.close(); });

  /** a PENDING row of one aggregate (an order); occurredAt is the fake clock's start (the horizon anchor) */
  async function row(order: string, at: Date) {
    const r = await t.prisma.outboxEvent.create({ data: { orgId: f.orgId, type: "OrderReady", aggregateType: "PharmacyOrder", aggregateId: order, payload: { order }, dedupeKey: `f03:${randomUUID()}`, target: "KIORLY", status: "PENDING", occurredAt: at } });
    mine.add(r.id); return r.id;
  }
  const get = (id: string) => t.prisma.outboxEvent.findUniqueOrThrow({ where: { id } });
  const down = () => new Error("Kiorly responded 503");

  it("a 6 hour outage kills nothing; after recovery the order's events arrive oldest first, exactly once", async () => {
    const t0 = new Date(Date.now() - 7 * H);
    let up = false; outage = () => (up ? null : down());
    const ids = [await row("o-a", t0), await row("o-a", new Date(t0.getTime() + 1)), await row("o-a", new Date(t0.getTime() + 2))];
    for (let ms = 0; ms <= 6 * H; ms += 30_000) await svc.deliverDue(100, new Date(t0.getTime() + ms));
    const mid = await Promise.all(ids.map(get));
    assert.deepEqual(mid.map((r) => r.status), ["PENDING", "PENDING", "PENDING"], "no event failed for good in 6 h of outage (the old policy: FAILED after about 4 minutes)");
    assert.ok(mid[0]!.attempts > 8, `the head is parked, not dropped (attempts ${mid[0]!.attempts})`);
    assert.equal(mid[1]!.attempts + mid[2]!.attempts, 0, "followers of one order wait behind their head");
    up = true; calls = [];
    for (let i = 0; i < 6; i++) await svc.deliverDue(100, new Date(t0.getTime() + 8 * H + i * 60_000));
    assert.deepEqual((await Promise.all(ids.map(get))).map((r) => r.status), ["SENT", "SENT", "SENT"]);
    assert.deepEqual(calls, ids, "each event delivered exactly once, oldest first");
  });

  it("past the horizon the row is FAILED; an audited replay starts a fresh horizon (the horizon runs from the replay, not from creation)", async () => {
    process.env.OUTBOX_DEAD_AFTER_MS = String(2 * H);
    const t0 = new Date(Date.now() - 4 * H);
    outage = () => down();
    const id = await row("o-b", t0);
    await svc.deliverDue(100, new Date(t0.getTime() + H));
    assert.equal((await get(id)).status, "PENDING", "inside the horizon");
    await svc.deliverDue(100, new Date(t0.getTime() + 3 * H));
    const dead = await get(id); assert.equal(dead.status, "FAILED"); assert.ok(dead.lastError);
    const rep = await t.http.post("/api/v1/ops/outbox/replay").set(auth(f.users.owner.token)).send({ eventIds: [id] });
    assert.equal(rep.status, 201, JSON.stringify(rep.body)); assert.equal(rep.body.reset, 1);
    const re = await get(id); assert.equal(re.status, "PENDING"); assert.ok(re.horizonStartedAt, "replay anchor set");
    await svc.deliverDue(100, new Date());
    assert.equal((await get(id)).status, "PENDING", "a 4 h old row survives a failure after the replay (the old code: fresh attempt budget, same here)");
    const r = await svc.report(f.orgId); assert.ok(r.retrying + r.waiting >= 1); assert.ok(!JSON.stringify(r).includes("payload"));
  });

  it("an open breaker holds the herd: 3 calls not 30; no attempt spent on held rows; one probe after the cooldown; recovery closes it", async () => {
    process.env.OUTBOX_BREAKER_THRESHOLD = "3"; process.env.OUTBOX_BREAKER_COOLDOWN_MS = "30000";
    let up = false; outage = () => (up ? null : down());
    const t0 = new Date(Date.now() - H);
    const ids: string[] = []; for (let i = 0; i < 30; i++) ids.push(await row(`o-c-${i}`, t0));
    const r1 = await svc.deliverDue(100, new Date(t0.getTime() + 1000));
    assert.equal(calls.length, 3); assert.ok((r1.skippedByBreaker ?? 0) >= 27);
    const untouched = (await Promise.all(ids.map(get))).filter((r) => r.attempts === 0).length;
    assert.ok(untouched >= 27, `held rows spent no attempt (${untouched})`);
    await svc.deliverDue(100, new Date(t0.getTime() + 20_000));
    assert.equal(calls.length, 3, "still open inside the cooldown");
    await svc.deliverDue(100, new Date(t0.getTime() + 40_000));
    assert.equal(calls.length, 4, "after the cooldown exactly one probe");
    up = true;
    for (let i = 0; i < 4; i++) await svc.deliverDue(100, new Date(t0.getTime() + 2 * H + i * 60_000));
    assert.equal((await Promise.all(ids.map(get))).filter((r) => r.status === "SENT").length, 30);
    assert.deepEqual((await svc.report(f.orgId)).openBreakers, []);
  });

  it("a permanent refusal (4xx) is FAILED at once, does not open the breaker and unblocks the order's next event", async () => {
    process.env.OUTBOX_BREAKER_THRESHOLD = "2";
    const t0 = new Date(Date.now() - H);
    const a = await row("o-d", t0), b = await row("o-d", new Date(t0.getTime() + 1));
    outage = (id) => (id === a ? new OutboxPermanentRefusal(422, "Kiorly responded 422") : null);
    const r1 = await svc.deliverDue(100, new Date(t0.getTime() + 1000));
    assert.equal((await get(a)).status, "FAILED"); assert.equal(r1.dead, 1);
    assert.deepEqual(calls, [a, b], "the head was attempted first; the follower only after it was settled");
    assert.equal((await get(b)).status, "SENT", "a FAILED head no longer blocks: the follower goes in the same pass");
    assert.deepEqual((await svc.report(f.orgId)).openBreakers, []);
  });

  it("the retry cadence is jittered and parked rows use the slow cadence", async () => {
    process.env.OUTBOX_PARKED_RETRY_MS = "600000"; svc.random = () => 0;
    try {
      const t0 = new Date(Date.now() - H); outage = () => down();
      const id = await row("o-e", t0); await t.prisma.outboxEvent.update({ where: { id }, data: { attempts: 11 } });
      await svc.deliverDue(100, t0);
      const r = await get(id); assert.equal(r.attempts, 12);
      assert.equal(r.nextAttemptAt!.getTime() - t0.getTime(), 300_000, "parked: base 600 s, equal jitter floor 300 s");
    } finally { svc.random = Math.random; }
  });
});
