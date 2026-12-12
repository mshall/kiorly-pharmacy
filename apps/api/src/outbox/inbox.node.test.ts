import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { eventInbox } from "@kiorly/engines";
import { InboxService } from "./inbox.service";
import { PrismaService } from "../prisma/prisma.service";

// Runs against a REAL Postgres: set INBOX_TEST_DATABASE_URL (throwaway DB with migrations applied). Skipped otherwise, never silently passed.
const url = process.env.INBOX_TEST_DATABASE_URL;
describe("InboxService (real Postgres)", { skip: url ? false : "INBOX_TEST_DATABASE_URL not set" }, () => {
  let prisma: PrismaService; let inbox: InboxService;
  before(async () => { process.env.DATABASE_URL = url; prisma = new PrismaService(); await prisma.$connect(); await prisma.inboxEvent.deleteMany({}); inbox = new InboxService(prisma); });
  after(async () => { await prisma.$disconnect(); });
  const ev = (id: string) => ({ orgId: "o1", consumer: "c1", eventId: id, eventType: "T", payload: { a: 1 } });
  const retry = { ...eventInbox.defaultRetry(() => 0.5), baseMs: 10 };

  it("applies once; a duplicate is ignored and the effect does not repeat", async () => {
    let effects = 0;
    assert.equal(await inbox.deliver(ev("e1"), async () => { effects++; }, retry), "APPLIED");
    assert.equal(await inbox.deliver(ev("e1"), async () => { effects++; }, retry), "DUPLICATE_IGNORED");
    assert.equal(effects, 1);
  });
  it("concurrent duplicates: effect applied at most once", async () => {
    let effects = 0;
    const r = await Promise.allSettled(Array.from({ length: 10 }, () => inbox.deliver(ev("e2"), async () => { effects++; }, retry)));
    assert.equal(effects, 1, "exactly one effect");
    assert.ok(r.filter((x) => x.status === "fulfilled" && x.value === "APPLIED").length === 1);
  });
  it("failure rolls the effect back, schedules retry, then dead-letters at max attempts; replay revives only DEAD", async () => {
    const t0 = new Date(); let n = 0; const clock = () => new Date(t0.getTime() + n * 1_000_000);
    const fail = async (tx: any) => { await tx.inboxEvent.create({ data: { orgId: "o1", consumer: "side", eventId: "side" + n, eventType: "X", payload: {} } }); throw new Error("boom"); };
    const out: string[] = [];
    for (let i = 0; i < 5; i++) { n = i; out.push(await inbox.deliver(ev("e3"), fail, { ...retry, maxAttempts: 5 }, clock)); }
    assert.deepEqual(out, ["RETRY_SCHEDULED", "RETRY_SCHEDULED", "RETRY_SCHEDULED", "RETRY_SCHEDULED", "DEAD_LETTERED"]);
    assert.equal(await prisma.inboxEvent.count({ where: { consumer: "side" } }), 0, "handler effect rolled back with the transaction");
    n = 9; assert.equal(await inbox.deliver(ev("e3"), async () => {}, retry, clock), "DEAD_LETTERED", "dead stays dead without replay");
    assert.equal(await inbox.replay("o2", "c1", ["e3"]), 0, "other org cannot replay");
    assert.equal(await inbox.replay("o1", "c1", ["e3", "e1"]), 1, "only the DEAD row is reset");
    n = 20; assert.equal(await inbox.deliver(ev("e3"), async () => {}, retry, clock), "APPLIED");
  });
  it("not due before backoff elapses", async () => {
    const t0 = new Date();
    assert.equal(await inbox.deliver(ev("e4"), async () => { throw new Error("x"); }, { ...retry, baseMs: 60000 }, () => t0), "RETRY_SCHEDULED");
    assert.equal(await inbox.deliver(ev("e4"), async () => {}, retry, () => t0), "NOT_DUE");
  });
});
