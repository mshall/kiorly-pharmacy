/** Per-line return refund, as the API computes it (pos.service returnItems): unit price less the line discount per unit, times the quantity, to cents. */
export const lineRefund = (l: { unitPrice: string; discount: string; quantity: number }, qty: number) => Math.round((Number(l.unitPrice) - Number(l.discount) / l.quantity) * qty * 100) / 100;
/** Only plain OTC stock goes back on the shelf: prescription-only, controlled and cold-chain lines are refused by the API (NOT_RESTOCKABLE). */
export const restockable = (d?: { rxOnly?: boolean; controlledSchedule?: string; coldChain?: boolean }) => !d || (!d.rxOnly && (d.controlledSchedule ?? "NONE") === "NONE" && !d.coldChain);
