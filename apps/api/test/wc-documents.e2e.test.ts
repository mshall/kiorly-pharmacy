import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** A system font with Arabic glyphs stands in for the licensed font (macOS Arial Unicode, Linux DejaVu Sans); the suite skips without one. */
const FONT = ["/System/Library/Fonts/Supplemental/Arial Unicode.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].find((p) => existsSync(p));
const pdf = (res: import("supertest").Response) => res.body as Buffer;
const bin = (r: import("supertest").Test) => r.buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });

describe("S17 server PDF documents with verification QR", () => {
  let t: TestApp, f: Fixture, other: Fixture, saleId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t, { settings: { ownerPhone: "+201000000000", taxNumber: "TN-123-456" } }); other = await seedTenant(t);
    const d = await seedDrug(t, f, { price: "25.00", brandNameAr: "باراسيتامول" });
    await receive(t, f, { drugId: d.id });
    await openShift(t, f);
    saleId = (await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ branchId: f.branchId, idempotencyKey: key(), lines: [{ drugId: d.id, quantity: 2 }], payments: [{ method: "CASH", amount: "50.00" }] })).body.sale.id;
  });
  after(async () => { delete process.env.KX_PDF_FONT_PATH; await t.close(); });

  it("without the font file the server PDF is unavailable (503) and nothing is recorded", async () => {
    delete process.env.KX_PDF_FONT_PATH;
    const r = await t.http.get(`/api/v1/documents/sales/${saleId}/invoice.pdf`).set(auth(f.users.cashier.token));
    assert.deepEqual([r.status, r.body.code], [503, "PDF_FONT_NOT_CONFIGURED"]);
    assert.equal(await t.prisma.documentSeal.count({ where: { orgId: f.orgId } }), 0);
  });

  it("Arabic invoice is a real PDF with an embedded font and a verification code the public page confirms; the same content keeps its code", { skip: !FONT && "no Arabic-capable system font on this machine" }, async () => {
    process.env.KX_PDF_FONT_PATH = FONT!;
    const r = await bin(t.http.get(`/api/v1/documents/sales/${saleId}/invoice.pdf`).set(auth(f.users.cashier.token)).query({ lang: "ar" }));
    assert.equal(r.status, 200, String(r.body).slice(0, 200));
    assert.equal(r.headers["content-type"], "application/pdf");
    const body = pdf(r).toString("latin1");
    assert.ok(body.startsWith("%PDF-"));
    assert.match(body, /\/FontFile2/);
    assert.match(body, /\/ToUnicode/);
    const seal = await t.prisma.documentSeal.findFirstOrThrow({ where: { orgId: f.orgId, refId: saleId } });
    const again = await bin(t.http.get(`/api/v1/documents/sales/${saleId}/invoice.pdf`).set(auth(f.users.cashier.token)).query({ lang: "ar" }));
    assert.equal(again.status, 200);
    assert.equal(await t.prisma.documentSeal.count({ where: { orgId: f.orgId, refId: saleId } }), 1);
    const v = await t.http.get(`/api/v1/verify/${seal.verificationCode}`);
    assert.deepEqual([v.status, v.body.valid, v.body.docType], [200, true, "SALE_INVOICE"]);
    assert.ok(!JSON.stringify(v.body).includes("50.00"), "the verify page never shows the content");
    assert.equal((await t.http.get("/api/v1/verify/NOTAREALCD")).body.valid, false);
    // English too
    assert.equal((await bin(t.http.get(`/api/v1/documents/sales/${saleId}/invoice.pdf`).set(auth(f.users.cashier.token)).query({ lang: "en" }))).status, 200);
  });

  it("another organisation cannot render this sale; the medication sheet waits for sign-off", { skip: !FONT && "no Arabic-capable system font on this machine" }, async () => {
    process.env.KX_PDF_FONT_PATH = FONT!;
    assert.equal((await t.http.get(`/api/v1/documents/sales/${saleId}/invoice.pdf`).set(auth(other.users.cashier.token))).status, 404);
    const ph = auth(f.users.pharmacist.token);
    const d = await seedDrug(t, f, { rxOnly: true, activeIngredient: `doc-${Date.now()}`, brandNameAr: "أموكسيسيلين" });
    await receive(t, f, { drugId: d.id });
    const rx = await t.http.post("/api/v1/prescriptions/paper").set(ph).send({ patient: { displayName: "Sheet Patient" }, prescriberName: "Dr T", prescriberLicenceNo: "MD-9", lines: [{ drugId: d.id, quantity: 1, directions: "كبسولة كل 8 ساعات بعد الأكل" }] });
    await t.http.post(`/api/v1/prescriptions/${rx.body.id}/validate`).set(ph);
    const disp = await t.http.post("/api/v1/dispensings").set(ph).send({ prescriptionId: rx.body.id, items: [{ drugId: d.id, quantity: 1 }] });
    assert.equal((await t.http.get(`/api/v1/documents/dispensings/${disp.body.id}/medication-sheet.pdf`).set(ph)).body.code, "SHEET_NOT_READY");
    await t.http.post(`/api/v1/dispensings/${disp.body.id}/signoff`).set(ph).send({ counsellingNotes: "أكمل الكورس كاملًا" });
    const s = await bin(t.http.get(`/api/v1/documents/dispensings/${disp.body.id}/medication-sheet.pdf`).set(ph).query({ lang: "ar" }));
    assert.equal(s.status, 200);
    assert.ok(pdf(s).toString("latin1").startsWith("%PDF-"));
  });
});
