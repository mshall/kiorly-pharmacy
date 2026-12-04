/**
 * P05 entry checks only (plausibility of a typed reading, never a clinical interpretation; reference ranges and templates come from the clinical pharmacist
 * advisor, NH-PH-002). Returns the cleaned values or the list of problems.
 */
export type ServiceKind = "MEDICATION_REVIEW" | "BLOOD_PRESSURE" | "GLUCOSE" | "COUNSELLING";
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
export function checkServiceValues(kind: ServiceKind, v: Record<string, unknown>): { ok: true; values: Record<string, unknown> } | { ok: false; problems: string[] } {
  const p: string[] = [];
  if (kind === "BLOOD_PRESSURE") {
    const s = num(v.systolic), d = num(v.diastolic), pulse = v.pulse === undefined ? undefined : num(v.pulse);
    if (s === null || s < 50 || s > 300) p.push("SYSTOLIC_IMPLAUSIBLE");
    if (d === null || d < 20 || d > 200) p.push("DIASTOLIC_IMPLAUSIBLE");
    if (s !== null && d !== null && d >= s) p.push("DIASTOLIC_NOT_BELOW_SYSTOLIC");
    if (pulse === null || (pulse !== undefined && (pulse < 20 || pulse > 250))) p.push("PULSE_IMPLAUSIBLE");
    return p.length ? { ok: false, problems: p } : { ok: true, values: { systolic: s, diastolic: d, ...(pulse !== undefined ? { pulse } : {}), arm: v.arm === "LEFT" || v.arm === "RIGHT" ? v.arm : undefined } };
  }
  if (kind === "GLUCOSE") {
    const g = num(v.mgdl);
    if (g === null || g < 10 || g > 1000) p.push("GLUCOSE_IMPLAUSIBLE");
    if (!["FASTING", "RANDOM", "POST_MEAL"].includes(String(v.timing))) p.push("GLUCOSE_TIMING_REQUIRED");
    return p.length ? { ok: false, problems: p } : { ok: true, values: { mgdl: g, timing: v.timing } };
  }
  if (kind === "MEDICATION_REVIEW") {
    const meds = num(v.medicinesReviewed);
    const issues = Array.isArray(v.issues) ? v.issues.filter((x) => typeof x === "string" && x.trim()).map((x) => String(x).slice(0, 300)) : [];
    const actions = Array.isArray(v.actions) ? v.actions.filter((x) => typeof x === "string" && x.trim()).map((x) => String(x).slice(0, 300)) : [];
    if (meds === null || meds < 1 || meds > 60 || !Number.isInteger(meds)) p.push("MEDICINES_COUNT_REQUIRED");
    return p.length ? { ok: false, problems: p } : { ok: true, values: { medicinesReviewed: meds, issues, actions, prescriberContacted: v.prescriberContacted === true } };
  }
  const topics = Array.isArray(v.topics) ? v.topics.filter((x) => typeof x === "string" && x.trim()).map((x) => String(x).slice(0, 120)) : [];
  if (!topics.length) p.push("TOPICS_REQUIRED");
  return p.length ? { ok: false, problems: p } : { ok: true, values: { topics } };
}
