import { gs1CheckDigitValid, parseGs1 } from "../inventory";

/** contracts 1.56.0 types/gs1-serial: a scanned serialised pack. */
export interface ScannedPack { gtin: string; serial: string; lot: string; expiry: string; rawScan: string }
export type ScanProblem = "NOT_GS1" | "GTIN_MISSING" | "GTIN_CHECK_DIGIT" | "SERIAL_MISSING" | "LOT_MISSING" | "EXPIRY_MISSING" | "FIELD_TOO_LONG";

/** Reads a GS1 DataMatrix scan into a serialised pack, or lists every problem (all four elements are required for P01). */
export function readSerialScan(raw: string): { ok: true; pack: ScannedPack } | { ok: false; problems: ScanProblem[] } {
  const code = (raw ?? "").trim();
  if (!code || code.length > 200) return { ok: false, problems: ["NOT_GS1"] };
  const g = parseGs1(code);
  const problems: ScanProblem[] = [];
  if (!g.gtin && !g.serial && !g.lot && !g.expiry) return { ok: false, problems: ["NOT_GS1"] };
  if (!g.gtin) problems.push("GTIN_MISSING");
  else if (!/^\d{14}$/.test(g.gtin) || !gs1CheckDigitValid(g.gtin)) problems.push("GTIN_CHECK_DIGIT");
  if (!g.serial) problems.push("SERIAL_MISSING");
  if (!g.lot) problems.push("LOT_MISSING");
  if (!g.expiry) problems.push("EXPIRY_MISSING");
  if ((g.serial?.length ?? 0) > 20 || (g.lot?.length ?? 0) > 20) problems.push("FIELD_TOO_LONG");
  if (problems.length) return { ok: false, problems };
  return { ok: true, pack: { gtin: g.gtin!, serial: g.serial!, lot: g.lot!, expiry: g.expiry!, rawScan: code } };
}

export type PackState = "RECEIVED" | "IN_STOCK" | "DISPENSED" | "RETURNED" | "QUARANTINED" | "DESTROYED";
export type DispenseRefusal = "ALREADY_DISPENSED" | "QUARANTINED" | "DESTROYED" | "RETURNED_NOT_RESTOCKED" | "EXPIRED" | "VERIFICATION_FAILED" | "OTHER_BRANCH";

/**
 * P01 dispense decision (pure). A pack is dispensable only when it is in stock at this branch, not expired on the market day and not
 * failed by national verification. Expiry is compared as calendar dates (expiry day itself is still usable).
 */
export function decideDispense(p: { state: PackState; expiry: string; verification: string; branchId: string }, at: { today: string; branchId: string }): { ok: true } | { ok: false; reason: DispenseRefusal } {
  if (p.state === "DISPENSED") return { ok: false, reason: "ALREADY_DISPENSED" };
  if (p.state === "QUARANTINED") return { ok: false, reason: "QUARANTINED" };
  if (p.state === "DESTROYED") return { ok: false, reason: "DESTROYED" };
  if (p.state === "RETURNED") return { ok: false, reason: "RETURNED_NOT_RESTOCKED" };
  if (p.verification === "FAILED") return { ok: false, reason: "VERIFICATION_FAILED" };
  if (p.expiry < at.today) return { ok: false, reason: "EXPIRED" };
  if (p.branchId !== at.branchId) return { ok: false, reason: "OTHER_BRANCH" };
  return { ok: true };
}

/** Allowed manual state changes (receipt and dispense have their own paths). */
export const SERIAL_TRANSITIONS: Record<string, { from: PackState[]; to: PackState }> = {
  return: { from: ["DISPENSED"], to: "RETURNED" },
  restock: { from: ["RETURNED", "QUARANTINED"], to: "IN_STOCK" },
  quarantine: { from: ["IN_STOCK", "RECEIVED", "RETURNED"], to: "QUARANTINED" },
  destroy: { from: ["QUARANTINED", "RETURNED", "IN_STOCK"], to: "DESTROYED" },
};
