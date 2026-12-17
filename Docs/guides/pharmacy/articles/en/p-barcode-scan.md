---
guideId: p-barcode-scan
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: OPERATIONAL
personas: [cashier, assistant, pharmacist]
lastVerified: origin/main@879d419
---

# Scan a barcode at the till, at receiving and in the catalogue

## 1. Outcome

- Who: Anyone selling or receiving stock.
- Result: The product is found; at receiving, a GS1 barcode also fills lot and expiry for you to check.

## 2. Where to start

- Path: Point of sale
- Open shortcut: `/pos  ·  /receiving  ·  /catalogue`
- On a phone or tablet: A hardware scanner that types like a keyboard works in the scan box on any device. On a phone you can type the number instead.

## 3. Before you begin

- Click or tap in the scan box first so the scanner types into it. The box is focused automatically on the till.

## 4. Steps

1. Fill in **Scan barcode or type a name**. At the till: scan or type the barcode; the item is added to the cart. _(applies when: `perm:pos.sell`)_
2. Fill in **Scan barcode (GS1)**. At receiving: scan the GS1 barcode on the pack. **Fills product, lot and expiry**. Always compare lot and expiry with the pack. _(applies when: `perm:inventory.receive`)_
3. Fill in **Search**. In the catalogue: the search box accepts a brand, an ingredient or a barcode (**Brand, ingredient or barcode**). _(applies when: `perm:catalogue.read`)_

## 5. What can differ for you

- **Offline** (`state:online=false`): The till looks the barcode up in the offline catalogue; if absent it shows **No item with this barcode in the offline catalogue.**
- **Serial scanning** (`flag:pharmacy.serial_scan`): Serial-number scanning is a separate screen shown only when it is switched on for the pharmacy.

## 6. What you should see when it worked

At the till the item appears in the cart with its price. At receiving a new line appears with the product, lot and expiry filled in.

## 7. Correct, cancel or reverse

- Remove a wrongly scanned item from the cart with the quantity buttons, or from the receiving list with its remove button, before confirming.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **Barcode not found** | The barcode is not in the catalogue. | Search by name; if the product is new, ask the person who manages the catalogue. |
| **Barcode not in the catalogue** | The pack barcode is not matched to a catalogue product. | Use the product search below the scan box, then enter lot and expiry by hand. |

## 9. Related, questions, version

- Related guides: `p-pos-sale`, `p-receive-stock`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
