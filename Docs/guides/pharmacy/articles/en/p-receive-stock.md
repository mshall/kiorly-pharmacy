---
guideId: p-receive-stock
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: OPERATIONAL
personas: [assistant, pharmacist, manager]
lastVerified: origin/main@879d419
---

# Receive a delivery: lots, expiry, cold chain and the supplier invoice

## 1. Outcome

- Who: Assistant, pharmacist or manager with stock-receiving permission.
- Result: Each line becomes a lot with its expiry and cost in stock, linked to the purchase order or marked as a direct receipt.

## 2. Where to start

- Path: Receiving
- Open shortcut: `/receiving`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- Have the delivery note or invoice and the physical packs in hand.

## 4. Steps

1. Select **Receiving**.
2. Choose **Supplier**. For goods ordered earlier choose the **Purchase order**; otherwise **Direct receipt (no PO)**. _(applies when: `perm:inventory.receive`)_
3. Fill in **Supplier invoice no.**. Add **Invoice total** so the screen can show **Invoice difference**. _(applies when: `perm:inventory.receive`)_
4. Fill in **Scan barcode (GS1)**. Scan each pack, or use **Or search a product**. _(applies when: `perm:inventory.receive`)_
5. Fill in **Lot**. On each line check **Lot**, **Expiry**, **Qty** and **Unit cost** against the pack. _(applies when: `perm:inventory.receive`)_
6. Fill in **Temperature (°C)**. Only for cold-chain products: enter the temperature measured at delivery. _(applies when: `perm:inventory.receive AND state:line=COLD_CHAIN`)_
7. Select **Confirm receipt**. The button waits until **Ready to receive**. _(applies when: `perm:inventory.receive`)_

## 5. What can differ for you

- **Split delivery** (`state:invoice=ALREADY_RECEIVED`): If goods of one invoice arrive in parts, fill **Split delivery: why is this invoice received again?**. A repeated supplier invoice number is otherwise refused.
- **Cold chain** (`state:line=COLD_CHAIN`): A reading outside 2–8 °C puts the lot in quarantine.

## 6. What you should see when it worked

"Stock received" appears and the list empties for the next delivery. The new lots show in Inventory with their expiry.

## 7. Correct, cancel or reverse

- Before confirming, remove a wrong line. After confirming, a wrong quantity is corrected with a stock adjustment and a reason (see the stock alerts guide); a damaged or wrong delivery goes back with a return to supplier.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| This supplier invoice number was already received | A duplicate invoice is blocked to prevent receiving the same goods twice. | Check the earlier receipt first. Use the split-delivery reason only if the goods really arrive in parts. |
| **{{count}} line(s) need details** | A line is missing lot, expiry, cost or temperature. | Fill the missing details on the highlighted lines. |

## 9. Related, questions, version

- Related guides: `p-stock-alerts`, `p-purchasing`, `p-barcode-scan`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
