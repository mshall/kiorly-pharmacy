/** The one order in which a test reads an aggregate's outbox events back: delivery order = occurredAt, then id (the same tie-break as the delivery sweep, `findDueOrdered`). occurredAt alone is not a total order (millisecond precision). */
export const OUTBOX_ORDER = [{ occurredAt: "asc" as const }, { id: "asc" as const }];
