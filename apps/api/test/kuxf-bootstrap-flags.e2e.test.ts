import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";

/**
 * W436 (follow-up of W404): the Pharmacy staff bootstrap `flags` map carries the KUXF kill switches the staff app reads (`kuxf.deep_links`, `kuxf.barcode`,
 * `kuxf.offline`; class Module, default ON, no lock, no gate). The app treats an absent key as ON and only an explicit false as OFF, so a switched-off
 * key has to be reported as false. Real Postgres, synthetic data.
 */
const KUXF = ["kuxf.deep_links", "kuxf.barcode", "kuxf.offline", "kuxf.wallet", "kuxf.nfc"] as const;
const snap = (flags: Array<{ key: string; values: object }>): FlagSnapshot => ({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: flags.map((f) => ({ class: "Module", scopes: ["global", "market", "org"], dependsOn: [], launchLocked: false, gateSatisfied: false, ...f })) } as unknown as FlagSnapshot);

describe("Pharmacy staff bootstrap carries the kuxf.* kill switches", () => {
  let t: TestApp, pro: Fixture, other: Fixture;
  before(async () => { t = await bootApp(); pro = await seedTenant(t, { edition: "PRO" }); other = await seedTenant(t, { edition: "PRO" }); });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const flagsOf = async (f: Fixture) => { const r = await t.http.get("/api/v1/mobile/bootstrap").set(auth(f.users.owner.token)); assert.equal(r.status, 200); return r.body.flags as Record<string, boolean>; };

  it("every kuxf key is present and true by default, and the map holds nothing else", async () => {
    const f = await flagsOf(pro);
    for (const k of KUXF) assert.equal(f[k], true, k);
    assert.deepEqual(Object.keys(f).sort(), [...KUXF].sort());
  });

  it("an organisation override of one key turns only that key false, only for that organisation; restoring it brings true back", async () => {
    const base = await flagsOf(pro);
    t.flags.setSnapshot(snap([{ key: "kuxf.barcode", values: { orgs: { [pro.orgId]: "OFF" } } }]));
    const off = await flagsOf(pro);
    assert.equal(off["kuxf.barcode"], false);
    assert.deepEqual({ ...off, "kuxf.barcode": true }, base, "nothing else changed");
    assert.deepEqual(await flagsOf(other), base, "another organisation is unaffected");
    t.flags.setSnapshot(snap([{ key: "kuxf.barcode", values: {} }]));
    assert.deepEqual(await flagsOf(pro), base, "restored");
  });

  it("a global OFF in the snapshot turns each key false, and only that key", async () => {
    const base = await flagsOf(pro);
    for (const k of KUXF) {
      t.flags.setSnapshot(snap([{ key: k, values: { global: "OFF" } }]));
      const f = await flagsOf(pro);
      assert.equal(f[k], false, `${k} off`);
      assert.deepEqual({ ...f, [k]: true }, base, `${k}: nothing else changed`);
    }
    t.flags.setSnapshot(null);
    assert.deepEqual(await flagsOf(pro), base);
  });

  it("a snapshot that does not list the keys at all (control plane on an older catalogue) leaves them ON", async () => {
    t.flags.setSnapshot(snap([{ key: "mobile_staff_app", values: {} }]));
    const f = await flagsOf(pro);
    for (const k of KUXF) assert.equal(f[k], true, k);
    t.flags.setSnapshot(null);
  });

  it("the switches are served whatever the plan: a LITE organisation (no staff app entitlement) still gets the map", async () => {
    const lite = await seedTenant(t, { edition: "LITE" });
    const f = await flagsOf(lite);
    for (const k of KUXF) assert.equal(f[k], true, k);
    t.flags.setSnapshot(snap([{ key: "kuxf.offline", values: { orgs: { [lite.orgId]: "OFF" } } }]));
    assert.equal((await flagsOf(lite))["kuxf.offline"], false);
    t.flags.setSnapshot(null);
  });

  it("a switched-off key never changes the entitlement, the modules or the plan", async () => {
    const before = (await t.http.get("/api/v1/mobile/bootstrap").set(auth(pro.users.owner.token))).body;
    t.flags.setSnapshot(snap(KUXF.map((key) => ({ key, values: { global: "OFF" } }))));
    const after = (await t.http.get("/api/v1/mobile/bootstrap").set(auth(pro.users.owner.token))).body;
    t.flags.setSnapshot(null);
    const { flags: _a, serverTime: _s1, ...rest } = after; const { flags: _b, serverTime: _s2, ...base } = before;
    assert.deepEqual(rest, base);
  });
});
