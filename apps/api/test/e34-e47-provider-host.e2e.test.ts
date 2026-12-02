// E34 insurer claims and E47 upload malware scanning through the shared provider host (@kiorex/engines 0.8.0), FIXTURE_TESTED: only the engine's simulated
// adapters are exercised. Everything is OFF by default (caller switch + family switch + organisation setting). E47 is fail-closed when on; E34 never turns a
// payer answer into an approval, payment or rejection.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { providerMalware } from "@kiorex/engines";
import { auth, bootApp, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const ENV = ["KX_PROVIDER_HOST_MALWARE", "PROVIDERS_MALWARE_SCAN_ENABLED", "KX_PROVIDER_HOST_INSURANCE", "PROVIDERS_INSURANCE_ENABLED"];

describe("E34/E47 through the shared provider host (simulated adapters)", () => {
  let t: TestApp, f: Fixture, g: Fixture, drugId: string;
  before(async () => { t = await bootApp(); f = await seedTenant(t, { edition: "CHAIN" }); g = await seedTenant(t, { edition: "CHAIN" }); drugId = (await seedDrug(t, f, { rxOnly: true })).id; });
  after(async () => { for (const k of ENV) delete process.env[k]; await t.close(); });
  const owner = (fx: Fixture = f) => auth(fx.users.owner.token);
  const audit = (org: string, family: string) => t.prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`select family, provenance, operation, outcome from provider_audit where org_id = $1 and family = $2 order by id`, org, family);
  const paper = (scan: Buffer) => t.http.post("/api/v1/prescriptions/paper").set(auth(f.users.pharmacist.token)).send({ patient: { displayName: "Scan Patient" }, prescriberName: "Dr S", prescriberLicenceNo: "MD-9", lines: [{ drugId, quantity: 1, directions: "daily" }], scanDataUrl: `data:image/png;base64,${scan.toString("base64")}` });

  it("E47 OFF by default: an upload is stored without a scan and the host records nothing", async () => {
    const r = await paper(PNG);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await audit(f.orgId, "malware_scan")).length, 0);
  });

  it("E47 ON (simulated): a clean file is stored, the EICAR test file is refused 422 and nothing is stored; the audit holds verdicts, never names or bytes", async () => {
    process.env.KX_PROVIDER_HOST_MALWARE = "true"; process.env.PROVIDERS_MALWARE_SCAN_ENABLED = "1";
    assert.equal((await t.http.put("/api/v1/providers/host/settings/malware_scan").set(owner()).send({ mode: "simulated" })).status, 200);
    const before_ = await t.prisma.prescription.count({ where: { orgId: f.orgId } });
    const ok = await paper(PNG);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const bad = await paper(Buffer.from(providerMalware.EICAR));
    assert.equal(bad.status, 422, JSON.stringify(bad.body)); assert.equal(bad.body.code, "UPLOAD_QUARANTINED");
    assert.equal(await t.prisma.prescription.count({ where: { orgId: f.orgId } }), before_ + 1, "the infected upload stored nothing");
    const lic = await t.http.post("/api/v1/kiorex-connect/licence").set(owner()).send({ name: "licence.pdf", contentBase64: Buffer.from(providerMalware.EICAR).toString("base64") });
    assert.equal(lic.status, 422, JSON.stringify(lic.body));
    const a = await audit(f.orgId, "malware_scan");
    assert.ok(a.length >= 3 && a.every((x) => x.provenance === "SIMULATED"), JSON.stringify(a));
    assert.doesNotMatch(JSON.stringify(a), /EICAR|licence\.pdf|rx-scan/);
    assert.equal((await audit(g.orgId, "malware_scan")).length, 0, "another organisation without a setting is not scanned");
  });

  it("E47 fail closed: a scanner error (family on, adapter failing) refuses the upload", async () => {
    process.env.KX_PROVIDER_HOST_MALWARE = "true"; process.env.PROVIDERS_MALWARE_SCAN_ENABLED = "1";
    const svc = t.app.get((await import("../src/providers/host/upload-scan.service")).UploadScanService);
    const host = (svc as unknown as { hostSvc: { host: { call: unknown } } }).hostSvc.host; const real = host.call;
    host.call = async () => { throw new Error("scanner down"); };
    try { const r = await paper(PNG); assert.equal(r.status, 422); assert.equal(r.body.details.verdict, "ERROR"); } finally { host.call = real; }
    delete process.env.KX_PROVIDER_HOST_MALWARE;
  });

  it("E34 OFF by default: payer submission answers 409 PAYER_CONNECTION_OFF and changes nothing", async () => {
    const c = await t.http.post("/api/v1/claims").set(owner()).send({ branchId: f.branchId, insurerName: "Synthetic Insurer", memberRef: "MEM-001", amountClaimed: "250.00" });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const r = await t.http.post(`/api/v1/claims/${c.body.id}/payer-submit`).set(owner());
    assert.equal(r.status, 409); assert.equal(r.body.code, "PAYER_CONNECTION_OFF");
    assert.equal((await t.prisma.insurerClaim.findUniqueOrThrow({ where: { id: c.body.id } })).status, "DRAFT");
  });

  it("E34 ON (simulated): sent with minor units and a reference, idempotent per claim, the payer answer is a labelled note and never approves or pays; tenant-scoped", async () => {
    process.env.KX_PROVIDER_HOST_INSURANCE = "true"; process.env.PROVIDERS_INSURANCE_ENABLED = "1";
    assert.equal((await t.http.put("/api/v1/providers/host/settings/insurance").set(owner()).send({ mode: "simulated" })).status, 200);
    const c = await t.http.post("/api/v1/claims").set(owner()).send({ branchId: f.branchId, insurerName: "Synthetic Insurer", memberRef: "MEM-002", amountClaimed: "250.00" });
    const r1 = await t.http.post(`/api/v1/claims/${c.body.id}/payer-submit`).set(owner());
    assert.equal(r1.status, 201, JSON.stringify(r1.body));
    assert.equal(r1.body.payer.provenance, "SIMULATED"); assert.equal(r1.body.payer.live, false);
    const row = await t.prisma.insurerClaim.findUniqueOrThrow({ where: { id: c.body.id } });
    assert.ok(["DRAFT", "SUBMITTED"].includes(row.status));
    assert.equal(row.approvedAmount, null); assert.equal(row.paidAmount.toString(), "0");
    assert.match(row.responseNote ?? "", /simulated/i);
    const r2 = await t.http.post(`/api/v1/claims/${c.body.id}/payer-submit`).set(owner());
    assert.equal(r2.status, 201, JSON.stringify(r2.body)); assert.equal(r2.body.replayed, true);
    const idem = await t.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`select count(*)::bigint as n from provider_idempotency where org_id = $1 and family = 'insurance'`, f.orgId);
    assert.equal(Number(idem[0]!.n), 1, "one idempotency record for the claim");
    assert.equal((await t.http.post(`/api/v1/claims/${c.body.id}/payer-submit`).set(owner(g))).status, 409, "another organisation has no connection (and no access)");
    const a = await audit(f.orgId, "insurance");
    assert.doesNotMatch(JSON.stringify(a), /MEM-002|Synthetic Insurer/);
  });
});
