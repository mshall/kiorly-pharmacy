---
guideId: p-stock-alerts
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: CLINICAL_SAFETY_STOCK
personas: [pharmacist, manager]
lastVerified: origin/main@879d419
---

# Watch expiry and low stock, quarantine a lot, write off, and enter a recall

## 1. Outcome

- Who: Pharmacist or manager. Quarantine and write-off need the quarantine or adjustment permission; recalls need the recall permission.
- Result: Expired and recalled lots are blocked from sale and dispensing, and the actions are recorded.

## 2. Where to start

- Path: Inventory
- Open shortcut: `/inventory`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- Alerts also arrive under Notifications for roles that can read them.

## 4. Steps

1. Select **Inventory**.
2. Select **Expiry**. Lots are grouped by how soon they expire (**Within 30 days**, **31–60 days**, **61–90 days**, **Expired**). The page offers **Below minimum only** to see items under their minimum.
3. Select **Run expiry sweep and alerts**. Marks expired lots and raises alerts. A message says how many. _(applies when: `perm:inventory.adjust`)_
4. Select **Quarantine**. On the lot's row. **Release** returns it to sale after checking. _(applies when: `perm:inventory.quarantine`)_
5. Select **Write off**. Enter the quantity and the reason. A controlled medicine needs a second staff member. _(applies when: `any(perm:inventory.quarantine | perm:inventory.adjust)`)_
6. Select **Adjust / damage**. For damage or a wrong count: the quantity change can be negative; the screen previews **On hand** after it. _(applies when: `perm:inventory.adjust`)_
7. Select **Purchasing**. _(applies when: `perm:supplier.read`)_
8. Select **Enter recall notice**. Open **Recalls** first. Enter the supplier's lot numbers as printed. Matching lots are blocked in all branches. _(applies when: `perm:recall.manage`)_

## 5. What can differ for you

- **Cold-chain excursion** (`perm:inventory.quarantine`): **Log temperature**: a reading outside the allowed range quarantines the lot (**Outside 2–8 °C quarantines the lot**).
- **No permission** (`!perm:inventory.adjust`): Buttons you cannot use are hidden. Tell a pharmacist or manager about any expired or recalled lot you find on the shelf.

## 6. What you should see when it worked

"Saved" appears; the lot's status changes (quarantined, blocked or expired) and it can no longer be picked for sale or dispensing.

## 7. Correct, cancel or reverse

- **Release** lifts a quarantine. A recall is lifted with **Lift recall** once the supplier clears it. Write-offs and adjustments are movements in the journal: a wrong one is corrected by a new adjustment with a reason, never deleted.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **A reserved lot was blocked (recall, quarantine or expiry). Pick other lots.** | A lot reserved for a dispensing was blocked meanwhile. | Open the prescription and re-pick lots. |
| **You can remove at most {{n}}: that is all this lot has on hand.** | The adjustment removes more than is on hand. | Enter a smaller quantity, or check the lot. |

## 9. Related, questions, version

- Related guides: `p-receive-stock`, `p-purchasing`, `p-stock-count`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
