import { Inject, Injectable } from "@nestjs/common";
import { providerInsurance } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import { ProviderHostService } from "./provider-host.service";

/**
 * E34 insurer claims through the shared provider host (@kiorex/engines insurance family, FHIR R4 port). OFF by default: only with KX_PROVIDER_HOST_INSURANCE=true,
 * PROVIDERS_INSURANCE_ENABLED on and an organisation setting for `insurance` (and the pharmacy.insurer_claims flag on the route). Status FIXTURE_TESTED: the only
 * adapter exercised is the engine's simulated fixture.
 * Rules: amounts go as integer minor units; a claim is recorded as sent to the payer only when the payer returned a reference; the payer's decision is stored as a
 * note with its provenance and NEVER approves, pays or rejects a claim automatically (a person records the decision with the existing routes; a simulated or
 * sandbox answer is labelled as such).
 * The payload carries the member reference and amounts only (no names, diagnoses or drug names).
 */
@Injectable()
export class PayerClaimsService {
  constructor(@Inject(ProviderHostService) private readonly hostSvc: ProviderHostService, @Inject(PrismaService) private readonly prisma: PrismaService) {}

  async active(orgId: string) { return process.env.KX_PROVIDER_HOST_INSURANCE === "true" && (await this.hostSvc.enabled("insurance", orgId)); }

  async submit(orgId: string, actorId: string, claimId: string) {
    if (!(await this.active(orgId))) throw new DomainError("PAYER_CONNECTION_OFF", "No insurer connection is configured for this pharmacy; submit the claim the usual way", 409);
    const c = await this.prisma.insurerClaim.findFirst({ where: { id: claimId, orgId } });
    if (!c) throw notFound("Claim", claimId);
    if (c.status !== "DRAFT" && c.status !== "SUBMITTED") throw new DomainError("BAD_STATE", `Claim is ${c.status}`, 409);
    const amountMinor = providerInsurance.decimalToMinor(c.amountClaimed.toString());
    if (amountMinor === undefined || amountMinor <= 0) throw new DomainError("INVALID_AMOUNT", "Claim amount is not a positive money value", 409);
    // already sent and referenced by the payer: answer with what is stored, never a second submission
    if (c.status === "SUBMITTED" && c.submissionRef && (await this.prisma.auditLog.count({ where: { orgId, entityId: c.id, action: "claim.payer_submit" } }))) return { claim: c, payer: null, replayed: true };
    const key = `claim-${c.id}`;
    const r = await this.call(orgId, actorId, key, c, amountMinor);
    if (!r) return { claim: await this.prisma.insurerClaim.findUniqueOrThrow({ where: { id: c.id } }), payer: null, replayed: true };
    const live = r.provenance === "LIVE";
    const payerRef = r.value.payerClaimRef || null;
    const note = `Payer ${live ? "" : `${r.provenance.toLowerCase()} `}answer: ${r.value.status}${r.value.approvedMinor !== undefined ? ` ${providerInsurance.minorToDecimal(r.value.approvedMinor)}` : ""}`;
    await this.prisma.$transaction(async (tx) => {
      if (payerRef && c.status === "DRAFT") await tx.insurerClaim.update({ where: { id: c.id }, data: { status: "SUBMITTED", submittedAt: new Date(), submissionRef: payerRef, responseNote: note } });
      else await tx.insurerClaim.update({ where: { id: c.id }, data: { responseNote: note } });
      await tx.auditLog.create({ data: { orgId, actorId, action: "claim.payer_submit", entityType: "InsurerClaim", entityId: c.id, meta: { provenance: r.provenance, payerStatus: r.value.status, referenced: !!payerRef } } });
    });
    return { claim: await this.prisma.insurerClaim.findUniqueOrThrow({ where: { id: c.id } }), payer: { status: r.value.status, provenance: r.provenance, live }, replayed: false };
  }

  /** One host call; a duplicate (same claim sent before, e.g. a lost answer) returns null; any other provider failure is a 502 that changes nothing. */
  private async call(orgId: string, actorId: string, key: string, c: { id: string; insurerName: string; memberRef: string; createdAt: Date }, amountMinor: number) {
    try {
      return await this.hostSvc.host.call(providerInsurance.insuranceFamily, { orgId, actor: actorId }, "submitClaim",
        (port) => port.submitClaim({ idempotencyKey: key, payerRef: c.insurerName, memberId: c.memberRef, claimRef: c.id, currency: "EGP", serviceDate: c.createdAt.toISOString().slice(0, 10), items: [{ code: "PHARMACY_DISPENSE", amountMinor }] }), { idempotencyKey: key });
    } catch (e) {
      const code = (e as { code?: string }).code ?? "";
      if (/DUPLICATE/.test(code) || /DUPLICATE/.test((e as Error).message)) return null;
      throw new DomainError("PAYER_UNAVAILABLE", "The insurer connection did not answer; nothing was changed", 502, { code });
    }
  }
}
