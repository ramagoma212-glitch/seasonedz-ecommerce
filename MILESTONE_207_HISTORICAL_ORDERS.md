# Milestone 207: historical order reconciliation

Prepared 2026-12-14 from read-only queries against the live database. **No order has been changed, cancelled, deleted, refunded or contacted, and no stock has been restored.** Every action below is a proposal that needs the owner's separate approval.

## The counts (28 vs 11 vs 12)

There are 28 orders in total: 11 settled and 17 outstanding.

The settled 11 are:
- 7 PayFast orders that are paid.
- RCPA, a confirmed zero-total order.
- 6EMM, a zero-total order that is marked paid and later cancelled.
- UM3Y and 4DX9, two cancelled bank transfer tests.

The earlier "12" came from listing "9 paid orders" and then 6EMM again on its own. 6EMM is one of the 9 paid orders (paid, then cancelled), so it was counted twice. With it counted once: 28 = 11 + 17.

## Paid orders still at "fulfilment not started" (8)

None of these can be booked with a courier automatically. The only automatic booking path refuses every order created before 12 December 2026, 22:00 UTC, and the newest of these is from October.

| Order | Date | Total | Delivery | Note | Proposed action |
|---|---|---|---|---|---|
| SG-2026-2NN7 | 2026-07-24 | R169 | Door | Owner's own test purchase | Mark as internal test order |
| SG-2026-V2AZ | 2026-07-31 | R10 | Door | Owner's own R10 test | Mark as internal test order |
| SG-2026-S4F8 | 2026-08-19 | R250 | Collection | Real customer | Owner confirms it was collected, then mark collected |
| SG-2026-AMSS | 2026-09-09 | R100 | Collection | Real customer | Owner confirms it was collected, then mark collected |
| SG-2026-NWZ6 | 2026-09-09 | R100 | Collection | Real customer | Owner confirms it was collected, then mark collected |
| SG-2026-PMWW | 2026-09-10 | R120 | Collection | Real customer | Owner confirms it was collected, then mark collected |
| SG-2026-WS9S | 2026-09-10 | R108 | Collection | Real customer; replaced 8Q37 | Owner confirms it was collected, then mark collected |
| SG-2026-RCPA | 2026-10-16 | R0 | Door | Zero-total order; likely replaced SEUU | Owner confirms how it was sent, then update by hand |

## Outstanding unpaid orders (17)

### Likely internal tests (7)

| Order | Date | Method | Total | Delivery | Proposed action |
|---|---|---|---|---|---|
| SG-2026-28SM | 2026-07-15 | Bank transfer | R539 | Door | Mark as test order, then cancel |
| SG-2026-7GYX | 2026-07-30 | PayFast | R10 | Door | Mark as test order, then cancel |
| SG-2026-UTQV | 2026-08-18 | PayFast | R250 | Collection | Mark as test order, then cancel |
| SG-2026-33QL | 2026-09-04 | Cash on delivery | R200 | Collection | Mark as test order, then cancel |
| SG-2026-8UPM | 2026-09-04 | Cash on delivery | R330 | Locker | Mark as test order, then cancel |
| SG-2026-S92R | 2026-11-13 | PayFast (bug) | R400 | Collection | Mark as test order, then cancel |
| SG-2026-KPG8 | 2026-11-13 | PayFast | R400 | Collection | Mark as test order, then cancel |

### Real customers never asked to pay, because of bug c069d49 (4)

Between 15 October and 14 November, these customers were told their order was placed, but they were never sent to PayFast.

| Order | Date | Total | Delivery | Proposed action |
|---|---|---|---|---|
| SG-2026-ZETV | 2026-10-23 | R100 | Collection | Owner decides: contact with an apology and a way to pay, or cancel |
| SG-2026-EJJQ | 2026-11-07 | R220 | Collection | Same |
| SG-2026-WYBS | 2026-11-13 | R150 | Collection | Same |
| SG-2026-FG7P | 2026-11-13 | R200 | Collection | Same |

### Replaced attempt (1)

| Order | Date | Total | Proposed action |
|---|---|---|---|
| SG-2026-8Q37 | 2026-09-10 | R120 | The customer paid WS9S 33 minutes later. Cancel; no contact needed. |

### Overdue bank transfers (4)

| Order | Date | Total | Delivery | Proposed action |
|---|---|---|---|---|
| SG-2026-NWR7 | 2026-08-31 | R160 | Collection | Check the bank statement. If paid, mark paid; if not, cancel |
| SG-2026-NJNG | 2026-08-31 | R100 | Collection | Same |
| SG-2026-U8N3 | 2026-09-07 | R100 | Collection | Same |
| SG-2026-SEUU | 2026-10-16 | R370 | Door | Likely replaced by RCPA the same day. Confirm, then cancel |

### Cash on delivery (1)

| Order | Date | Total | Delivery | Proposed action |
|---|---|---|---|---|
| SG-2026-VCLQ | 2026-09-10 | R100 | Collection | Owner confirms whether it was collected and paid in cash. If yes, mark paid; if not, cancel |

## Things to know before approving any of this

- **Stock.** Cancelling a historical order does not give its stock back, by design ("do not automatically restore historical stock"). Stock was deducted when each order was created. Once the cancellations are decided, it is safer to count the physical stock of the affected products and correct it by hand.
- **Coupons.** Only 2 coupon uses exist, and both belong to settled orders. Cancelling the outstanding orders frees no coupon.
- **Emails.** Cancelling from Admin sends the customer an "order cancelled" email (Milestone 174B). For the 7 test orders that would go to whichever address was used on the test. For real customers, decide on the wording before cancelling, or cancel in a way that does not notify them (this would need a small change).
- **Order.** Cancellations can wait until after Milestone 207 is switched on. The "Internal test order" flag is then available, which keeps tests out of revenue and views without cancelling them.
