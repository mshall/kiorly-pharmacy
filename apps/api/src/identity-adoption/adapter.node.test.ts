import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PrismaClient } from "../generated/prisma/client";
import { dryRunMapping } from "@kiorly/contracts";
import { pharmacyIdentityRecords } from "./adapter";

// Synthetic rows. The fake has only findMany, so any write would throw.
const rows = {
  tenant: [{ id: "t1", name: "Synthetic Pharmacy", marketCode: "EG" }],
  branch: [{ id: "b1", name: "Branch", licenceNo: "L-1" }],
  staffCredential: [{ staffId: "s1", issuer: "ISSUER", number: "N-1", expiresOn: new Date("2028-01-02T00:00:00Z") }],
  staffUser: [
    { id: "s1", displayName: "A", role: "PHARMACIST", subject: "sub1", pharmacistLicenceNo: "OLD" },
    { id: "s2", displayName: "B", role: "PHARMACIST", subject: null, pharmacistLicenceNo: "P-2" },
  ],
};
const prisma = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, { findMany: async () => v }])) as unknown as PrismaClient;

describe("pharmacy identity adoption", () => {
  it("prefers the credential register's issuer and omits accounts without an issuer", async () => {
    const r = await pharmacyIdentityRecords(prisma, "kx");
    assert.deepEqual(r.map((x) => [x.kind, x.localId]), [["ORGANIZATION", "t1"], ["BRANCH", "b1"], ["PRACTITIONER", "s1"], ["PRACTITIONER", "s2"]]);
    assert.deepEqual(r[2]!.licences, [{ authority: "ISSUER", number: "N-1", validTo: "2028-01-02" }]);
    assert.deepEqual(r[3]!.licences, [{ authority: "EG_PHARMACIST_SYNDICATE", number: "P-2" }]);
    assert.deepEqual(r[2]!.account, { issuer: "kx", subject: "sub1" });
    assert.equal((await pharmacyIdentityRecords(prisma))[2]!.account, undefined);
  });

  it("stands alone with no registry", async () => {
    const report = await dryRunMapping(await pharmacyIdentityRecords(prisma));
    assert.ok(report.proposals.every((p) => p.state === "UNMAPPED"));
    assert.equal(report.counts.NO_MATCH_KEY, 1);
  });
});
