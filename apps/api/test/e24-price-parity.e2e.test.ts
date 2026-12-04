import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootApp, seedDrug, seedTenant, type TestApp } from "./helpers";
import { PriceService } from "../src/modules/catalogue/price.service";
import { SubscriptionService } from "../src/subscription/subscription.service";
import { PrismaSubscriptionStore } from "../src/kernel-adapter/kernel/prisma-store";
import { AuditService } from "../src/audit/audit.service";

/**
 * E24 parity: moving the price book onto @kiorly/commerce-kernel (resolvePrice, planPriceFor) must not change a single price. A seeded history of drug
 * prices (central and branch overrides, many versions, closed and open rows) and of plan prices is resolved at many instants; the answers must equal the
 * golden file recorded on the local implementation (written once with PRICE_PARITY_WRITE=1 before the switch, then only compared).
 */
const GOLDEN = join(__dirname, "fixtures", "e24-price-parity.golden.json");

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const day = (n: number) => new Date(Date.UTC(2025, 0, 1) + n * 86_400_000);

describe("E24 price book parity (drug prices and plan prices resolve to the same numbers)", () => {
  let t: TestApp;
  before(async () => { t = await bootApp(); });
  after(async () => { await t.close(); });

  it("drug prices: central and branch rows over a seeded history, at 40 instants, per branch", async () => {
    const f = await seedTenant(t);
    const prices = t.app.get(PriceService);
    const r = rng(20261204);
    const drugs: string[] = [];
    for (let i = 0; i < 12; i++) drugs.push((await seedDrug(t, f, { brandName: `Parity ${i}` })).id);
    // seedDrug opens each drug at a central 50.00 (from 2000-01-01): part of the history
    // versions in time order (the book is append-only: each scope's new version starts after its newest one)
    for (let v = 0; v < 8; v++) {
      const at = day(v * 30 + Math.floor(r() * 20));
      const items = drugs.flatMap((drugId, i) => {
        const out: Array<{ drugId: string; price: string; branchId?: string | null }> = [];
        if (r() < 0.7) out.push({ drugId, price: (5 + Math.floor(r() * 20000) / 100).toFixed(2) });
        if (i % 3 === 0 && r() < 0.5) out.push({ drugId, price: (5 + Math.floor(r() * 20000) / 100).toFixed(2), branchId: f.branchId });
        if (i % 4 === 1 && r() < 0.4) out.push({ drugId, price: (5 + Math.floor(r() * 20000) / 100).toFixed(2), branchId: f.branch2Id });
        return out;
      });
      await prices.bulkUpdate(f.orgId, f.users.owner.id, at, items);
    }
    const answers: Record<string, Record<string, string | null>> = {};
    for (let q = 0; q < 40; q++) {
      const at = day(q * 7 + 3);
      for (const [label, branch] of [["central", ""], ["branch1", f.branchId], ["branch2", f.branch2Id]] as const) {
        const m = await prices.pricesAt(f.orgId, branch, drugs, at);
        answers[`${at.toISOString().slice(0, 10)}:${label}`] = Object.fromEntries(drugs.map((d, i) => [`d${i}`, m.get(d)?.toFixed(2) ?? null]));
      }
      const one = await prices.priceAt(f.orgId, f.branchId, drugs[0]!, at);
      answers[`${at.toISOString().slice(0, 10)}:priceAt`] = { d0: one?.toFixed(2) ?? null };
    }
    check("drugs", answers);
  });

  it("plan prices: versions per edition, market and interval, at 30 instants (renewal price and the plan screen)", async () => {
    const r = rng(77);
    // PlanPrice is append-only (trigger): a fresh market code per run keeps the segments empty; the answers do not depend on it
    const mk = String.fromCharCode(65 + Math.floor(Math.random() * 26), 65 + Math.floor(Math.random() * 26));
    const segs = [["PRO", mk, "MONTHLY"], ["PRO", mk, "ANNUAL"], ["CHAIN", mk, "MONTHLY"]] as const;
    if (await t.prisma.planPrice.count({ where: { marketCode: mk } })) return; // already used in this database (rare): nothing to compare this run
    for (const [edition, marketCode, interval] of segs) {
      let from = day(Math.floor(r() * 10));
      for (let v = 1; v <= 4; v++) {
        const next = new Date(from.getTime() + (20 + Math.floor(r() * 60)) * 86_400_000);
        await t.prisma.planPrice.create({ data: { edition, marketCode, interval, currency: "EGP", amount: (100 + Math.floor(r() * 90000) / 100).toFixed(2), validFrom: from, validTo: v < 4 ? next : null, priceVersion: v } });
        from = next;
      }
    }
    const store = new PrismaSubscriptionStore(t.prisma, t.app.get(AuditService));
    const svc = t.app.get(SubscriptionService); void svc;
    const answers: Record<string, Record<string, string | null>> = {};
    for (let q = 0; q < 30; q++) {
      const at = day(q * 9 - 5);
      const row: Record<string, string | null> = {};
      for (const [edition, marketCode, interval] of segs) {
        const p = await store.planPrice(edition, marketCode, interval, at);
        row[`${edition}:${interval}`] = p ? `${p.amountMinor} ${p.currency}` : null;
      }
      answers[at.toISOString().slice(0, 10)] = row;
    }
    check("plans", answers);
  });
});

const golden: Record<string, unknown> = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, "utf8")) : {};
function check(key: string, answers: unknown) {
  if (process.env.PRICE_PARITY_WRITE === "1") {
    golden[key] = answers;
    writeFileSync(GOLDEN, JSON.stringify(golden, null, 1) + "\n");
    return;
  }
  assert.ok(golden[key], `no golden answers for ${key}: record them on the local implementation first`);
  assert.deepEqual(answers, golden[key]);
}
