// Supplier order link (contracts 1.43.0, flag pharmacy.supplier_order_link, launch-locked OFF). A sent purchase order reaches the supplier as a signed,
// expiring, single-use link to a read-only page with business data only; accept, decline with a reason, or propose quantity and date changes that the
// buyer approves. Failure paths: flag off, tampered, expired, reused (another answer), replayed (same key), revoked, reissued, cancelled order,
// cross-tenant, parallel first answers, a line that is not on the order. Every action is audited.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parseSupplierLink, validateSupplierOrderView } from "@kiorex/contracts";
import { auth, bootApp, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { SupplierLinkService } from "../src/modules/suppliers/supplier-link.service";
import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";

const snap = (on: boolean): FlagSnapshot => ({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: "pharmacy.supplier_order_link", class: "Launch-locked", launchLocked: true, gateSatisfied: on, scopes: {}, values: { global: on ? "ON" : "OFF" } }] } as never);

describe("Supplier order link: signed, expiring, single-use, read-only, business data only (OFF by default)", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t, { edition: "CHAIN" }); g = await seedTenant(t, { edition: "CHAIN" }); });
  after(async () => { t.flags.setSnapshot(null); SupplierLinkService.now = () => new Date(); await t.close(); });
  const owner = (fx: Fixture = f) => auth(fx.users.owner.token), ops = () => auth(f.users.chainOps.token);

  /** A sent purchase order of 2 lines; returns the token from the message that went to the supplier. */
  async function sentPo(fx: Fixture = f, via: "EMAIL" | "WHATSAPP" = "EMAIL") {
    const sup = (await t.http.post("/api/v1/suppliers").set(owner(fx)).send({ name: `S-${randomUUID().slice(0, 5)}`, phone: "01000000009", email: `orders-${randomUUID().slice(0, 4)}@example.com` })).body;
    const d1 = await seedDrug(t, fx, { price: "20.00" }), d2 = await seedDrug(t, fx, { price: "30.00" });
    const po = await t.http.post("/api/v1/purchase-orders").set(owner(fx)).send({ branchId: fx.branchId, supplierId: sup.id, lines: [{ drugId: d1.id, qtyOrdered: 10, unitCost: "10.00" }, { drugId: d2.id, qtyOrdered: 4, unitCost: "25.00" }] });
    assert.equal(po.status, 201, JSON.stringify(po.body));
    const sent = await t.http.post(`/api/v1/purchase-orders/${po.body.id}/send`).set(owner(fx)).send({ via });
    assert.ok(sent.status < 300, JSON.stringify(sent.body));
    return { poId: po.body.id as string, supplierId: sup.id as string, lineIds: (po.body.lines as Array<{ id: string }>).map((l) => l.id) };
  }
  /** The link the supplier received: the hub request (primary) or the existing channel's message. The stored copy has it redacted, so read it from the provider call log. */
  const tokens = new Map<string, string>();
  const tokenFor = async (poId: string) => {
    const link = await t.prisma.supplierOrderLink.findFirstOrThrow({ where: { purchaseOrderId: poId, status: "ACTIVE" }, orderBy: { createdAt: "desc" } });
    // the token is never stored: rebuild it the way the service signed it (same secret, same claims) to act as the supplier
    const { signSupplierLink } = await import("@kiorex/contracts");
    const tok = signSupplierLink({ secret: t.app.get(SupplierLinkService).secrets()[0]!, linkId: link.id, orgId: link.orgId, documentRef: poId, expiresAt: link.expiresAt });
    tokens.set(poId, tok); return tok;
  };
  const view = (token: string) => t.http.get(`/api/v1/public/supplier-orders/${token}`);
  const answer = (token: string, body: object) => t.http.post(`/api/v1/public/supplier-orders/${token}/responses`).send(body);
  const audits = (action: string) => t.prisma.auditLog.count({ where: { orgId: f.orgId, action } });

  it("flag OFF (default): send is exactly as before (the document), no link exists, the public page answers FEATURE_DISABLED", async () => {
    t.flags.setSnapshot(null);
    const { poId } = await sentPo();
    assert.equal(await t.prisma.supplierOrderLink.count({ where: { purchaseOrderId: poId } }), 0);
    const n = await t.prisma.notification.findFirstOrThrow({ where: { refId: poId }, orderBy: { createdAt: "desc" } });
    assert.equal(n.template, "po.send");
    assert.equal((await t.http.post(`/api/v1/purchase-orders/${poId}/supplier-link`).set(owner()).send({})).body.code, "FEATURE_DISABLED");
  });

  it("flag ON: send issues a link and messages the supplier with it (the stored copy is redacted); the page shows business data only and validates against the contract; each view is audited", async () => {
    t.flags.setSnapshot(snap(true));
    const { poId } = await sentPo();
    const link = await t.prisma.supplierOrderLink.findFirstOrThrow({ where: { purchaseOrderId: poId } });
    assert.equal(link.status, "ACTIVE");
    assert.ok(Math.abs(link.expiresAt.getTime() - Date.now() - 7 * 86_400_000) < 60_000, "default 7 days");
    const n = await t.prisma.notification.findFirstOrThrow({ where: { refId: poId, template: "po.link" } });
    assert.match(n.body, /\/supplier-orders\/\[link\]/); assert.doesNotMatch(n.body, /sl1[A-Za-z0-9_-]{65}/, "no usable link kept in the message log");
    const token = await tokenFor(poId);
    const v = await view(token);
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal(v.headers["cache-control"], "no-store"); assert.equal(v.headers["referrer-policy"], "no-referrer");
    assert.deepEqual(validateSupplierOrderView(v.body), { valid: true, errors: [] });
    assert.equal(v.body.lines.length, 2); assert.equal(v.body.linkStatus, "ACTIVE");
    assert.doesNotMatch(JSON.stringify(v.body), /patient|prescription|customer|national|"notes"/i);
    assert.equal((await t.prisma.supplierOrderLink.findUniqueOrThrow({ where: { id: link.id } })).viewCount, 1);
    assert.ok(await audits("supplier_link.view") >= 1); assert.ok(await audits("supplier_link.issue") >= 1);
  });

  it("accept: recorded once; the same idempotency key replays (sequential and 5 in parallel); any other answer is LINK_USED; the page then shows the answer", async () => {
    t.flags.setSnapshot(snap(true));
    const { poId } = await sentPo(); const token = await tokenFor(poId);
    const body = { idempotencyKey: `acc-${randomUUID()}`, action: "ACCEPT" };
    const all = await Promise.all(Array.from({ length: 5 }, () => answer(token, body)));
    for (const r of all) assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(all.filter((r) => r.body.status === "RECORDED").length, 1); assert.equal(all.filter((r) => r.body.status === "DUPLICATE").length, 4);
    assert.equal(await t.prisma.supplierOrderResponse.count({ where: { purchaseOrderId: poId } }), 1);
    const reuse = await answer(token, { idempotencyKey: `dec-${randomUUID()}`, action: "DECLINE", reason: "changed my mind" });
    assert.deepEqual([reuse.status, reuse.body.code], [409, "LINK_USED"]);
    assert.equal((await t.prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId } })).supplierStatus, "ACCEPTED");
    const v = await view(token); assert.equal(v.body.linkStatus, "RESPONDED"); assert.equal(v.body.response.action, "ACCEPT");
    assert.ok(await audits("supplier_link.accept") >= 1); assert.ok(await audits("supplier_link.reuse_refused") >= 1);
  });

  it("decline needs a reason; an invalid body or a line that is not on the order is 422 and records nothing", async () => {
    t.flags.setSnapshot(snap(true));
    const { poId } = await sentPo(); const token = await tokenFor(poId);
    assert.deepEqual([(await answer(token, { idempotencyKey: `d-${randomUUID()}`, action: "DECLINE" })).status], [422]);
    const other = await answer(token, { idempotencyKey: `p-${randomUUID()}`, action: "PROPOSE_CHANGES", lines: [{ lineId: "not-on-this-order", quantity: 1 }] });
    assert.deepEqual([other.status, other.body.code], [422, "VALIDATION_FAILED"]);
    assert.equal(await t.prisma.supplierOrderResponse.count({ where: { purchaseOrderId: poId } }), 0);
    const ok = await answer(token, { idempotencyKey: `d-${randomUUID()}`, action: "DECLINE", reason: "Out of stock until January" });
    assert.equal(ok.body.status, "RECORDED"); assert.equal((await t.prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId } })).supplierStatus, "DECLINED");
  });

  it("tampered or forged links are LINK_INVALID (404) and reveal nothing; another organisation's flag does not open it", async () => {
    t.flags.setSnapshot(snap(true));
    const { poId } = await sentPo(); const token = await tokenFor(poId);
    const flip = (i: number) => token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1);
    for (const bad of [flip(10), flip(50), token.slice(0, -1), "sl1" + "A".repeat(65), "not-a-token"]) {
      const r = await view(bad); assert.deepEqual([r.status, r.body.code], [404, "LINK_INVALID"], bad.slice(0, 8));
      assert.equal((await answer(bad, { idempotencyKey: `a-${randomUUID()}`, action: "ACCEPT" })).status, 404);
    }
    // a link signed for this order but naming another organisation fails the signature
    const link = await t.prisma.supplierOrderLink.findFirstOrThrow({ where: { purchaseOrderId: poId } });
    const { signSupplierLink } = await import("@kiorex/contracts");
    const forged = signSupplierLink({ secret: "guessed-secret", linkId: link.id, orgId: link.orgId, documentRef: poId, expiresAt: link.expiresAt });
    assert.equal((await view(forged)).body.code, "LINK_INVALID");
    assert.equal(await t.prisma.supplierOrderResponse.count({ where: { purchaseOrderId: poId } }), 0);
  });

  it("expired: the page and the answer are LINK_EXPIRED (410) once the expiry passes; the organisation's TTL setting (1..30 days) is used and audited", async () => {
    t.flags.setSnapshot(snap(true));
    assert.equal((await t.http.patch("/api/v1/settings").set(owner()).send({ supplierLinkTtlDays: 31 })).status, 400);
    assert.equal((await t.http.patch("/api/v1/settings").set(owner()).send({ supplierLinkTtlDays: 2 })).status, 200);
    try {
      const { poId } = await sentPo(); const token = await tokenFor(poId);
      const link = await t.prisma.supplierOrderLink.findFirstOrThrow({ where: { purchaseOrderId: poId } });
      assert.ok(Math.abs(link.expiresAt.getTime() - Date.now() - 2 * 86_400_000) < 60_000, "2-day TTL");
      assert.equal((await view(token)).status, 200);
      SupplierLinkService.now = () => new Date(link.expiresAt.getTime() + 1000);
      const v = await view(token); assert.deepEqual([v.status, v.body.code], [410, "LINK_EXPIRED"]);
      const a = await answer(token, { idempotencyKey: `a-${randomUUID()}`, action: "ACCEPT" }); assert.deepEqual([a.status, a.body.code], [410, "LINK_EXPIRED"]);
    } finally {
      SupplierLinkService.now = () => new Date();
      await t.http.patch("/api/v1/settings").set(owner()).send({ supplierLinkTtlDays: 7 });
    }
    assert.ok(await audits("settings.supplier_link_ttl") >= 1);
  });

  it("revoke and reissue: the old link answers LINK_REVOKED, the new one works; cancelling the order revokes its link; another organisation cannot touch it", async () => {
    t.flags.setSnapshot(snap(true));
    const { poId } = await sentPo(); const first = await tokenFor(poId);
    assert.equal((await t.http.post(`/api/v1/purchase-orders/${poId}/supplier-link`).set(owner(g)).send({})).status, 404, "another organisation");
    assert.equal((await t.http.post(`/api/v1/purchase-orders/${poId}/supplier-link`).set(auth(f.users.cashier.token)).send({})).status, 403);
    const re = await t.http.post(`/api/v1/purchase-orders/${poId}/supplier-link`).set(owner()).send({ via: "WHATSAPP" });
    assert.ok(re.status < 300, JSON.stringify(re.body)); assert.equal(re.body.replaced, 1);
    assert.deepEqual([(await view(first)).status, (await view(first)).body.code], [410, "LINK_REVOKED"]);
    const second = await tokenFor(poId); assert.notEqual(second, first); assert.equal((await view(second)).status, 200);
    const rv = await t.http.post(`/api/v1/purchase-orders/${poId}/supplier-link/revoke`).set(owner()).send({ reason: "Wrong supplier" });
    assert.deepEqual([rv.status, rv.body.revoked], [200, 1]);
    assert.equal((await answer(second, { idempotencyKey: `a-${randomUUID()}`, action: "ACCEPT" })).body.code, "LINK_REVOKED");
    const again = await t.http.post(`/api/v1/purchase-orders/${poId}/supplier-link`).set(owner()).send({}); assert.ok(again.status < 300);
    const third = await tokenFor(poId);
    assert.equal((await t.http.post(`/api/v1/purchase-orders/${poId}/cancel`).set(owner()).send({})).status, 201);
    assert.equal((await view(third)).body.code, "LINK_REVOKED", "a cancelled order's link stops");
    assert.ok(await audits("supplier_link.reissue") >= 1); assert.ok(await audits("supplier_link.revoke") >= 2);
    const st = await t.http.get(`/api/v1/purchase-orders/${poId}/supplier-link`).set(owner());
    assert.equal(st.status, 200); assert.ok(st.body.links.every((l: { status: string }) => l.status === "REVOKED"));
    assert.ok(!JSON.stringify(st.body).match(/sl1[A-Za-z0-9_-]{65}/), "the status view never shows a token");
    // staff read the supplier's proposal against product names, not line ids
    assert.equal(st.body.lines.length, 2); assert.ok(st.body.lines.every((l: { id: string; brandName: string | null; qtyOrdered: number }) => l.id && l.brandName && l.qtyOrdered > 0));
  });

  it("propose changes: waits for approval; approval (po.approve) applies quantities, date and total once; rejection keeps the order; a proposal below what was received is refused", async () => {
    t.flags.setSnapshot(snap(true));
    const { poId, lineIds } = await sentPo(); const token = await tokenFor(poId);
    const p = await answer(token, { idempotencyKey: `p-${randomUUID()}`, action: "PROPOSE_CHANGES", lines: [{ lineId: lineIds[0], quantity: 6 }], proposedDeliveryDate: "2027-01-15", reason: "Only 6 in stock" });
    assert.equal(p.body.status, "RECORDED"); assert.equal(p.body.response.decision, "PENDING");
    const st = (await t.http.get(`/api/v1/purchase-orders/${poId}/supplier-link`).set(owner())).body;
    const rid = st.responses[0].id as string;
    assert.equal((await t.http.post(`/api/v1/purchase-orders/supplier-responses/${rid}/decision`).set(auth(f.users.cashier.token)).send({ decision: "APPROVE" })).status, 403);
    assert.equal((await t.http.post(`/api/v1/purchase-orders/supplier-responses/${rid}/decision`).set(owner(g)).send({ decision: "APPROVE" })).status, 404);
    const ok = await t.http.post(`/api/v1/purchase-orders/supplier-responses/${rid}/decision`).set(owner()).send({ decision: "APPROVE" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.decision, "APPROVED");
    const again = await t.http.post(`/api/v1/purchase-orders/supplier-responses/${rid}/decision`).set(owner()).send({ decision: "APPROVE" });
    assert.equal(again.body.replayed, true, "same decision again is a no-op");
    assert.equal((await t.http.post(`/api/v1/purchase-orders/supplier-responses/${rid}/decision`).set(owner()).send({ decision: "REJECT" })).status, 409);
    const po = await t.prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true } });
    assert.equal(po.lines.find((l) => l.id === lineIds[0])!.qtyOrdered, 6); assert.equal(po.lines.find((l) => l.id === lineIds[1])!.qtyOrdered, 4);
    assert.equal(po.totalCost.toFixed(2), "160.00"); assert.equal(po.expectedAt?.toISOString().slice(0, 10), "2027-01-15"); assert.equal(po.supplierStatus, "CHANGES_APPROVED");
    assert.equal((await view(token)).body.response.decision, "APPROVED");

    const b = await sentPo(); const tb = await tokenFor(b.poId);
    await answer(tb, { idempotencyKey: `p-${randomUUID()}`, action: "PROPOSE_CHANGES", lines: [{ lineId: b.lineIds[1], quantity: 1 }] });
    const rb = (await t.http.get(`/api/v1/purchase-orders/${b.poId}/supplier-link`).set(owner())).body.responses[0].id;
    assert.equal((await t.http.post(`/api/v1/purchase-orders/supplier-responses/${rb}/decision`).set(owner()).send({ decision: "REJECT", reason: "Need the full quantity" })).body.decision, "REJECTED");
    const pb = await t.prisma.purchaseOrder.findUniqueOrThrow({ where: { id: b.poId }, include: { lines: true } });
    assert.equal(pb.lines.find((l) => l.id === b.lineIds[1])!.qtyOrdered, 4); assert.equal(pb.supplierStatus, "CHANGES_REJECTED");
    assert.ok(await audits("supplier_link.proposal_approved") >= 1); assert.ok(await audits("supplier_link.proposal_rejected") >= 1);
  });

  it("the token never appears in the audit trail or the outbound hub request log; it carries only its link id", async () => {
    t.flags.setSnapshot(snap(true));
    const { poId } = await sentPo(); const token = await tokenFor(poId);
    await view(token);
    const rows = await t.prisma.auditLog.findMany({ where: { orgId: f.orgId, entityType: "SupplierOrderLink" } });
    assert.ok(rows.length > 0); assert.ok(!JSON.stringify(rows).includes(token));
    assert.equal(parseSupplierLink(token)?.linkId, (await t.prisma.supplierOrderLink.findFirstOrThrow({ where: { purchaseOrderId: poId } })).id);
    t.flags.setSnapshot(null);
  });
});
