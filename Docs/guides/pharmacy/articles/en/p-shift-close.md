---
guideId: p-shift-close
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: FINANCIAL
personas: [cashier, manager]
lastVerified: origin/main@879d419
---

# Count the drawer and close the shift

## 1. Outcome

- Who: Cashier or manager with shift permission; cash in and out needs the cash-drawer permission.
- Result: The shift is closed and a Z report shows sales, cash expected, cash counted and the variance.

## 2. Where to start

- Path: Point of sale
- Open shortcut: `/pos`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- Finish or hold open carts, and make sure queued offline sales have synced.
- Count the physical cash first.

## 4. Steps

1. Select **Point of sale**.
2. Select **Cash in / out**. Only if cash was added to or taken from the drawer during the shift: record **Cash in** or **Cash out** with a reason. _(applies when: `perm:pos.cash_drawer AND state:shift=OPEN`)_
3. Select **X report**. Optional: a live snapshot of the open shift. It does not close it. _(applies when: `perm:pos.shift AND state:shift=OPEN`)_
4. Select **Close shift**. Enter **Counted cash** and confirm. _(applies when: `any(perm:pos.shift | perm:pos.cash_drawer)`)_
5. Check **Z report**. Read sales, cash expected, cash counted and variance, then close the window.

## 5. What can differ for you

- **Variance** (`state:variance!=0`): A difference between expected and counted cash raises a variance alert for the manager. Do not change the count to hide it: recount, then report it.
- **No drawer permission** (`!perm:pos.cash_drawer`): The cash in / out button is not shown; ask a manager to record drawer movements.

## 6. What you should see when it worked

The Z report window lists the shift totals. Back on the till, the badge says no shift is open and selling is paused until a shift is opened again.

## 7. Correct, cancel or reverse

- A closed shift cannot be reopened from this screen. For a wrong count, tell your manager before the next shift is opened so the difference is explained in the record.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **Open a shift to start selling.** | No shift is open. | Open a shift with the open shift button. |
| **Enter an amount above 0, with up to two decimals (for example 25.50).** | The counted cash is not a valid amount. | Use digits and up to two decimals, then confirm. |

## 9. Related, questions, version

- Related guides: `p-pos-sale`, `p-pos-offline-uncertain`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
