import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { gs1CheckDigitValid, parseGs1, toGtin14 } from "../inventory";
import { decideDispense, readSerialScan, type PackState } from "./serials.core";
import { MockTrackTrace, NoTrackTrace, trackTraceFor } from "./track-trace.port";

const GS = "\u001d";
// GTIN 06223000000014 (the contracts 1.56.0 example 06223000000017 has an invalid check digit).
const raw = (serial = "SN0001", lot = "L2027A", exp = "280131") => `]d2010622300000001417${exp}10${lot}${GS}21${serial}`;

describe("P01 GS1 DataMatrix reading", () => {
  it("reads the raw DataMatrix form with a symbology identifier", () => {
    const r = readSerialScan(raw());
    assert.ok(r.ok);
    assert.deepEqual(r.ok && { ...r.pack, rawScan: undefined }, { gtin: "06223000000014", serial: "SN0001", lot: "L2027A", expiry: "2028-01-31", rawScan: undefined });
  });
  it("reads the human-readable form in any AI order", () => {
    const r = readSerialScan("(21)XY99(01)06223000000014(10)B1(17)270630");
    assert.ok(r.ok && r.pack.serial === "XY99" && r.pack.expiry === "2027-06-30");
  });
  it("skips fixed-length AIs it does not keep (11 production date) and stops at unknown AIs", () => {
    assert.deepEqual(parseGs1(`0106223000000014112601011727063010LOTX${GS}21S1`), { gtin: "06223000000014", expiry: "2027-06-30", lot: "LOTX", serial: "S1" });
  });
  it("lists every missing element and a bad check digit", () => {
    const r = readSerialScan("(01)06223000000018(10)L1");
    assert.deepEqual(!r.ok && r.problems, ["GTIN_CHECK_DIGIT", "SERIAL_MISSING", "EXPIRY_MISSING"]);
    assert.deepEqual(readSerialScan("hello").ok, false);
  });
  it("rejects impossible dates (31 June)", () => { assert.equal(parseGs1("(17)270631").expiry, undefined); });
  it("check digits and GTIN-14 padding", () => {
    assert.ok(gs1CheckDigitValid("06223000000014"));
    assert.ok(gs1CheckDigitValid("4006381333931"));
    assert.ok(!gs1CheckDigitValid("4006381333932"));
    assert.equal(toGtin14("4006381333931"), "04006381333931");
    assert.equal(toGtin14("abc"), null);
  });
});

describe("P01 dispense decision", () => {
  const ok: { state: PackState; expiry: string; verification: string; branchId: string } = { state: "IN_STOCK", expiry: "2027-06-30", verification: "NOT_CHECKED", branchId: "b1" };
  const at = { today: "2027-06-30", branchId: "b1" };
  it("an in-stock pack is dispensable up to and including its expiry day", () => { assert.deepEqual(decideDispense(ok, at), { ok: true }); });
  it("refuses with a stable reason", () => {
    const cases: Array<[Partial<typeof ok>, string]> = [
      [{ state: "DISPENSED" }, "ALREADY_DISPENSED"], [{ state: "QUARANTINED" }, "QUARANTINED"], [{ state: "DESTROYED" }, "DESTROYED"],
      [{ state: "RETURNED" }, "RETURNED_NOT_RESTOCKED"], [{ verification: "FAILED" }, "VERIFICATION_FAILED"], [{ expiry: "2027-06-29" }, "EXPIRED"], [{ branchId: "b2" }, "OTHER_BRANCH"],
    ];
    for (const [p, reason] of cases) assert.deepEqual(decideDispense({ ...ok, ...p } as never, at), { ok: false, reason });
  });
});

describe("P01 track-and-trace adapters (KX_WIRE_TRACK_TRACE)", () => {
  const pack = { gtin: "06223000000014", serial: "SN1", lot: "L", expiry: "2028-01-31", rawScan: "" };
  it("off by default: nothing checked or reported", async () => {
    const a = trackTraceFor("EG", {});
    assert.ok(a instanceof NoTrackTrace);
    assert.deepEqual(await a.verify(), { verification: "NOT_CHECKED" });
    assert.equal((await a.reportDispensed()).reported, false);
  });
  it("mock verifies (VERIFIED_MOCK, never VERIFIED) and fails FAKE serials; never reports", async () => {
    const a = trackTraceFor("EG", { KX_WIRE_TRACK_TRACE: "mock" });
    assert.ok(a instanceof MockTrackTrace);
    assert.equal((await a.verify(pack)).verification, "VERIFIED_MOCK");
    assert.equal((await a.verify({ ...pack, serial: "FAKE1" })).verification, "FAILED");
    assert.equal((await a.reportDispensed()).reported, false);
  });
  it("national scaffolds refuse (NOT_CHECKED) and apply only to their own market", async () => {
    for (const [v, m] of [["eda", "EG"], ["sfda", "SA"], ["tatmeen", "AE"]] as const) {
      const a = trackTraceFor(m, { KX_WIRE_TRACK_TRACE: v });
      assert.equal(a.id, v);
      const r = await a.verify(pack);
      assert.equal(r.verification, "NOT_CHECKED");
      assert.match(r.note ?? "", /not implemented/);
      assert.equal((await a.reportDispensed(pack)).reported, false);
      assert.ok(trackTraceFor("ZZ", { KX_WIRE_TRACK_TRACE: v }) instanceof NoTrackTrace);
    }
  });
});
