import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * G-P1-01: the @kiorly/contracts pin. The installed package, the vendored tarball and the package.json pin must agree, the pin may not fall below
 * CONTRACTS_FLOOR (the contracts index version this repo was last aligned with; raise it when re-vendoring), and every event this product emits or
 * consumes must exist in the index of the pinned version (so a pin that drops an event fails here, not in production).
 */
const CONTRACTS_FLOOR = "1.76.0";
const EMITS = ["DispenseCompleted", "OrderReady", "OrderOutForDelivery", "OrderRejected", "ReferralLinkCreated", "ReferralLinkRevoked", "SerialDispensed", "InsuranceClaimStateChanged", "FormSubmitted", "ProviderCredentialStatusChanged"];
const CONSUMES = ["PrescriptionIssued", "PrescriptionCancelled", "PrescriptionSuperseded"];

const root = join(__dirname, "..", "..", "..");
const semver = (v: string) => v.split(".").map(Number) as [number, number, number];
const cmp = (a: string, b: string) => { const x = semver(a), y = semver(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!; return 0; };

describe("G-P1-01 contracts pin", () => {
  const installed = (require("@kiorly/contracts/package.json") as { version: string }).version;
  it("installed, vendored and pinned versions agree", () => {
    const pkg = JSON.parse(readFileSync(join(root, "apps/api/package.json"), "utf8")) as { dependencies: Record<string, string> };
    assert.equal(pkg.dependencies["@kiorly/contracts"], `file:../../vendor/kiorly-contracts-${installed}.tgz`);
    assert.deepEqual(readdirSync(join(root, "vendor")).filter((f) => f.startsWith("kiorly-contracts-")), [`kiorly-contracts-${installed}.tgz`], "exactly one contracts tarball is vendored");
  });
  it(`the pin is at least ${CONTRACTS_FLOOR} and in the same minor line`, () => {
    assert.ok(cmp(installed, CONTRACTS_FLOOR) >= 0, `pinned ${installed} < floor ${CONTRACTS_FLOOR}`);
    assert.equal(semver(installed)[0], semver(CONTRACTS_FLOOR)[0]);
  });
  it("every emitted and consumed event is in the pinned index with a schema", () => {
    const index = require("@kiorly/contracts/events/index.json") as { events: Array<{ type: string; file: string }> };
    for (const type of [...EMITS, ...CONSUMES]) {
      const e = index.events.find((x) => x.type === type);
      assert.ok(e, `${type} missing from the contracts index`);
      assert.ok(require(`@kiorly/contracts/events/${e!.file}.schema.json`), `${type} schema`);
    }
  });
});
