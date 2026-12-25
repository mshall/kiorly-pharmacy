// W484 D1 wiring: in production with no Kiorly host configured, none of the remaining call sites resolves a loopback host or sends anything.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { seal } from "./secret-box";
import { ConsentVerifier } from "../platform/adapters/consent.adapter";
import { PassportScanService } from "../modules/customers/passport-scan.service";
import { MarketplaceService } from "../modules/marketplace/marketplace.service";
import { MarketplaceRxRecheck } from "../modules/dispensing/kiorly-rx-recheck.service";
import { OutboxDeliveryService } from "../outbox/outbox-delivery.service";

const KEYS = ["NODE_ENV", "KIORLY_BASE_URL", "KIORLY_API_URL", "KIORLY_MARKETPLACE_BASE_URL", "KIORLY_PASSPORT_BASE_URL", "KIORLY_RX_VERIFY_BASE_URL", "KIORLY_OUTBOX_BASE_URL", "KIORLY_WEBHOOK_URL", "KIORLY_PASSPORT_MODE", "KIORLY_MODE"] as const;
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let fetched = [] as string[];
beforeEach(() => {
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.NODE_ENV = "production";
  fetched = [];
  globalThis.fetch = (async (u: unknown) => { fetched.push(String(u)); throw new Error("network must not be reached"); }) as typeof fetch;
});
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } globalThis.fetch = realFetch; });

const secret = seal("s3cret");
const client = (kiorlyBaseUrl: string | null) => ({ key: "ck_1", webhookSecretEnc: secret, kiorlyBaseUrl, active: true });
const prismaWith = (kiorlyBaseUrl: string | null) => ({ integrationClient: { findFirst: async () => client(kiorlyBaseUrl) }, tenant: { findUniqueOrThrow: async () => ({ id: "o1", externalOrgId: null }) } });

describe("W484 pharmacy call sites without a Kiorly host (production)", () => {
  it("consent adapter: no connection object (no loopback host)", async () => {
    const v = new ConsentVerifier(prismaWith(null) as never) as unknown as { kiorlyConn(o: string): Promise<unknown> };
    assert.equal(await v.kiorlyConn("o1"), null);
    assert.deepEqual(await new ConsentVerifier(prismaWith("https://stored.example") as never).verify(undefined, { patientRef: "p" }).then((r) => r.valid), false);
  });
  it("consent adapter: a stored host is still used", async () => {
    const v = new ConsentVerifier(prismaWith("https://stored.example/") as never) as unknown as { kiorlyConn(o: string): Promise<{ baseUrl: string }> };
    assert.equal((await v.kiorlyConn("o1")).baseUrl, "https://stored.example");
  });
  it("passport scan: conn is null without a host (PASSPORT_NOT_CONNECTED downstream), the stored host and the passport name still work", async () => {
    process.env.KIORLY_PASSPORT_MODE = "real";
    const mk = (h: string | null) => Object.assign(Object.create(PassportScanService.prototype), { prisma: prismaWith(h) }) as unknown as { conn(o: string): Promise<{ baseUrl: string } | null> };
    assert.equal(await mk(null).conn("o1"), null);
    assert.equal((await mk("https://stored.example").conn("o1"))?.baseUrl, "https://stored.example");
    process.env.KIORLY_PASSPORT_BASE_URL = "https://passport.example/";
    assert.equal((await mk(null).conn("o1"))?.baseUrl, "https://passport.example");
  });
  it("rx verify (marketplace service): nothing is sent and the answer is null (stays PENDING)", async () => {
    const svc = Object.assign(Object.create(MarketplaceService.prototype), { prisma: prismaWith(null) }) as unknown as { verifyWithKiorly(o: string, t: string): Promise<unknown> };
    assert.equal(await svc.verifyWithKiorly("o1", "tok"), null);
    assert.deepEqual(fetched, []);
  });
  it("rx recheck: no verdict (fail closed as before) and nothing is sent", async () => {
    const svc = Object.assign(Object.create(MarketplaceRxRecheck.prototype), { prisma: prismaWith(null) }) as unknown as { ask(o: string, t: string): Promise<unknown> };
    assert.equal(await svc.ask("o1", "tok"), null);
    assert.deepEqual(fetched, []);
  });
  it("outbox: real mode without a host throws a typed retryable error before signing or sending; with a host it targets that host", async () => {
    process.env.KIORLY_MODE = "real";
    const svc = Object.assign(Object.create(OutboxDeliveryService.prototype), { prisma: prismaWith(null) }) as unknown as { send(ev: unknown): Promise<void> };
    await assert.rejects(svc.send({ id: "e1", orgId: "o1", type: "T", payload: {}, attempts: 0 }), /KIORLY_NOT_CONFIGURED/);
    assert.deepEqual(fetched, []);
    const withHost = Object.assign(Object.create(OutboxDeliveryService.prototype), { prisma: prismaWith("https://stored.example") }) as unknown as { send(ev: unknown): Promise<void> };
    await assert.rejects(withHost.send({ id: "e1", orgId: "o1", type: "T", payload: {}, attempts: 0 }));
    assert.ok(fetched.length === 1 && String(fetched[0]).startsWith("https://stored.example/"), fetched.join());
  });
});
