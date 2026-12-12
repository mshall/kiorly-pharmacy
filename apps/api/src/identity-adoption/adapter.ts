/**
 * Canonical identity adoption (Universal Identity Framework). Describes Pharmacy records in the shared contract shape.
 * Read only: Pharmacy ids stay authoritative and nothing is linked or written.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { assumedAuthority, licences, type LocalIdentityRecord } from "@kiorly/contracts";

const rec = (r: Omit<LocalIdentityRecord, "contractVersion" | "product">): LocalIdentityRecord => ({ contractVersion: "1", product: "PHARMACY", ...r });
const PROFESSIONAL = ["PROFESSIONAL_LICENCE", "SYNDICATE_REGISTRATION"];

/** `issuer` is the Passport issuer; without it account subjects are left out. */
export async function pharmacyIdentityRecords(prisma: PrismaClient, issuer?: string, orgId?: string): Promise<LocalIdentityRecord[]> {
  const tenants = await prisma.tenant.findMany({ where: orgId ? { id: orgId } : {}, select: { id: true, name: true, marketCode: true }, orderBy: { id: "asc" } });
  const out: LocalIdentityRecord[] = [];
  for (const t of tenants) {
    const market = t.marketCode;
    // Pharmacy records no organization registration number.
    out.push(rec({ kind: "ORGANIZATION", localOrgId: t.id, localId: t.id, market, nameEn: t.name, licences: [] }));
    const branches = await prisma.branch.findMany({ where: { orgId: t.id }, select: { id: true, name: true, licenceNo: true }, orderBy: { id: "asc" } });
    for (const b of branches) {
      out.push(rec({ kind: "BRANCH", localOrgId: t.id, localId: b.id, market, nameEn: b.name, parentLocalId: t.id, licences: licences(assumedAuthority.facility(market), b.licenceNo) }));
    }
    const credentials = await prisma.staffCredential.findMany({ where: { orgId: t.id, kind: { in: PROFESSIONAL }, status: { not: "REVOKED" } }, select: { staffId: true, issuer: true, number: true, expiresOn: true }, orderBy: { createdAt: "asc" } });
    const staff = await prisma.staffUser.findMany({
      where: { orgId: t.id, OR: [{ role: "PHARMACIST" }, { pharmacistLicenceNo: { not: null } }, { id: { in: credentials.map((c) => c.staffId) } }] },
      select: { id: true, displayName: true, role: true, subject: true, pharmacistLicenceNo: true },
      orderBy: { id: "asc" },
    });
    for (const s of staff) {
      const held = credentials.filter((c) => c.staffId === s.id).flatMap((c) => licences(c.issuer, c.number, c.expiresOn));
      out.push(rec({
        kind: "PRACTITIONER", localOrgId: t.id, localId: s.id, market, nameEn: s.displayName, classification: s.role,
        licences: held.length ? held : licences(assumedAuthority.syndicate(market, "PHARMACIST"), s.pharmacistLicenceNo),
        ...(issuer && s.subject ? { account: { issuer, subject: s.subject } } : {}),
      }));
    }
  }
  return out;
}
