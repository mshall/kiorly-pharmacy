/**
 * Cross-product events added by the vertical world-class programme (contracts 1.56.0, v2-draft): SerialDispensed, InsuranceClaimStateChanged,
 * FormSubmitted. They are enqueued only when KX_EMIT_VERTICAL_EVENTS=true, because no Kiorex consumer accepts them yet (an unknown type would
 * fail delivery and dead-letter). The state change itself never depends on this switch.
 */
export const emitVerticalEvents = (env: NodeJS.ProcessEnv = process.env) => (env.KX_EMIT_VERTICAL_EVENTS ?? "").trim().toLowerCase() === "true";
