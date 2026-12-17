---
guideId: p-purchasing
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: OPERATIONAL_FINANCIAL
personas: [manager, chain_ops]
lastVerified: origin/main@879d419
---

# Reorder from suppliers: suggestions, purchase orders, receipt matching and supplier returns

## 1. Outcome

- Who: Manager or purchasing role with purchase-order permission; approving supplier changes needs approval permission.
- Result: Purchase orders are created from low-stock suggestions, sent to the supplier, received into stock and matched with the invoice.

## 2. Where to start

- Path: Purchasing › Reorder suggestions
- Open shortcut: `/purchasing`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- Suppliers exist (add them under Suppliers). Min and max levels per product drive the suggestions.

## 4. Steps

1. Select **Purchasing**.
2. Select **Reorder suggestions**. _(applies when: `perm:po.write`)_
3. Select **Select all suggestions**. Or tick only the suggestions you want. **Set min/max for a product** changes a product's min and max. _(applies when: `perm:po.write`)_
4. Select **Create purchase orders**. _(applies when: `perm:po.write`)_
5. Select **Purchase orders**. Open the purchase orders list, then send an order with **Send via WhatsApp** or **Send via email**. _(applies when: `perm:po.write`)_
6. Select **Approve changes**. If the supplier proposed changes through their link, approve or reject them here. _(applies when: `perm:po.approve AND flag:pharmacy.supplier_order_link`)_
7. Select **Receiving**. Receive the goods against the order (see the receiving guide). _(applies when: `perm:inventory.receive`)_
8. Select **Three-way match**. Compare ordered, received and invoiced. If they differ, **Accept variance** needs a written reason that goes to the audit log. _(applies when: `perm:po.write`)_
9. Select **Return to supplier**. For goods going back: in Inventory open the lot and enter a reason. Returns are listed under **Supplier returns**. _(applies when: `perm:inventory.adjust`)_

## 5. What can differ for you

- **Lite plan** (`state:plan=LITE`): **Purchase orders, supplier credit and auto-reorder are part of the Pro plan. Recalls and receiving are always available.**
- **Supplier link off** (`!flag:pharmacy.supplier_order_link`): **Supplier order links are off for this pharmacy (pharmacy.supplier_order_link).**

## 6. What you should see when it worked

"Purchase orders created" appears and each order is listed with its status (draft, sent, partly received, received).

## 7. Correct, cancel or reverse

- A draft order can be cancelled from its row. A sent order can have its supplier link withdrawn with **Withdraw link** (a reason is required) and a new link sent.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **Nothing needs reordering** | Every product is above its minimum. | Nothing to order now. Check min levels if you expected suggestions. |
| **Does not add up** | Ordered, received and invoiced quantities or prices differ. | Check the delivery and the invoice with the supplier before accepting a variance. |

## 9. Related, questions, version

- Related guides: `p-receive-stock`, `p-transfers`, `p-stock-alerts`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
