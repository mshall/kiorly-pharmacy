import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BRIDGE_PAIRING_TTL_MS, BRIDGE_SCOPES, RECEIPT_COLUMNS, authorizeBridge, cellWidth, contentHash, grantScopes, layoutReceipt, type BridgePairing, type ReceiptDoc } from "./index";

/** G01 S06 W442: boundaries and refusals of the paired local bridge policy (R059) and of the thermal layout of right-to-left receipts (R071). Pure, synthetic. */
const pairing: BridgePairing = { origin: "https://pos.example.test", branchId: "b1", deviceKey: "d1", scopes: ["print.receipt"], pairedAt: 1_000_000 };
const req = (o: Partial<{ origin: string; branchId: string; deviceKey: string; scope: string; at: number }> = {}) => ({ origin: pairing.origin, branchId: "b1", deviceKey: "d1", scope: "print.receipt", at: pairing.pairedAt + 1000, ...o });

describe("S06-R059 W442: the bridge refuses everything outside its pairing", () => {
  it("the pairing lifetime is exact: allowed at the limit, refused one millisecond after, refused before it was made", () => {
    assert.deepEqual(authorizeBridge(pairing, req({ at: pairing.pairedAt + BRIDGE_PAIRING_TTL_MS })), { allow: true });
    assert.deepEqual(authorizeBridge(pairing, req({ at: pairing.pairedAt + BRIDGE_PAIRING_TTL_MS + 1 })), { allow: false, reason: "PAIRING_EXPIRED" });
    assert.deepEqual(authorizeBridge(pairing, req({ at: pairing.pairedAt - 1 })), { allow: false, reason: "PAIRING_EXPIRED" });
  });
  it("a pairing that somehow holds a wildcard or file/shell scope still never authorises it: only the four allow-listed scopes can pass", () => {
    const wild: BridgePairing = { ...pairing, scopes: ["*", "fs.read", "shell.exec", "print.receipt"] };
    for (const scope of ["*", "fs.read", "shell.exec", "print.*", ""]) assert.deepEqual(authorizeBridge(wild, req({ scope })), { allow: false, reason: "SCOPE_NOT_ALLOWED" }, scope);
    assert.deepEqual(authorizeBridge(wild, req()), { allow: true });
    assert.deepEqual(authorizeBridge({ ...pairing, scopes: [] }, req()), { allow: false, reason: "SCOPE_NOT_ALLOWED" });
  });
  it("each binding is checked on its own: origin, branch and device", () => {
    assert.equal((authorizeBridge(pairing, req({ origin: "https://pos.example.test.evil" })) as { reason: string }).reason, "ORIGIN_MISMATCH");
    assert.equal((authorizeBridge(pairing, req({ origin: "http://pos.example.test" })) as { reason: string }).reason, "ORIGIN_MISMATCH");
    assert.equal((authorizeBridge(pairing, req({ branchId: "b2" })) as { reason: string }).reason, "BRANCH_MISMATCH");
    assert.equal((authorizeBridge(pairing, req({ deviceKey: "d2" })) as { reason: string }).reason, "DEVICE_MISMATCH");
  });
  it("granting scopes drops anything not allow-listed, reports it, and the allow-list holds no wildcard, file or shell scope", () => {
    const g = grantScopes(["device.status", "*", "device.status", "FS.READ", "print.receipt "]);
    assert.deepEqual(g.granted, ["device.status"]); assert.deepEqual(g.refused, ["*", "FS.READ", "print.receipt "]);
    assert.equal(BRIDGE_SCOPES.length, 4);
    for (const s of BRIDGE_SCOPES) assert.match(s, /^(print|drawer|device)\.[a-z]+$/);
  });
});

describe("S06-R071 W442: right-to-left thermal layout keeps money readable and inside the paper", () => {
  const doc = (name: string, total = "1234.50"): ReceiptDoc => ({ title: "صيدلية كيورلي", total, lines: [{ name, qty: 3, unitPrice: "411.50", lineTotal: total }], footer: "شكراً" });
  for (const w of [58, 80] as const) {
    it(`${w} mm: a very long Arabic name and an unbroken token wrap inside ${RECEIPT_COLUMNS[w]} columns; the amount is whole on the first row at the left edge`, () => {
      for (const name of ["أقراص مغلفة بالفيلم لعلاج الحمى وآلام الجسم والصداع النصفي ".repeat(4), "ا".repeat(RECEIPT_COLUMNS[w] * 2 + 3), "باراسيتامول 500mg-XYZ-1234567890123456789012345678901234567890"]) {
        const lines = layoutReceipt(doc(name), w, true);
        for (const l of lines) assert.ok(cellWidth(l) <= RECEIPT_COLUMNS[w], `${w}: ${l} (${cellWidth(l)})`);
        assert.ok(lines.some((l) => l.startsWith("1234.50")), "the amount sits at the left edge of its row and is never split");
        assert.equal(lines.filter((l) => l.includes("1234.50")).length, 2, "once on the item row, once on the total row (no wrapped amount)");
      }
    });
  }
  it("the same document in LTR puts the amount at the right edge; the two directions never change a digit", () => {
    const d = doc("Paracetamol");
    const ltr = layoutReceipt(d, 58, false), rtl = layoutReceipt(d, 58, true);
    assert.ok(ltr.some((l) => l.endsWith("1234.50")) && rtl.some((l) => l.startsWith("1234.50")));
    assert.notEqual(contentHash(ltr), contentHash(rtl));
    assert.equal(ltr.join("").match(/\d/g)!.join("").length, rtl.join("").match(/\d/g)!.join("").length);
  });
  it("an empty basket and a footer-less document still lay out within the paper", () => {
    for (const w of [58, 80] as const) for (const l of layoutReceipt({ title: "", lines: [], total: "0.00" }, w, true)) assert.ok(cellWidth(l) <= RECEIPT_COLUMNS[w]);
  });
});
