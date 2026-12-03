import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { auth, bootApp, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** A valid PNG of `w`x`h` random RGB pixels (does not compress, so the file size is predictable). */
function noisePng(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td) >>> 0); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), randomBytes(w * 3)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const dataUrl = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;

/**
 * Prescription scans ride in the JSON body. Before 3 Dec 2026 the global 100 kB JSON bound refused any real photo (413 after the whole prescription
 * was typed). The two intake routes now take 1 MB; every other route keeps the 100 kB default.
 */
describe("prescription scan size (intake routes 1 MB, everything else 100 kB)", () => {
  let t: TestApp, f: Fixture; let prev: string | undefined;
  before(async () => { prev = process.env.STORAGE_DIR; process.env.STORAGE_DIR = await mkdtemp(join(tmpdir(), "kx-scan-")); t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); if (prev === undefined) delete process.env.STORAGE_DIR; else process.env.STORAGE_DIR = prev; });
  const ph = () => auth(f.users.pharmacist.token);

  it("a 300 kB photo is accepted on manual intake (was 413)", async () => {
    const d = await seedDrug(t, f, { rxOnly: true, activeIngredient: `scan-${randomUUID().slice(0, 6)}`, price: "10.00" });
    const png = noisePng(320, 300); assert.ok(png.length > 250_000 && png.length < 400_000, String(png.length));
    const rx = await t.http.post("/api/v1/prescriptions/manual").set(ph()).send({ patient: { displayName: "Scan Size Patient" }, prescriberName: "Dr Size", prescriberLicenceNo: `LIC-${randomUUID().slice(0, 6)}`, scanDataUrl: dataUrl(png), lines: [{ drugId: d.id, quantity: 1 }] });
    assert.equal(rx.status, 201, JSON.stringify(rx.body).slice(0, 300));
    assert.ok(rx.body.scanStorageKey);
  });

  it("over 1 MB is still refused on intake", async () => {
    const r = await t.http.post("/api/v1/prescriptions/manual").set(ph()).send({ patient: { displayName: "X" }, prescriberName: "Dr X", scanDataUrl: dataUrl(noisePng(700, 600)), lines: [] });
    assert.equal(r.status, 413);
  });

  it("other routes keep the 100 kB bound", async () => {
    const big = "x".repeat(200_000);
    const r = await t.http.post("/api/v1/prescriptions/transfer-in").set(ph()).send({ counterparty: { name: big }, lines: [] });
    assert.equal(r.status, 413);
    const c = await t.http.post("/api/v1/customers").set(ph()).send({ displayName: big });
    assert.equal(c.status, 413);
  });
});
