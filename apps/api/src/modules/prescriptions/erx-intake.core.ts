import { FAILSAFE_DEFAULTS, resolveValidityDays } from "@kiorex/erx-core";
/**
 * eRx P0-5 / P0-6 pure mapping (no I/O, unit tested): what a PrescriptionIssued event (contracts 1.15.0) or a Kiorex order intent
 * `prescription` block says becomes the Rx header and lines the pharmacist validates. Legacy events (no prescriber, no validity,
 * no quantitySource) keep their old behaviour; nothing here invents data that the issuer did not send.
 */

/** NEEDS_HUMAN default (market policy): applied only when the issuer stated no validity at all. */
/** Founder 30 Nov 2026: the default validity is 14 days (was 30) and is configurable per organisation (`Tenant.settings.erxValidityDays`, 1 to 90). */
export const DEFAULT_RX_VALIDITY_DAYS: number = FAILSAFE_DEFAULTS.validityDays;

/** Validity in days for an organisation: its own setting, else the default. A bad stored value is ignored (never longer than the bounds). */
export function rxValidityDaysFor(settings: unknown): number {
  const orgDays = settings && typeof settings === "object" ? (settings as Record<string, unknown>).erxValidityDays : undefined;
  return resolveValidityDays({ orgDays, marketDays: platformDefaultDays() }).days;
}
/** Optional deploy-level default set by platform ops (env `ERX_VALIDITY_DAYS_DEFAULT`, 1 to 90); unset or invalid means the built-in default. */
function platformDefaultDays(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const n = Number(env.ERX_VALIDITY_DAYS_DEFAULT);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? n : undefined;
}
const DAY = 86_400_000;

export type QuantitySource = "PRESCRIBER" | "DERIVED" | "UNSPECIFIED" | "LEGACY";

export interface ErxPrescriberIn {
  id?: string; name?: string; nameAr?: string; licenceNo?: string; licenceVerified?: boolean; profession?: string; specialty?: string;
  facility?: { id?: string; name?: string; nameAr?: string };
}

export interface PrescriberHeader {
  prescriberName: string | null;
  prescriberLicenceNo: string | null;
  prescriberVerifiedBadge: boolean;
  prescriberFacility: string | null;
  prescriberMeta: Record<string, unknown> | null;
}

const clean = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * `legacyFallback` is used only when the source sent NO prescriber block (old events): a clearly labelled placeholder, as before.
 * When a block is present its fields are stored as sent; a missing licence stays null so the pharmacist cannot validate until it is entered.
 */
export function mapPrescriber(p: ErxPrescriberIn | undefined | null, legacyFallback: { name: string; licenceNo: string | null; badge: boolean }): PrescriberHeader {
  const hasBlock = !!p && (clean(p.name) || clean(p.licenceNo) || clean(p.facility?.name));
  if (!hasBlock) return { prescriberName: legacyFallback.name, prescriberLicenceNo: legacyFallback.licenceNo, prescriberVerifiedBadge: legacyFallback.badge, prescriberFacility: null, prescriberMeta: null };
  const meta: Record<string, unknown> = {};
  for (const k of ["id", "nameAr", "profession", "specialty"] as const) if (clean(p![k])) meta[k] = clean(p![k]);
  if (typeof p!.licenceVerified === "boolean") meta.licenceVerified = p!.licenceVerified;
  if (p!.facility && (clean(p!.facility.id) || clean(p!.facility.nameAr))) meta.facility = { ...(clean(p!.facility.id) ? { id: clean(p!.facility.id) } : {}), ...(clean(p!.facility.nameAr) ? { nameAr: clean(p!.facility.nameAr) } : {}) };
  return {
    prescriberName: clean(p!.name) ?? legacyFallback.name,
    prescriberLicenceNo: clean(p!.licenceNo),
    // a real block must say the licence is verified; absent flag = not verified (the pharmacist checks the licence)
    prescriberVerifiedBadge: p!.licenceVerified === true,
    prescriberFacility: clean(p!.facility?.name),
    prescriberMeta: Object.keys(meta).length ? meta : null,
  };
}

export type ValiditySource = "EVENT" | "EVENT_DAYS" | "MARKET_DEFAULT";

/** The real validUntil wins; else issuedAt + validityDays; else the market default window (marked as such). */
export function mapValidity(v: { validUntil?: string; validityDays?: number }, issuedAt: Date, defaultDays = DEFAULT_RX_VALIDITY_DAYS): { validUntil: Date; validUntilSource: ValiditySource } {
  if (v.validUntil) {
    const d = new Date(v.validUntil);
    if (!Number.isNaN(d.getTime())) return { validUntil: d, validUntilSource: "EVENT" };
  }
  if (typeof v.validityDays === "number" && v.validityDays > 0) return { validUntil: new Date(issuedAt.getTime() + v.validityDays * DAY), validUntilSource: "EVENT_DAYS" };
  return { validUntil: new Date(issuedAt.getTime() + defaultDays * DAY), validUntilSource: "MARKET_DEFAULT" };
}

/**
 * Quantity from the event. UNSPECIFIED (or an order-intent line with no quantity) is stored as the placeholder 1 but flagged UNSPECIFIED:
 * the Rx cannot validate until a pharmacist confirms the real quantity. An absent source is a legacy event (kept as before, warned when it is the old placeholder 1).
 */
export function mapQuantity(q: number | undefined | null, source: string | undefined | null): { quantity: number; quantitySource: QuantitySource } {
  const n = typeof q === "number" && Number.isFinite(q) && q > 0 ? Math.ceil(q) : null;
  if (source === "UNSPECIFIED" || n === null) return { quantity: n ?? 1, quantitySource: "UNSPECIFIED" };
  if (source === "PRESCRIBER" || source === "DERIVED") return { quantity: n, quantitySource: source };
  return { quantity: n, quantitySource: "LEGACY" };
}

/** Directions text from the structured item (dose, frequency, duration). */
export function directionsOf(it: { dose?: string; frequency?: string; durationDays?: number; route?: string }): string | undefined {
  const parts = [clean(it.dose), clean(it.route), clean(it.frequency), typeof it.durationDays === "number" ? `${it.durationDays} d` : null].filter((x): x is string => !!x);
  return parts.length ? parts.join(" · ") : undefined;
}

/** One line of the signed prescription as the Kiorex order intent carries it (OpenAPI OrderIntent.prescription.lines). */
export interface SignedRxLine {
  name: string; activeIngredient?: string; strength?: string; form?: string; route?: string; dose?: string; frequency?: string;
  durationDays?: number; quantity?: number; quantityUnit?: string; refills?: number; quantitySource?: string;
}

/**
 * P0-6 guard: an ordered Rx-only product must be covered by a line of the SIGNED prescription (same ingredient, and the same strength when both sides state one).
 * When the signed lines do not name ingredients we cannot prove a mismatch and let the pharmacist decide.
 */
export function skuCoveredBySignedLines(drug: { activeIngredient: string; strength: string }, lines: SignedRxLine[]): boolean {
  const named = lines.filter((l) => clean(l.activeIngredient));
  if (named.length < lines.length) return true;
  const ing = drug.activeIngredient.trim().toLowerCase().replace(/\s+/g, " ");
  const str = (x: string) => x.trim().toLowerCase().replace(/\s+/g, "").replace(/milligrams?|mgs?$/, "mg").replace(/micrograms?|mcg|µg/g, "mcg");
  return named.some((l) => l.activeIngredient!.trim().toLowerCase().replace(/\s+/g, " ") === ing && (!clean(l.strength) || !clean(drug.strength) || str(l.strength!) === str(drug.strength)));
}

const SUBSTITUTION = ["ALLOWED", "NOT_ALLOWED"];
const MED_CLASSES = ["ORDINARY", "PRESCRIPTION_ONLY", "RESTRICTED", "CONTROLLED", "NARCOTIC", "PSYCHOTROPIC", "SPECIAL_FORM", "ADDITIONAL_APPROVAL"];
/**
 * WP5: what the issued line tells the pharmacy about entitlement, substitution and class. Only what the issuer actually sent is stored; an absent or unrecognised value is
 * null (= unknown), never a default. Today's events (contracts 1.84.0) carry `refills` and `controlled` only; `substitutionAllowed` (boolean) and `medicationClass`
 * are read when a newer issuer adds them (rx.v2 signed content has both). A controlled line is CONTROLLED whatever else is sent.
 */
export function wp5LineFacts(it: { refills?: number; controlled?: boolean }, index: number): { lineNo: number; refills: number | null; substitutionPermission: string | null; medicationClass: string | null } {
  const raw = it as { substitutionAllowed?: unknown; substitutionPermission?: unknown; medicationClass?: unknown };
  const perm = typeof raw.substitutionAllowed === "boolean" ? (raw.substitutionAllowed ? "ALLOWED" : "NOT_ALLOWED") : typeof raw.substitutionPermission === "string" && SUBSTITUTION.includes(raw.substitutionPermission) ? raw.substitutionPermission : null;
  const cls = it.controlled ? "CONTROLLED" : typeof raw.medicationClass === "string" && MED_CLASSES.includes(raw.medicationClass) ? raw.medicationClass : null;
  return { lineNo: index + 1, refills: typeof it.refills === "number" && Number.isSafeInteger(it.refills) && it.refills >= 0 ? it.refills : null, substitutionPermission: perm, medicationClass: cls };
}
