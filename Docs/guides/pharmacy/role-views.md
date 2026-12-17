# Role views: pharmacy

Persona names group guides for reading. Visibility in the app is decided by permission keys (second column), never by role name.

## assistant

| Guide | Title (en) | Base permission | Risk tier |
|---|---|---|---|
| p-barcode-scan | Scan a barcode at the till, at receiving and in the catalogue | pos.sell | OPERATIONAL |
| p-pos-offline-uncertain | Lost connection at the till, and what to do when a payment status is unclear | pos.sell | FINANCIAL |
| p-pos-sale | Ring up a sale at the till: shift, scan, pay, complete | pos.sell | FINANCIAL |
| p-receive-stock | Receive a delivery: lots, expiry, cold chain and the supplier invoice | inventory.receive | OPERATIONAL |
| p-rx-intake | Enter a prescription at the counter (paper, scan or transfer in) | rx.intake | CLINICAL_RECORD_WRITE |
| p-stock-count | Count stock and approve the variances | inventory.count | OPERATIONAL_FINANCIAL |

## cashier

| Guide | Title (en) | Base permission | Risk tier |
|---|---|---|---|
| p-barcode-scan | Scan a barcode at the till, at receiving and in the catalogue | pos.sell | OPERATIONAL |
| p-pos-offline-uncertain | Lost connection at the till, and what to do when a payment status is unclear | pos.sell | FINANCIAL |
| p-pos-receipt-return | Reprint a receipt, then return, exchange or void a sale | pos.sell | FINANCIAL |
| p-pos-sale | Ring up a sale at the till: shift, scan, pay, complete | pos.sell | FINANCIAL |
| p-rx-dispense | Dispense a validated prescription: substitution, partial fill, sign-off and hand-over | dispense.create | CLINICAL_PHARMACIST_ONLY |
| p-shift-close | Count the drawer and close the shift | pos.shift | FINANCIAL |

## chain_ops

| Guide | Title (en) | Base permission | Risk tier |
|---|---|---|---|
| p-purchasing | Reorder from suppliers: suggestions, purchase orders, receipt matching and supplier returns | supplier.read | OPERATIONAL_FINANCIAL |
| p-transfers | Transfer stock between branches | inventory.transfer | OPERATIONAL |

## manager

| Guide | Title (en) | Base permission | Risk tier |
|---|---|---|---|
| p-bank-reconciliation | Reconcile a bank statement with card, InstaPay, Fawry and wallet payments | finance.reconcile | FINANCIAL |
| p-pos-offline-uncertain | Lost connection at the till, and what to do when a payment status is unclear | pos.sell | FINANCIAL |
| p-pos-receipt-return | Reprint a receipt, then return, exchange or void a sale | pos.sell | FINANCIAL |
| p-purchasing | Reorder from suppliers: suggestions, purchase orders, receipt matching and supplier returns | supplier.read | OPERATIONAL_FINANCIAL |
| p-receive-stock | Receive a delivery: lots, expiry, cold chain and the supplier invoice | inventory.receive | OPERATIONAL |
| p-shift-close | Count the drawer and close the shift | pos.shift | FINANCIAL |
| p-stock-alerts | Watch expiry and low stock, quarantine a lot, write off, and enter a recall | inventory.read | CLINICAL_SAFETY_STOCK |
| p-stock-count | Count stock and approve the variances | inventory.count | OPERATIONAL_FINANCIAL |
| p-transfers | Transfer stock between branches | inventory.transfer | OPERATIONAL |

## owner

| Guide | Title (en) | Base permission | Risk tier |
|---|---|---|---|
| p-bank-reconciliation | Reconcile a bank statement with card, InstaPay, Fawry and wallet payments | finance.reconcile | FINANCIAL |

## pharmacist

| Guide | Title (en) | Base permission | Risk tier |
|---|---|---|---|
| p-barcode-scan | Scan a barcode at the till, at receiving and in the catalogue | pos.sell | OPERATIONAL |
| p-pos-sale | Ring up a sale at the till: shift, scan, pay, complete | pos.sell | FINANCIAL |
| p-receive-stock | Receive a delivery: lots, expiry, cold chain and the supplier invoice | inventory.receive | OPERATIONAL |
| p-rx-dispense | Dispense a validated prescription: substitution, partial fill, sign-off and hand-over | dispense.create | CLINICAL_PHARMACIST_ONLY |
| p-rx-intake | Enter a prescription at the counter (paper, scan or transfer in) | rx.intake | CLINICAL_RECORD_WRITE |
| p-rx-verify | Verify a prescription: confirm the medicine and quantity, then validate or reject (pharmacist only) | rx.validate | CLINICAL_PHARMACIST_ONLY |
| p-stock-alerts | Watch expiry and low stock, quarantine a lot, write off, and enter a recall | inventory.read | CLINICAL_SAFETY_STOCK |
| p-stock-count | Count stock and approve the variances | inventory.count | OPERATIONAL_FINANCIAL |
