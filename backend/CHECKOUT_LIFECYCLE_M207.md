# Milestone 207: checkout lifecycle runbook

How the provisional PayFast checkout works, how to switch it on, how to switch it off, and how to check the database afterwards.

Status (14 December 2026): migration applied, code deployed. The owner approved simplifying the checkout so it no longer depends on PayFast's transaction history API (which PayFast refuses with HTTP 403 for this account), and approved switching provisional checkout on once the payment safety checks pass.

## What changes for a customer

- **PayFast checkout (when switched on).** Placing an order creates a *provisional* order. It holds the stock and coupon for 60 minutes (configurable from 30 to 1440). The cart is **not** cleared and no "order placed" email is sent. The order becomes a real, confirmed order only when PayFast sends a verified payment notification (ITN). Only then do the customer email, the admin new-order email, courier preparation, affiliate commission and the abandoned-cart recovery mark happen, each exactly once.
- **Unsuccessful payment.** The customer keeps their cart, delivery choice, locker, coupon and details for the session. "Try again" appears once the last attempt is safely reconciled: PayFast reported it FAILED or CANCELLED, an admin confirmed it not paid after checking the PayFast dashboard, or (if PayFast enables it) the transaction lookup found no payment. It starts a fresh checkout, so stock, prices, discounts and the locker are all checked again.
- **Uncertain payment (including a return through PayFast's cancel link).** A browser redirect proves nothing, so the cart is kept and the customer (same email or account) cannot place another paid order, by PayFast, bank transfer or any other method, until the attempt is reconciled. The same applies while a payment for one of their orders is held as a payment exception. Orders that cost nothing (100% discount) are still allowed. They see a short message: if they paid, the confirmation email follows; if not, contact the store. The store opens the order (Payment attempts, or Abandoned checkouts once the hold has ended), checks the PayFast dashboard and uses **Confirm not paid**. Neither a timer nor reservation expiry ever allows a second charge.
- **Bank transfer, cash on delivery, zero-total orders.** These are unchanged. They are never provisional.
- **Switched off (the default).** Everything behaves exactly as before Milestone 207.

## Customer checkout form (simplified 14 December 2026)

One page, no account needed: choose delivery, add contact details, pay. Then PayFast, then the result page.

| Delivery | Required answers before | After |
| --- | --- | --- |
| Collection | 7 (method, location, first name, last name, email, phone, payment method) | 5 (method, location, full name, email, mobile) |
| Locker | 7 (method, locker, first name, last name, email, phone, payment method) | 5 (method, locker, full name, email, mobile) |
| Door | 11 (method, street, suburb, city, province, postal code, first name, last name, email, phone, payment method) | 9 (method, street, suburb, city, province, postal code, full name, email, mobile) |

- **Full name** is one field, split on submit into first name (first word) and last name (the rest). The courier label and PayFast need both, so a single word is refused.
- **Payment** is pre-selected: PayFast first, bank transfer as a plain second option. The button reads "Pay securely with PayFast", or "Place order" for bank transfer and for an order discounts bring to R0.
- **Door delivery** still asks for street, suburb, city, province and postal code. The Courier Guy needs all five to quote and book. Browser autofill tokens (`address-line1`, `address-level3/2/1`, `postal-code`, `name`, `email`, `tel`) and phone keyboards are set.
- **Locker** needs only the locker picked from the search; its address comes from the signed locker result.
- **Folded away:** discount code and delivery notes.
- **Kept for the session:** everything typed (including coupon and notes) is saved as the customer goes, for this browser tab only, so leaving checkout or going to PayFast and back never means typing it again.
- **Remember my details (unticked by default):** only when ticked are name, contact, delivery method and address kept on the device, for 30 days. Unticked, any earlier copy is forgotten. Signed-in customers get their account details first.

## Payment safety rules built in

- **PayFast confirms every payment.** Only a verified ITN (or an admin accepting a payment exception) can mark an order paid. The transaction history lookup is optional and switched off while PayFast refuses it.
- **Browser redirects prove nothing.** A return through PayFast's success or cancel link is recorded for Admin only. (Commit 2f6c0d5 briefly let a cancel return allow a retry; provisional checkout was switched off on 14 December 2026 at 15:41 UTC before any customer used it, and the rule was restored.)
- **10-minute reconciliation period (lookup only).** When the lookup is in use, it never asks PayFast about an attempt younger than 10 minutes.

- Every PayFast attempt has its own reference, `<orderNumber>-A<n>`, sent as `m_payment_id`. An ITN carrying a bare order number (every older order, or a notification still in flight during deployment) is still accepted.
- Closing the browser, coming back through the success link or passing the reservation time never marks a payment as failed. Only a FAILED or CANCELLED ITN, PayFast's cancel button, a PayFast lookup that finds no payment (when in use), or an admin's "Confirm not paid" can do that.
- An attempt nobody answers keeps its stock held until 24 hours after the reservation ends, then the order is released as expired. Its attempt stays unconfirmed: it still blocks a new PayFast charge by the same customer (email), and any later payment for it becomes a payment exception, never a lost payment.
- The live backend's commit is shown by `GET https://api.seasonedzgroup.co.za/api/health` (`data.commit`, from Render's `RENDER_GIT_COMMIT`).
- A repeated ITN for the same PayFast payment is ignored. A *different* PayFast payment for an already paid order becomes a "Separate duplicate payment" exception for the owner. Nothing is refunded automatically.
- A payment that arrives after expiry or after an admin cancellation is recorded and held as a payment exception. It is never confirmed automatically. In Admin, "Accept payment" takes the stock again (and refuses if the stock is gone). It also honours the coupon even if it has since run out, and restores the commission. "Resolve" closes the exception without confirming the order.
- Expiry gives stock, the coupon use, the preorder discount and the pending commission back exactly once, using conditional updates. Historical orders never get stock back automatically: an admin cancel only releases stock for provisional orders.

## Jobs, email and local safety

- The expiry sweep and the bank transfer reminder run only on the deployed server. That means Render, which sets `RENDER=true`. They run every 5 minutes, plus at most once a minute when checkout traffic arrives (Render's free tier sleeps).
- A local process (`npm run dev`, any script) never starts the sweep. Any notification it creates is stored as CANCELLED with the reason "Not sent: created by a local development process, not the production server.", and it never sends email. `npm run notifications:process` refuses to run off Render.
- The automatic abandoned-checkout reminder (Milestone 174C) is switched off in code (`abandonedCheckoutReminderPolicy.enabled = false`). Checkout intents are still recorded. Any reminder already queued is cancelled when it comes due.
- The bank transfer follow-up is an internal email to `ADMIN_NOTIFICATION_EMAIL` only, never to the customer. It starts switched off. When switched on, it covers only bank transfer orders placed **after** the switch-on time, once per order, after the configured number of days (default 3).

## Admin

- **Orders** now opens on **Confirmed orders**. The other views are Awaiting bank transfer, Payment attempts, Abandoned checkouts, Payment exceptions, Internal test orders and All.
- **Checkout** (left menu) has the settings, the PayFast lookup check, payment exceptions and abandoned checkouts.
- An order can be marked as an **internal test order**. Test orders leave the confirmed view, dashboard revenue, profitability and fulfilment.
- Each order's page shows its payment attempts and checkout events. If PayFast's own dashboard shows no payment for an attempt, use **Confirm not paid**.

## Activation steps (each needs owner approval)

1. **Review the migration** (read only):
   ```
   cd backend
   npx prisma migrate diff --from-url "$DIRECT_URL" --to-migrations prisma/migrations --shadow-database-url <a throwaway local database> --script
   ```
   Expected: only `20261221000000_checkout_lifecycle_m207`. (Applied to production 14 December 2026 after a verified backup.) It adds 4 enums, 4 tables and 10 nullable or defaulted `Order` columns, and enables RLS with grants revoked on the new tables. It drops and rewrites nothing.
2. **Apply the migration before pushing code.** The new code reads the new `Order` columns, so pushing first would break checkout.
   ```
   npx prisma migrate deploy
   ```
   Then re-run the read-only count check (section "Integrity checks").
3. **Push to `main`.** Render redeploys the backend and GitHub Pages redeploys the frontend. In the Render log, look for `[checkout-housekeeping] started (every 5 minutes)`. If it says "not started", `RENDER` is not `true` on that service, and expiry will not run. Do not switch on in that case.
4. **Optional: Admin > Checkout > Run lookup check.** Not needed to switch on. This reads PayFast's transaction history (read only) from the oldest payment it checks until tomorrow. It passes only if PayFast agrees with the store on every payment it already knows the answer to: each known paid PayFast payment must be found, with the same PayFast payment id, and each payment that went to PayFast but was never paid must be absent. Admin shows a row per order. On 14 December 2026 the evidence was 5 paid orders (S4F8, AMSS, NWZ6, PMWW, WS9S) and 4 unpaid ones (7GYX, UTQV, 8Q37, KPG8). If any row disagrees, leave the lookup unused and check those orders in the PayFast dashboard.

   What the history is: one CSV row per payment received ("M Payment ID", "PF Payment ID", Gross, Type FUNDS_RECEIVED). Failed or cancelled payments never appear, so "absent" means no money arrived. An empty period is HTTP 204. Anything that cannot be read completely counts as "still uncertain", never as "not paid". This was confirmed on 14 December 2026 against PayFast's public SDK test merchant, which also accepted this code's request signing.
   **If the check says HTTP 403 (found 14 December 2026).** PayFast's live transaction history endpoint is refused by PayFast's own gateway (a Google load balancer, `via: 1.1 google`). The refusal comes before any credentials are checked: it happens even for a made-up merchant id, and from any computer tested. Every other live PayFast API endpoint (for example `/ping`) reaches PayFast normally. PayFast documents only 401 and 404 errors for its API, so this 403 is account or network access on PayFast's side, not this code and not the credentials. The check's Diagnostics box shows whether PayFast accepted the credentials through its signed `/ping`. If it says "Accepted" while history says "Refused (HTTP 403)", ask PayFast support to enable transaction history API access:
   - Find Render's outbound IP addresses: in Render, open the backend service, click **Connect** (top right), then the **Outbound** tab. PayFast may ask for these.
   - Contact PayFast support from the merchant dashboard and ask: "Please enable Transaction History API access (GET https://api.payfast.co.za/transactions/history) for merchant ID [your merchant ID]. Our server's signed requests to /ping succeed, but /transactions/history returns an HTML 403 from your gateway before authentication. If an IP allowlist is required, our server's outbound IPs are [Render outbound IPs]."
   - Never send PayFast (or anyone) the passphrase.
   - When PayFast confirms, run the check again.

5. **Switch on provisional checkout** (Admin > Checkout). Optionally adjust the reservation minutes first. The lookup does not have to be verified. Switched on 14 December 2026, off again at 15:41 UTC for the cancel-return correction, and back on once the corrected commit was confirmed live through `/api/health`.
6. **First real order.** Watch it in Payment attempts. It should move to Confirmed when the ITN arrives, with one customer email, one admin email and courier preparation once.
7. **Optional:** switch on the bank transfer follow-up and choose the number of days.

## Rollback

- **Fast (no deploy).** In Admin > Checkout, switch provisional checkout off. New PayFast orders go back to the old path immediately. Provisional orders already in flight keep working: their ITNs, expiry and retries still run. Nothing else changes.
- **Code rollback.** `git revert` the Milestone 207 commit and push. Do this only when Admin shows **no** order in Payment attempts with a payment still being confirmed. The old code does not understand `<orderNumber>-A<n>` references, so an ITN arriving after the revert for a provisional order would be rejected. PayFast retries ITNs, and the order could then be confirmed by hand.
- **Schema.** Leave it. Every change is additive and the old code ignores it. If it ever had to go, back up first, then drop the 4 new tables, the 4 new enums and the new `Order` columns, in that order. This is not recommended and needs separate approval.

## Integrity checks (read only)

Run before and after each step and compare:

```sql
select count(*) orders, count(*) filter (where "paymentStatus"='PAID') paid, sum(total) total from "Order";
select count(*) from "Payment";
select sum("stockQuantity") from "Product";
select coalesce(sum("stockQuantity"),0) from "ProductVariant";
select sum("timesRedeemed") from "Coupon";
select count(*) from "CouponRedemption";
select "courierLockerFee", "courierDoorFee", "freeDeliveryThreshold" from "DeliverySettings";
-- after activation:
select "checkoutState", count(*) from "Order" group by 1;
select status, count(*) from "PaymentAttempt" group by 1;
select status, count(*) from "PaymentException" group by 1;
-- every reserved order must be AWAITING_PAYMENT and unreleased, or released exactly once:
select count(*) from "Order" where "checkoutState"='EXPIRED' and "reservationReleasedAt" is null;   -- expect 0
```

Baseline on 2026-12-14, after the full test runs:
- 28 orders, 9 paid, R5591.00 total.
- 28 payments.
- Product stock 4193, variant stock 300.
- Coupons redeemed 2, with 2 redemptions.
- Delivery fees: locker R60, door R90, free from R350. Collection is free.

## Testing

- `npm test` runs the unit tests: 1797 pass.
- `npm run test:integration` runs `src/integration/checkoutLifecycle.integration.ts`: 20 end-to-end scenarios against a **local** PostgreSQL database. It refuses to start unless `DATABASE_URL` and `DIRECT_URL` both point at localhost. It forces email to console, couriers off, and PayFast sandbox with dummy credentials. Create the database with `npx prisma migrate deploy` against the local URL first.
