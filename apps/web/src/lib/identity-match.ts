/** Request builder for POST /customers/identity/match (the "possible existing customers" panel). Pure, so it is unit tested. */
export interface IdentityForm { displayName: string; phone: string; nationalId: string; dateOfBirth: string; gender: string }
export interface IdentityMatchBody { name?: string; phone?: string; nationalId?: string; dateOfBirth?: string; gender?: string }

const digits = (s: string) => s.replace(/[^\d٠-٩۰-۹]/g, "");

/** null until the form carries enough to search: a 14 digit national id, or at least two of name (3+ chars), phone (9+ digits) and date of birth. */
export function identityMatchBody(f: IdentityForm): IdentityMatchBody | null {
  const name = f.displayName.trim().length >= 3 ? f.displayName.trim() : undefined;
  const phone = digits(f.phone).length >= 9 ? f.phone.trim() : undefined;
  const nationalId = digits(f.nationalId).length === 14 ? f.nationalId.trim() : undefined;
  const dateOfBirth = /^\d{4}-\d{2}-\d{2}$/.test(f.dateOfBirth) ? f.dateOfBirth : undefined;
  const informative = [name, phone, dateOfBirth].filter(Boolean).length;
  if (!nationalId && informative < 2) return null;
  return { name, phone, nationalId, dateOfBirth, gender: f.gender === "F" || f.gender === "M" ? f.gender : undefined };
}

export type IdentityOutcome = "VERIFIED_EXISTING" | "POSSIBLE_MATCH" | "CONFLICT" | "NO_MATCH" | "INSUFFICIENT_INFO";
export interface IdentityCandidate { id: string; customerNo: string | null; outcome: IdentityOutcome; score: number; birthYear: number | null; reasons: Array<{ attribute: string; result: "agree" | "disagree" | "partial" | "missing" }>; masked: { name: string | null; phone: string | null; nationalId: string | null } }
export interface IdentityMatchResponse { outcome: IdentityOutcome; candidates: IdentityCandidate[] }
