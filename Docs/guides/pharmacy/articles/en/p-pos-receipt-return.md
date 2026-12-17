---
guideId: p-pos-receipt-return
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: FINANCIAL
personas: [cashier, manager]
lastVerified: origin/main@879d419
---

# Reprint a receipt, then return, exchange or void a sale

## 1. Outcome

- Who: Cashier for reprints; return, exchange and void need manager approval.
- Result: The receipt is printed from the browser, or the sale is corrected with a recorded return, exchange or void.

## 2. Where to start

- Path: Point of sale › Sales
- Open shortcut: `/pos`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- The sale belongs to the current shift's list. There is no printer setup screen in the app: printing uses your browser's print dialog, so choose the receipt printer there.

## 4. Steps

1. Select **Point of sale**.
2. Select **Print receipt**. On the sale's row. Your browser's print dialog opens: pick the printer and print.
3. Select **Print receipt (80 mm)**. Right after a sale you can also use **Print receipt (80 mm)** or **Print A4 invoice** in the completion window.
4. Select **Return**. Choose the items coming back. Manager approval is requested. _(applies when: `perm:pos.sell`)_
5. Select **Exchange**. _(applies when: `perm:pos.sell`)_
6. Select **Void**. The whole sale is cancelled and every item goes back to stock. Confirm with **Void sale**. _(applies when: `perm:pos.sell`)_

## 5. What can differ for you

- **Manager approval** (`!perm:pos.refund_approve`): **Returns and voids need manager approval.** A manager enters their email and password in the **Manager approval** window; a manager signed in does not need to.
- **Partly returned** (`state:sale=PARTIALLY_RETURNED`): The sale shows **Partly returned** and cannot be voided as a whole.

## 6. What you should see when it worked

A reprint opens the print dialog with the receipt. A return, exchange or void shows "Saved" and the sale's status changes in the list.

## 7. Correct, cancel or reverse

- A void or return cannot be undone from this screen. If it was a mistake, ring up a new sale for the same items and tell your manager so the record is explained.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| Nothing prints | The browser blocked the print window or no printer is chosen in its print dialog. | Allow pop-ups for this site, pick the printer in the print dialog and try again. |

## 9. Related, questions, version

- Related guides: `p-pos-sale`, `p-shift-close`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
