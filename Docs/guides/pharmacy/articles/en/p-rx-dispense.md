---
guideId: p-rx-dispense
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: CLINICAL_PHARMACIST_ONLY
personas: [pharmacist, cashier]
lastVerified: origin/main@879d419
---

# Dispense a validated prescription: substitution, partial fill, sign-off and hand-over

## 1. Outcome

- Who: Cashier or assistant can reserve stock and complete after sign-off; only a pharmacist decides substitutions and signs off.
- Result: Stock is reserved, safety checks are recorded, a pharmacist signs off, and the medicine is handed over with labels printed.

## 2. Where to start

- Path: Prescriptions › All prescriptions
- Open shortcut: `/rx/<prescription id>`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- The prescription is validated (or partly dispensed). A shift is not needed for dispensing.
- Controlled medicines need the collector's ID recorded before sign-off and hand-over.

## 4. Steps

1. Select **Prescriptions**.
2. Select **Open**. Open the validated prescription from the list.
3. Choose **Product to dispense**. Keep the prescribed product, or pick another listed product. A substitute needs the tick below and a pharmacist's decision. _(applies when: `perm:dispense.create`)_
4. Tick **Patient consents to this substitution (pharmacist decision)** when it applies. Tick only after the patient has agreed. This is a pharmacist decision. _(applies when: `perm:dispense.signoff AND state:substitute=true`)_
5. Fill in **Qty**. For a partial fill, enter less than the remaining quantity and fill in **Reason for partial fill**. _(applies when: `perm:dispense.create`)_
6. Select **Run safety checks and reserve stock**. _(applies when: `perm:dispense.create`)_
7. Check **Safety checks**. Read every check. A blocking result must be resolved before sign-off. A pharmacist can use **Override** on checks that allow it, with a reason that is recorded under their name.
8. Select **Save recipient**. For controlled medicines: choose who receives the medicine, the collector's name and ID, then save. Only the last 4 characters of the ID are kept. _(applies when: `state:controlled=true`)_
9. Select **Sign off as pharmacist**. _(applies when: `perm:dispense.signoff`)_
10. Choose **Payment method**. Record how the customer paid for the pharmacy's records. _(applies when: `perm:dispense.complete AND state:dispensing=SIGNED_OFF`)_
11. Select **Dispense**. _(applies when: `perm:dispense.complete AND state:dispensing=SIGNED_OFF`)_
12. Select **Print labels**. _(applies when: `perm:dispense.complete`)_

## 5. What can differ for you

- **Not a pharmacist** (`!perm:dispense.signoff`): The sign-off card says **Only a licensed pharmacist can sign off.**. A pharmacist must sign before you can complete.
- **Partly dispensed** (`state:rx=PARTIALLY_DISPENSED`): The prescription status is **Partly dispensed**. It appears under **Owed (partial)**. Open it later to dispense what is owed with the same steps.
- **E-prescriptions** (`flag:pharmacy.inbound_inbox_erx`): Whether partial fills are allowed for e-prescriptions is a pharmacy setting (**Partial dispensing of e-prescriptions**): allowed, allowed with a reason, or not allowed.

## 6. What you should see when it worked

A "Dispensed" card appears with the receipt and the stepper reaches its last stage; the prescription status becomes Dispensed (or Partly dispensed).

## 7. Correct, cancel or reverse

- Before hand-over, use **Cancel dispensing** on the dispensing: reserved stock is released and the prescription returns to the queue. If a reserved lot was blocked (recall, quarantine, expiry), use **Re-pick lots**.
- After hand-over there is no undo here. Returns are handled through the sales history (see the receipt guide).

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **The patient must consent to the substitution.** | A substitute was chosen without the patient's consent recorded. | Ask the patient; tick the consent only if they agree, or go back to the prescribed product. |
| **Only a pharmacist can decide a substitution.** | Only a pharmacist can decide a substitution. | Ask the pharmacist on duty to continue. |
| **A reserved lot was blocked (recall, quarantine or expiry). Pick other lots.** | A reserved lot was blocked after reservation. | Select the re-pick button and choose other lots. |

## 9. Related, questions, version

- Related guides: `p-rx-verify`, `p-pos-receipt-return`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
