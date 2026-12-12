# e-Prescription dispensing trust (WP5)

Evidence labels: BUILT, FIXTURE_TESTED, OFF, UNVERIFIED, NEEDS_HUMAN. Everything below is OFF by default.

## Flags (environment, default OFF)
| Variable | Effect |
|---|---|
| `ERX_ENTITLEMENT_LEDGER` | Reserve, commit and release dispensing entitlement on the ledger. If the ledger is unreachable, dispensing is blocked (503), never allowed. |
| `ERX_SUBSTITUTION_POLICY` | Substitution needs the signed-line permission and the country policy; prescribed and dispensed are stored separately. |
| `ERX_DELIVERY_POLICY` | Delivery of prescriptions needs a policy allow; controlled classes are never delivered; handover needs a 6-digit OTP. |
| `ERX_COUNTRY_POLICY` | JSON per market. Stand-in until the WP7 policy engine is vendored. Unknown market means deny. |
| `ERX_LEDGER_URL`, `ERX_LEDGER_SECRET`, `ERX_LEDGER_CLIENT_KEY` | Remote ledger (HMAC signed). Without them the local Postgres ledger is used. |

## Ledger (FIXTURE_TESTED)
Per prescription and per line: authorised, dispensed, reserved, remaining. Operations register, reserve, commit, release, correct. Each runs in one transaction with a row lock, so N parallel callers give exactly one winner. Every call takes an idempotency key; a repeat replays the first result and a changed payload is refused. The journal is append-only (database trigger). Reservations expire. A refill needs the previous fill committed and the interval elapsed. Contract: `kiorly-entitlement-ledger.v1` in kiorly-contracts.

## Order of steps
Inventory reservation, entitlement reservation, payment authorisation, dispensing and handover are separate. The entitlement is committed before payment capture. Payment never authorises dispensing. If a later step fails, the entitlement is corrected and the refund path runs.

## Limits (disclosed to the pharmacist on screen)
There is no national registry. The duplicate check returns UNAVAILABLE, never CLEAR. Dispensing outside the network is not prevented.
The certificate and timestamp checks are UNKNOWN until WP1/WP4 supply evidence, so the panel cannot show green yet.
Only an owner or licensed pharmacist (`dispense.signoff`) approves dispensing.

## Screens
Web: `/rx/workstation` (scan or paste, eight-check panel, prescriber evidence, alerts, remaining quantity, clarification request; links to the existing dispensing screen for partial fill, substitution and counselling). Arabic and English, RTL.

## Shared ledger, tenant attribution and scope
The entitlement and its lines are shared across pharmacies by design (one record per prescription). Reservations and journal rows carry `tenantId` (the acting pharmacy tenant, from `pharmacyRef`; null for system operations such as register and expiry). Only the entitlement service (`modules/dispensing/entitlement`) may read or write these tables; a unit test fails if any other module does.
This database ledger covers pharmacies on Kiorly Pharmacy only (closed network, matrix PH-05/PH-06). The authoritative cross-product ledger should live behind the Platform verification gateway.
