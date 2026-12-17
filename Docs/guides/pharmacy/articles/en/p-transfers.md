---
guideId: p-transfers
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: OPERATIONAL
personas: [manager, chain_ops]
lastVerified: origin/main@879d419
---

# Transfer stock between branches

## 1. Outcome

- Who: Manager or chain operations with transfer permission.
- Result: Stock moves from one branch to another by lot, in two steps: dispatch at the sender, receive at the destination.

## 2. Where to start

- Path: Inventory › Transfers
- Open shortcut: `/inventory`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- Your pharmacy is on the Chain plan: otherwise the screen says transfers need it.

## 4. Steps

1. Select **Inventory**.
2. Select **Transfers**. _(applies when: `perm:inventory.transfer`)_
3. Select **New transfer**. _(applies when: `perm:inventory.transfer`)_
4. Choose **Destination branch**. _(applies when: `perm:inventory.transfer`)_
5. Choose **Choose a lot**. Choose each lot and a whole quantity up to what is available. _(applies when: `perm:inventory.transfer`)_
6. Select **Dispatch**. At the sending branch, when the goods leave. _(applies when: `perm:inventory.transfer AND state:transfer=REQUESTED`)_
7. Select **Receive**. At the destination, after checking the lots and quantities. _(applies when: `perm:inventory.transfer AND state:transfer=IN_TRANSIT`)_

## 5. What can differ for you

- **Not on Chain plan** (`state:plan!=CHAIN`): **Inter-branch transfers need the Chain plan.**
- **Controlled medicine** (`state:lot=CONTROLLED`): **Controlled medicine: a second staff member must countersign.**

## 6. What you should see when it worked

The transfer moves through requested, in transit and received on its row, and stock appears at the destination only after it is received.

## 7. Correct, cancel or reverse

- While it is only requested you can cancel it with **Cancel** and confirm **Cancel transfer**: the request closes and no stock moves.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **Enter a whole number from 1 to {{max}}.** | The quantity is not a whole number within what is available. | Enter a quantity within the limit shown. |
| **This lot is already on another line.** | The same lot is on two lines. | Keep one line per lot. |

## 9. Related, questions, version

- Related guides: `p-purchasing`, `p-stock-count`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
