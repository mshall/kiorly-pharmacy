---
guideId: p-pos-sale
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: FINANCIAL
personas: [cashier, assistant, pharmacist]
lastVerified: origin/main@879d419
---

# Ring up a sale at the till: shift, scan, pay, complete

## 1. Outcome

- Who: Cashier, assistant or pharmacist with point-of-sale permission.
- Result: A completed sale with a receipt number, stock reduced and the payments you entered recorded against the open shift.

## 2. Where to start

- Path: Point of sale
- Open shortcut: `/pos`
- On a phone or tablet: The till is a touch-first web app and works on a tablet. Use a desktop or tablet at the counter; a phone is possible but small.

## 3. Before you begin

- Open a shift before selling (**Open a shift to start selling.**). Opening one needs the shift permission.
- Prescription-only and controlled medicines are not sold here: dispense them from the prescription screen.

## 4. Steps

1. Select **Point of sale**.
2. Select **Open shift**. Enter the **Opening cash float** and confirm. _(applies when: `perm:pos.shift AND state:shift=NONE`)_
3. Fill in **Scan barcode or type a name**. Scan the barcode, or type part of the name and pick the product. Repeat for each item. _(applies when: `perm:pos.sell`)_
4. Fill in **Coupon code**. Optional: type a coupon and select **Apply**. _(applies when: `perm:pos.sell`)_
5. Select **Pay**. The shortcut F9 does the same. _(applies when: `perm:pos.sell`)_
6. Choose **Payment method**. _(applies when: `perm:pos.sell`)_
7. Fill in **Amount**. Select **Exact** to fill the amount due, then **Add payment**. Repeat for a split payment. _(applies when: `perm:pos.sell`)_
8. Select **Complete sale**. Only when **Due** reaches zero. _(applies when: `perm:pos.sell`)_
9. Select **New sale**. _(applies when: `perm:pos.sell`)_

## 5. What can differ for you

- **Card, wallet and other methods** (`perm:pos.sell`): The till records the method and amount you enter. It does not charge a card terminal from this screen: take the card payment on your own terminal first, then enter it here. The payment methods listed are Cash, Card, InstaPay, Fawry, Wallet, Customer credit and Loyalty points (when the customer has points).
- **Insured sale** (`flag:pharmacy.insurer_claims`): An **Insurance** option appears when insurance claims are switched on. Choose the customer first.
- **Hold a cart** (`perm:pos.sell`): **Hold cart** saves the basket; find it again under **Held carts** and select **Resume**.

## 6. What you should see when it worked

A "Sale complete" window shows the receipt preview with the receipt number and the change due.

## 7. Correct, cancel or reverse

- Before completing, remove an item with the quantity buttons or clear the cart, or remove a payment from the list. After completing, use the sales list to return, exchange or void (see the receipt guide); returns and voids need manager approval.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **Barcode not found** | The barcode is not in the catalogue. | Search by name instead. If the product is new, ask the person who manages the catalogue. |
| **This item needs a prescription. Use the Rx queue.** | The item needs a prescription. | Dispense it from the prescription screen instead. |
| **Open a shift first.** | No shift is open. | Open a shift (needs the shift permission) and try again. |

## 9. Related, questions, version

- Related guides: `p-pos-offline-uncertain`, `p-pos-receipt-return`, `p-shift-close`, `p-barcode-scan`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
