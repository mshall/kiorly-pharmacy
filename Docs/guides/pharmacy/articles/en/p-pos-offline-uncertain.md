---
guideId: p-pos-offline-uncertain
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: FINANCIAL
personas: [cashier, assistant, manager]
lastVerified: origin/main@879d419
---

# Lost connection at the till, and what to do when a payment status is unclear

## 1. Outcome

- Who: Cashier or assistant; a manager resolves offline conflicts.
- Result: Cash sales taken offline are saved on the device and sent when the connection returns; no sale is entered twice.

## 2. Where to start

- Path: Point of sale
- Open shortcut: `/pos`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- Offline selling uses the catalogue already loaded on this device. If it is empty you will see that the offline catalogue is empty: connect once to load it.
- Only cash or customer credit can be taken offline. Any other method is refused while offline.

## 4. Steps

1. Check **Offline mode**. When the connection drops, the till shows the offline mode banner and keeps working from the loaded catalogue.
2. Select **Complete sale**. Take cash only. A message **Saved offline** confirms the sale is saved on this device: **No connection. The sale is saved on this device and will sync automatically.** _(applies when: `perm:pos.sell`)_
3. Select **Sync {{count}} queued**. When you are back online the queue sends automatically; select this button to send it now. _(applies when: `perm:pos.shift`)_
4. Select **Sales**. Before taking any payment again for a sale that failed or hung, open the sales list and look for the receipt of that customer. If the sale is listed, it is recorded: do not ring it up again. _(applies when: `any(perm:pos.shift | perm:pos.cash_drawer)`)_
5. Select **Offline conflicts**. A manager reviews offline sales that could not be applied (for example a lot was recalled meanwhile) and chooses **Apply with approval** or **Discard**. _(applies when: `perm:pos.shift AND perm:pos.refund_approve`)_

## 5. What can differ for you

- **Card or wallet while offline** (`perm:pos.sell`): The till shows: **Only cash or customer credit can be taken offline.** Wait for the connection or take cash.
- **Not a manager** (`!perm:pos.refund_approve`): **Offline conflicts** is not shown. Tell the manager when a sync reports sales that need review.

## 6. What you should see when it worked

After the sync a message reports how many sales were applied and how many need review. Applied sales appear in the sales list with their receipt numbers.

## 7. Correct, cancel or reverse

- A queued sale that never really happened can be discarded by a manager under **Offline conflicts**. Nothing moves in stock and no money is recorded for it.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **Could not check whether a shift is open.** | The till could not check the shift, usually a connection problem. | Select the retry button once the connection is back. Do not open a second shift. |
| The card payment status is unclear | This till does not talk to a card terminal, so it cannot tell you whether the terminal charged the customer. | Check the terminal's own slip or app and the sales list first. Never ask the customer to pay again until you have checked both. |

## 9. Related, questions, version

- Related guides: `p-pos-sale`, `p-shift-close`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
