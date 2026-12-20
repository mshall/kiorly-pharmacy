// The ONLY file that writes the previous brand spelling: values the control plane and the pinned @kiorly/contracts catalogue still key on.
// Delete the pairs when the contracts 2.0.0 / engines 1.0.0 libs cutover lands (a separate PR).

/** Stored (control-plane) key of the orders module flag; the Kiorly-named alias `pharmacy.kiorly_orders` resolves to it (FLAG_ALIASES). */
export const ORDERS_FLAG_STORED_KEY = "pharmacy.kiorex_orders" as const;

/** providerOnboarding OperatingMode and the reference-feed contract id as the pinned @kiorly/contracts / engines validate them. */
export const OPERATING_MODE_MARKETPLACE = "KIOREX_MARKETPLACE" as const;
export const OPERATING_MODE_STANDALONE = "KIORLY_STANDALONE" as const;
export const REFERENCE_FEED_CONTRACT = "kiorex.reference-feed.v1" as const;
