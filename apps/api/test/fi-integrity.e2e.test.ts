import { randomUUID } from "node:crypto";
// Money and calendar integrity of Pharmacy's Financial Intelligence source: record currency, market business days (including daylight saving) and no row limit. Synthetic data.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { fiDetectors } from "@kiorly/engines";
import { PharmacyFiAdapter } from "../src/modules/intelligence/fi.adapter";
import { ActionsService } from "../src/modules/intelligence/actions.service";
import { auth, bootApp, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("financial intelligence: currency, business days and completeness", () => {
  let t: TestApp;
  before(async () => { t = await bootApp(); });
  after(async () => { await t.close(); });

  let n = 0;
  async function lot(f: Fixture, over: object = {}) {
    const drug = await seedDrug(t, f);
    return t.prisma.stockLot.create({ data: { orgId: f.orgId, branchId: f.branchId, drugId: drug.id, lotNumber: `L${++n}`, expiryDate: new Date("2035-01-01"), status: "AVAILABLE", qtyOnHand: 0, unitCost: 6, ...over } });
  }
  /** Sales of one unit at 10.00, paid in cash at the same instant. */
  async function sell(f: Fixture, l: { id: string; drugId: string }, count: number, at: Date) {
    const ids = Array.from({ length: count }, () => `fi_${f.orgId}_${++n}`);
    await t.prisma.sale.createMany({ data: ids.map((id) => ({ id, orgId: f.orgId, branchId: f.branchId, status: "COMPLETED" as const, idempotencyKey: id, soldBy: "test", soldAt: at, subtotal: 10, total: 10 })) });
    await t.prisma.saleLine.createMany({ data: ids.map((id) => ({ saleId: id, drugId: l.drugId, lotId: l.id, quantity: 1, unitPrice: 10 })) });
    await t.prisma.salePayment.createMany({ data: ids.map((saleId) => ({ saleId, method: "CASH" as const, status: "CAPTURED" as const, amount: 10, paidAt: at })) });
  }
  const center = async (f: Fixture, from: string, to: string, extra = "") => t.http.get(`/api/v1/fi/command-center?from=${from}&to=${to}${extra}`).set(auth(f.users.owner.token));
  const metric = (r: { body: any }, id: string) => r.body.sections.howIsBusiness.find((m: any) => m.id === id);

  it("a Saudi pharmacy's money is in riyals, never relabelled, and an insurer's other currency is left out and declared", async () => {
    const sa = await seedTenant(t, { market: "SA" });
    await sell(sa, await lot(sa), 1, new Date("2026-03-10T09:00:00Z"));
    const r = await center(sa, "2026-03-10", "2026-03-10");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.scope.currency, metric(r, "FI.CASH.COLLECTED").currency, metric(r, "FI.CASH.COLLECTED").valueMinor], ["SAR", "SAR", 1000]);
    const refused = await center(sa, "2026-03-10", "2026-03-10", "&currency=EGP");
    assert.deepEqual([refused.status, refused.body.code], [422, "CURRENCY_UNSUPPORTED"]);

    const eg = await seedTenant(t);
    const payer = await t.prisma.payer.create({ data: { orgId: eg.orgId, code: "USDPAYER", name: "Synthetic payer", currency: "USD" } });
    for (const payerId of [payer.id, null]) await t.prisma.insurerClaim.create({ data: { orgId: eg.orgId, branchId: eg.branchId, insurerName: "Synthetic", memberRef: "M1", amountClaimed: 100, approvedAmount: 100, status: "APPROVED", payerId, createdBy: "test" } });
    const { facts, coverage } = await t.app.get(PharmacyFiAdapter).facts({ orgRef: eg.orgId, currency: "EGP", from: "2026-03-01", to: "2099-12-31" });
    assert.deepEqual(facts.filter((x) => x.sourceType === "InsurerClaim").map((x) => x.currency).sort(), ["EGP", "USD"]);
    assert.deepEqual([coverage.RECEIVABLE_OPEN!.status, coverage.RECEIVABLE_OPEN!.knownBps], ["partial", 5000]);
  });

  it("books money on the market's local day, in winter, summer and across both daylight-saving changes", async () => {
    const f = await seedTenant(t), l = await lot(f);
    await sell(f, l, 1, new Date("2026-01-31T22:30:00Z")); // 00:30 on 1 February
    await sell(f, l, 2, new Date("2026-06-30T21:30:00Z")); // 00:30 on 1 July
    await sell(f, l, 3, new Date("2026-10-29T21:30:00Z")); // still the 29th: that day has 25 hours
    await sell(f, l, 4, new Date("2026-04-23T22:00:00Z")); // 01:00 on the 24th, the first instant of a 23-hour day
    const cash = async (from: string, to: string) => metric(await center(f, from, to), "FI.CASH.COLLECTED").valueMinor;
    assert.deepEqual([await cash("2026-01-31", "2026-01-31"), await cash("2026-02-01", "2026-02-01")], [0, 1000]);
    assert.deepEqual([await cash("2026-06-01", "2026-06-30"), await cash("2026-07-01", "2026-07-31")], [0, 2000]);
    assert.deepEqual([await cash("2026-10-29", "2026-10-29"), await cash("2026-10-30", "2026-10-30")], [3000, 0]);
    assert.deepEqual([await cash("2026-04-23", "2026-04-23"), await cash("2026-04-24", "2026-04-24")], [0, 4000]);
  });

  it("totals more than 5000 sales in full", async () => {
    const f = await seedTenant(t);
    await sell(f, await lot(f), 5201, new Date("2026-05-12T09:00:00Z"));
    const r = await center(f, "2026-05-12", "2026-05-12");
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 500));
    for (const id of ["FI.REV.BOOKED", "FI.CASH.COLLECTED"]) assert.deepEqual([metric(r, id).valueMinor, metric(r, id).completenessBps], [5_201_000, 10_000], id);
  });

  it("the action center detects on every record, not the first 50 or 100", async () => {
    const f = await seedTenant(t);
    const l = await lot(f);
    await t.prisma.stockLot.createMany({ data: Array.from({ length: 130 }, (_, i) => ({ orgId: f.orgId, branchId: f.branchId, drugId: l.drugId, lotNumber: `D${i}`, expiryDate: new Date("2035-01-01"), status: "AVAILABLE" as const, qtyOnHand: 1, unitCost: 6, receivedAt: new Date("2020-01-01") })) });
    const { findings } = await t.app.get(ActionsService).findings(f.orgId, f.branchId);
    assert.equal(findings.filter((x) => (x.ruleId as string) === "DEAD_STOCK").length, 130);
  });

  it("a batch with no recorded cost leaves cost of sales partial, not zero", async () => {
    const f = await seedTenant(t);
    await sell(f, await lot(f), 1, new Date("2026-03-10T09:00:00Z"));
    await sell(f, await lot(f, { unitCost: 0 }), 1, new Date("2026-03-10T09:00:00Z"));
    const { coverage } = await t.app.get(PharmacyFiAdapter).facts({ orgRef: f.orgId, currency: "EGP", from: "2026-03-10", to: "2026-03-10" });
    assert.deepEqual([coverage.DIRECT_COST!.status, coverage.DIRECT_COST!.knownBps], ["partial", 5000]);
  });

  it("simulates from the records, leaves unrecorded drivers to the person, and previews a briefing without sending it", async () => {
    const f = await seedTenant(t);
    const l = await lot(f);
    await sell(f, l, 4, new Date("2026-03-10T09:00:00Z"));
    const run = (assumptions: object) => t.http.post("/api/v1/fi/simulate?from=2026-03-10&to=2026-03-10").set(auth(f.users.owner.token)).send({ change: { type: "PRICE", priceMinor: 1200 }, assumptions });
    const bare = await run({});
    assert.deepEqual([bare.body.status, bare.body.missing], ["UNSUPPORTED", ["capacityUnits", "noShowBps", "fixedCostMinor"]], JSON.stringify(bare.body));
    const r = await run({ capacityUnits: 10, noShowBps: 0, fixedCostMinor: 500 });
    const ahead = await t.http.post("/api/v1/fi/simulate?from=2026-03-10&to=2026-03-10").set(auth(f.users.owner.token)).send({ change: { type: "PRICE", priceMinor: 1200 }, periods: 2 });
    assert.deepEqual(ahead.body.projection.periods.map((p: { month: string }) => p.month), ["2026-03", "2026-04"], JSON.stringify(ahead.body));
    // by hand: 4 x (10.00 - 6.00) - 5.00 = 11.00 now; 4 x (12.00 - 6.00) - 5.00 = 19.00 at the new price
    assert.deepEqual([r.body.status, r.body.baseline.marginMinor, r.body.scenario.marginMinor, r.body.deltaMarginMinor], ["OK", 1100, 1900, 800], JSON.stringify(r.body));
    const b = await t.http.get("/api/v1/fi/briefing?cadence=weekly&locale=ar").set(auth(f.users.owner.token));
    assert.deepEqual([b.status, b.body.delivery, b.body.cadence, b.body.dir], [200, "NOT_SENT", "weekly", "rtl"], JSON.stringify(b.body));
  });

  it("injected problems are found with their evidence and normal activity raises nothing (labelled synthetic set)", async () => {
    const f = await seedTenant(t);
    const at = new Date("2026-03-05T09:00:00Z");
    const l = await lot(f, { qtyOnHand: 100 });
    const receipt = await t.prisma.goodsReceipt.create({ data: { orgId: f.orgId, branchId: f.branchId, receivedBy: "test", receivedAt: at } });
    const line = (drugId: string, prior: number, unit: number) => t.prisma.goodsReceiptLine.create({ data: { receiptId: receipt.id, drugId, lotId: l.id, quantity: 10, unitCost: unit, prevUnitCost: prior } });
    const move = (type: "ADJUSTMENT" | "COUNT_VARIANCE" | "EXPIRY_WRITE_OFF", qtyDelta: number, reasonCode?: string) => t.prisma.stockMovement.create({ data: { orgId: f.orgId, branchId: f.branchId, lotId: l.id, type, qtyDelta, reasonCode, performedBy: "test", occurredAt: at } });
    const rise = await line(l.drugId, 5, 7);
    await line((await seedDrug(t, f)).id, 5, 5.4); // control: below the 10% threshold
    await line((await seedDrug(t, f)).id, 5, 4); // control: cheaper
    const injected = [await move("COUNT_VARIANCE", -3), await move("EXPIRY_WRITE_OFF", -2), await move("ADJUSTMENT", -1, "THEFT")];
    await move("COUNT_VARIANCE", 4); // control: found more than expected
    await move("ADJUSTMENT", -5, "OPENING_CORRECTION"); // control: not a loss
    const input = await t.app.get(PharmacyFiAdapter).detectorInput({ orgRef: f.orgId, currency: "EGP", from: "2026-03-10", to: "2026-03-10" });
    const found = fiDetectors.runDetectors({ orgRef: f.orgId, currency: "EGP", asOf: "2026-03-10" }, input).findings;
    const got = found.map((x) => `${x.ruleId} ${x.evidence[0]!.sourceId} ${x.impact?.amountMinor ?? "-"}`).sort();
    assert.deepEqual(got.map((g) => g.split(" ").slice(0, 2).join(" ")), [`SUPPLIER_PRICE_RISE ${rise.id}`, ...injected.map((m) => `INVENTORY_LOSS ${m.id}`)].sort(), "no miss and no false positive on this set");
    // losses are priced at the batch cost of 6.00
    assert.deepEqual(found.filter((x) => x.ruleId === "INVENTORY_LOSS").map((x) => x.impact!.amountMinor).sort(), [1200, 1800, 600].sort());
  });

  it("the operational command center shows each role only its own work, per branch", async () => {
    const f = await seedTenant(t);
    await lot(f, { qtyOnHand: 5, expiryDate: new Date("2020-01-01T00:00:00Z") });
    const read = async (who: keyof Fixture["users"]) => (await t.http.get(`/api/v1/dashboard/command-center?branchId=${f.branchId}`).set(auth(f.users[who].token)));
    const owner = await read("owner");
    assert.equal(owner.status, 200, JSON.stringify(owner.body));
    const get = (id: string) => owner.body.items.find((i: { id: string }) => i.id === id);
    assert.equal(get("stock.expired").count, 1);
    assert.ok(get("purchasing.late") && get("controlled.discrepancy"));
    const cashier = await read("cashier");
    assert.equal(cashier.status, 200);
    assert.ok(!cashier.body.items.some((i: { id: string }) => i.id === "controlled.discrepancy" || i.id === "purchasing.late"));
  });

  it("a saved command center layout is per person and cannot hide a critical item", async () => {
    const f = await seedTenant(t);
    const path = `/api/v1/dashboard/command-center?branchId=${f.branchId}`;
    const put = (body: object) => t.http.put(`/api/v1/dashboard/command-center/layout?branchId=${f.branchId}`).set(auth(f.users.owner.token)).send(body);
    const read = async (who: keyof Fixture["users"]) => (await t.http.get(path).set(auth(f.users[who].token))).body.items as Array<{ id: string; hidden: boolean }>;
    assert.equal((await put({ hidden: ["stock.expired"] })).body.code, "LAYOUT_INVALID");
    assert.equal((await put({ order: ["rx.queue"], hidden: ["stock.low"] })).status, 200);
    assert.equal((await read("owner"))[0]!.id, "rx.queue");
    assert.equal((await read("owner")).find((i) => i.id === "stock.low")!.hidden, true);
    assert.equal((await read("pharmacist")).find((i) => i.id === "stock.low")!.hidden, false);
    assert.equal((await put({})).status, 200);
    assert.equal((await read("owner"))[0]!.id, "controlled.discrepancy");
  });

  it("losses are write-offs and count shortfalls at batch cost, by reason", async () => {
    const f = await seedTenant(t);
    const l = await lot(f, { qtyOnHand: 100 });
    const move = (type: "ADJUSTMENT" | "COUNT_VARIANCE" | "EXPIRY_WRITE_OFF", qtyDelta: number, reasonCode?: string) => t.prisma.stockMovement.create({ data: { orgId: f.orgId, branchId: f.branchId, lotId: l.id, type, qtyDelta, reasonCode, performedBy: "test", occurredAt: new Date("2026-03-05T09:00:00Z") } });
    await move("EXPIRY_WRITE_OFF", -2);
    await move("COUNT_VARIANCE", -3);
    await move("COUNT_VARIANCE", 4);
    await move("ADJUSTMENT", -5, "OPENING_CORRECTION");
    const r = await t.http.get("/api/v1/intelligence/losses?from=2026-03-01&to=2026-03-31").set(auth(f.users.owner.token));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, "30.00");
    assert.deepEqual(r.body.rows.map((x: { reason: string; units: number }) => [x.reason, x.units]), [["COUNT_LOSS", 3], ["EXPIRED", 2]]);
    assert.equal((await t.http.get("/api/v1/intelligence/losses").set(auth(f.users.cashier.token))).status, 403);
    const cat = await t.http.get("/api/v1/intelligence/profitability?by=category").set(auth(f.users.owner.token));
    assert.equal(cat.status, 200, JSON.stringify(cat.body));
  });

  it("ADR-113 journal: off without a cut-over date, then balanced entries from a real sale; a refund then needs a second person", async () => {
    const f = await seedTenant(t);
    const drug = await seedDrug(t, f);
    await lot(f, { drugId: drug.id, qtyOnHand: 10 });
    const owner = auth(f.users.owner.token);
    assert.equal((await t.http.post("/api/v1/pos/shifts/open").set(owner).send({ branchId: f.branchId, openingFloat: "0" })).status, 201);
    const sold = await t.http.post("/api/v1/pos/sales").set(owner).send({ branchId: f.branchId, idempotencyKey: randomUUID(), lines: [{ drugId: drug.id, quantity: 2 }], payments: [{ method: "CASH", amount: "100.00" }] });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    const month = new Date().toISOString().slice(0, 7);
    const journal = async () => (await t.http.get(`/api/v1/accounting/journal?month=${month}`).set(owner)).body;
    assert.equal((await journal()).status, "NOT_ENABLED");
    const put = (body: object) => t.http.put("/api/v1/fi/settings").set(owner).send(body);
    assert.deepEqual((await put({ thresholds: { supplierRiseBps: 1500 } })).body, { thresholds: { supplierRiseBps: 1500 }, cutover: null });
    assert.equal((await put({ cutover: "2020-01-01" })).body.code, "SETTING_INVALID");
    assert.equal((await put({ cutover: "2099-01-01" })).body.cutover, "2099-01-01");
    assert.equal((await put({ cutover: null })).body.cutover, null);
    await t.prisma.$executeRaw`insert into accounting_cutover(org_id, starts_on, set_by) values (${f.orgId}, ${`${month}-01`}::date, 'test')`;
    const j = await journal();
    assert.equal(j.status, "ENABLED", JSON.stringify(j));
    assert.equal(j.netDebitByAccountMinor.EGP.CASH, 10000);
    assert.equal(j.netDebitByAccountMinor.EGP.PATIENT_RECEIVABLE, 0);
    const voided = await t.http.post(`/api/v1/pos/sales/${sold.body.id}/void`).set(owner).send({ reason: "wrong item" });
    assert.equal(voided.body.code, "APPROVAL_REQUIRED", JSON.stringify(voided.body));
  });
});
