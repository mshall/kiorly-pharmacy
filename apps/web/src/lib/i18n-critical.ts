/**
 * KIORLY_I18N_FR_ES T3 hold (critical-keys.json, pharmacy-web). Clinical, consent, financial, legal and safety wording is never served in French or
 * Spanish until it is NATIVE_CRITICAL_APPROVED: those keys are removed from the fr/es resource trees, so i18next falls back to English (fr -> en -> ar).
 * A key is critical when its top-level namespace is listed, or when one of the words of its path matches a universal token class. The list errs on the side
 * of more copy staying in the source language. Removing an entry needs the domain owner.
 */
export const CRITICAL_NAMESPACES: ReadonlySet<string> = new Set(["dispensing", "controlled", "label", "receipt", "disp", "dispStatus", "ctl"]);

export const CRITICAL_TOKENS: ReadonlySet<string> = new Set([
  // consent
  "consent", "guardian", "majority", "privacy", "terms", "gdpr", "erasure", "deletion", "withdraw",
  // financial
  "price", "pricing", "invoice", "refund", "billing", "payment", "pay", "receipt", "deposit", "fee", "charge", "balance", "statement", "settlement", "commission", "tax", "vat", "credit", "topup", "subscription", "quote", "amountdue",
  // clinical
  "diagnosis", "prescription", "rx", "erx", "dose", "dosage", "allergy", "emergency", "discharge", "finding", "findings", "laterality", "medication", "dispense", "specimen", "referral", "abnormal", "vitals", "result", "results", "critical",
  // legal
  "legal", "liability", "disclaimer", "licence", "license", "compliance",
]);

const words = (segment: string): string[] => segment.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s_\-.]+/).map((w) => w.toLowerCase()).filter(Boolean);

/** `path` is the dotted key as used by t(), for example "pos.payment.title". */
export function isCriticalKey(path: string): boolean {
  const segs = path.split(".");
  if (CRITICAL_NAMESPACES.has(segs[0]!)) return true;
  for (const s of segs) {
    if (CRITICAL_TOKENS.has(s.toLowerCase())) return true;
    for (const w of words(s)) if (CRITICAL_TOKENS.has(w)) return true;
  }
  return false;
}

export type Tree = { [k: string]: string | Tree };

/** Copy of `tree` without critical leaves (prefix = dotted path of `tree` inside the full translation resource). Empty branches are dropped. */
export function stripCritical(tree: Tree, prefix = ""): Tree {
  const out: Tree = {};
  for (const [k, v] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") {
      if (!isCriticalKey(path)) out[k] = v;
    } else {
      const sub = stripCritical(v, path);
      if (Object.keys(sub).length) out[k] = sub;
    }
  }
  return out;
}

export const flattenKeys = (tree: Tree, prefix = ""): string[] => Object.entries(tree).flatMap(([k, v]) => (typeof v === "string" ? [prefix ? `${prefix}.${k}` : k] : flattenKeys(v, prefix ? `${prefix}.${k}` : k)));
