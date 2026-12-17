---
guideId: p-rx-verify
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: CLINICAL_PHARMACIST_ONLY
personas: [pharmacist]
lastVerified: origin/main@879d419
---

# Verify a prescription: confirm the medicine and quantity, then validate or reject (pharmacist only)

## 1. Outcome

- Who: Pharmacist with prescription-validation permission. Cashiers and assistants cannot do this step.
- Result: The prescription is validated and ready to dispense, or rejected with a recorded reason.

## 2. Where to start

- Path: Prescriptions › Verification
- Open shortcut: `/rx`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- The prescription was entered and shows in the Verification list.
- This guide describes the screens. Professional judgement and your pharmacy's procedures decide the outcome.

## 4. Steps

1. Select **Prescriptions**.
2. Select **Verification**.
3. Select **Open**. On the row of the prescription. _(applies when: `perm:rx.validate`)_
4. Check **Known allergies**. Read the allergies and the issues list shown on the page.
5. Select **Identify the medicine**. Only on lines that show **Needs a pharmacist to identify the medicine**: choose the actual medicine. _(applies when: `perm:rx.validate AND state:line=NEEDS_ID`)_
6. Select **Confirm quantity**. _(applies when: `perm:rx.validate`)_
7. Select **Validate prescription**. _(applies when: `perm:rx.validate AND state:rx=RECEIVED_OR_VALIDATING`)_
8. Select **Reject prescription**. Alternative to validating: enter the **Reason** and confirm. _(applies when: `perm:rx.validate AND state:rx=RECEIVED_OR_VALIDATING`)_

## 5. What can differ for you

- **Not a pharmacist** (`!perm:rx.validate`): The validate and reject buttons are not shown. Ask the pharmacist on duty.
- **Needs fixes** (`state:rx=VALIDATING`): The status **Needs fixes** means the page found problems to fix before validating.

## 6. What you should see when it worked

The status badge changes to "Validated" (or "Rejected"). A validated prescription offers the dispensing section.

## 7. Correct, cancel or reverse

- Validation has no undo button on this screen. A rejected prescription stays on record with its reason. If a validated prescription should not be dispensed, do not start dispensing; use the cancel step of the dispensing guide if one has begun.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| Reject needs a reason | The reason is required (at least 3 characters). | Write a short clear reason and confirm. |

## 9. Related, questions, version

- Related guides: `p-rx-intake`, `p-rx-dispense`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
