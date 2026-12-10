import type { PrismaService } from "../../prisma/prisma.service";
import { DomainError } from "../../common/errors";

/** ADR-113 cut-over (first day of a month), or null while the accrual model is not in use for the organisation. */
export async function accountingCutover(db: Pick<PrismaService, "$queryRaw">, orgId: string): Promise<string | null> {
  const [row] = await db.$queryRaw<Array<{ starts_on: string }>>`select to_char(starts_on, 'YYYY-MM-DD') as starts_on from accounting_cutover where org_id = ${orgId}`;
  return row?.starts_on ?? null;
}

/** From the cut-over on, money handed back needs a requester and a different approver, whatever the amount. */
export async function requireSecondPerson(db: Pick<PrismaService, "$queryRaw">, orgId: string, requestedBy: string, approvedBy: string): Promise<void> {
  const from = await accountingCutover(db, orgId);
  if (from && requestedBy === approvedBy && new Date().toISOString().slice(0, 10) >= from) throw new DomainError("APPROVAL_REQUIRED", "A different person must approve a refund", 403, { permission: "pos.refund_approve" });
}
