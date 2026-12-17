---
guideId: p-bank-reconciliation
product: pharmacy
locale: en
dir: ltr
status: SOURCE_AUTHORED
riskTier: FINANCIAL
personas: [manager, owner]
lastVerified: origin/main@879d419
---

# Reconcile a bank statement with card, InstaPay, Fawry and wallet payments

## 1. Outcome

- Who: Manager or owner with reconciliation permission; a second person with approval permission closes it.
- Result: Each bank line is matched to a recorded payment or ignored with a reason, then the statement is closed by two people.

## 2. Where to start

- Path: Bank reconciliation
- Open shortcut: `/reconciliation`
- On a phone or tablet: The app is a touch-friendly web app: open the same screen in a phone or tablet browser.

## 3. Before you begin

- Export the statement from your bank as CSV with date, amount, reference and description. Money in is positive. Importing the same file twice is detected.

## 4. Steps

1. Select **Bank reconciliation**.
2. Choose **Statement file (CSV)**. _(applies when: `perm:finance.reconcile`)_
3. Select **Import**. _(applies when: `perm:finance.reconcile`)_
4. Select **Open**. Open the imported statement from the list. _(applies when: `perm:finance.reconcile`)_
5. Select **Match automatically**. _(applies when: `perm:finance.reconcile`)_
6. Select **Match**. For a line left open: choose the payment with the same amount. Or use **Ignore** with a reason such as a bank fee. _(applies when: `perm:finance.reconcile`)_
7. Select **Prepare the close**. _(applies when: `perm:finance.reconcile`)_
8. Select **Approve the close**. Done by a different person from the one who prepared it. _(applies when: `perm:finance.reconcile.approve`)_

## 5. What can differ for you

- **Same person** (`perm:finance.reconcile.approve`): **You prepared this close, so someone else approves it.**

## 6. What you should see when it worked

The statement status moves from open to awaiting approval to closed, and the page shows when it was closed and how much was matched.

## 7. Correct, cancel or reverse

- A wrong match or ignore can be reversed on the line while the statement is open or prepared; **Reopen** reopens a statement for correction.

## 8. Common problems

| What you see | Likely reason | Safe next step |
|---|---|---|
| **No unmatched payment of this branch has this amount.** | No unmatched payment with this amount in this branch. | Check the amount and the branch, or ignore the line with a reason. |

## 9. Related, questions, version

- Related guides: `p-shift-close`, `p-stock-count`
- Last verified against: origin/main@879d419 (checked against the shipped code and locale resources; local synthetic capture only where a screenshot is listed)
- Feedback: Use the feedback link in the guide panel to report anything that no longer matches the screen.
