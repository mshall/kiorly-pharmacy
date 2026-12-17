---
guideId: p-rx-intake
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: CLINICAL_RECORD_WRITE
personas: [pharmacist, assistant]
lastVerified: origin/main@879d419
---

# Enter a prescription at the counter (paper, scan or transfer in)

## 1. Outcome

- Who: Pharmacist or assistant with prescription-intake permission.
- Result: The prescription is recorded and waits in the Verification list for a pharmacist.

## 2. Where to start

- Path: Prescriptions
- Open shortcut: `/rx`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- The prescription is in your hands or scanned. Entering it does not dispense anything.
- Use only your pharmacy's own records. Do not enter real patient data in a training account.

## 4. Steps

1. Select **Prescriptions**.
2. Select **New prescription**. _(applies when: `perm:rx.intake`)_
3. Fill in **Patient name**. Or pick an existing customer in the list above it. Add **Patient phone** and **Known allergies** if known. _(applies when: `perm:rx.intake`)_
4. Fill in **New prescriber**. Or pick a known prescriber. Add **Prescriber licence no.** if it is on the prescription. _(applies when: `perm:rx.intake`)_
5. Fill in **Issue date**. Then **Valid for (days)**, **Refills allowed** and **Priority** as written on the prescription. _(applies when: `perm:rx.intake`)_
6. Choose **Scan or photo of the prescription**. Optional: attach a photo or PDF of the paper prescription. Large photos are shrunk automatically. _(applies when: `perm:rx.intake`)_
7. Choose **Add a drug**. Search by name or barcode, then set **Qty** and **Directions** for each line. _(applies when: `perm:rx.intake`)_
8. Select **Save prescription**. _(applies when: `perm:rx.intake`)_

## 5. What can differ for you

- **Transfer in from another pharmacy** (`perm:rx.intake`): Open **Transfers**, select **Transfer in** and fill the sending pharmacy and the items.
- **No intake permission** (`!perm:rx.intake`): The new-prescription button is not shown. You can still read the list if your role allows.

## 6. What you should see when it worked

The prescription page opens for the new record with its status "Received".

## 7. Correct, cancel or reverse

- Before saving, remove a wrong line with the remove button on that line. After saving, a pharmacist can reject the prescription with a reason (see the verification guide).

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **Add at least one medicine before creating the prescription.** | No medicine was added. | Add at least one item. |
| **Quantity must be a whole number of 1 or more.** | The quantity is not a whole number of 1 or more. | Correct the quantity on the line and save again. |

## 9. Related, questions, version

- Related guides: `p-rx-verify`, `p-rx-dispense`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
