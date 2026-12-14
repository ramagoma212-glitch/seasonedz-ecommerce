# Milestone 208: Business analytics dashboard. Audit and plan

Status: approved by the owner on 14 December 2026 (all three phases, weekly summary in Admin only) and implemented. Reference: backend/ANALYTICS_M208.md.

## 1. What already exists (and will be reused)

| Area | What exists today | Reuse |
| --- | --- | --- |
| Admin dashboard (`/admin`) | All-time counts: orders, pending, paid, paid revenue, awaiting bank transfer, payment exceptions, test orders. Recent orders and enquiries, low stock, daily reminders. No date filters, no comparisons. | Stays as the daily to-do page. Analytics gets its own section. |
| Profit (`/admin/profit`, ADMIN only) | Product and option cost entry. Monthly per-order contribution: total paid less cost of goods, courier cost (actual, else estimate) and packaging. Marks orders with missing costs as incomplete. Per-product units, revenue, cost. | Its calculation (`computeOrderProfit`) becomes the single source for all margin and contribution figures. Cost entry stays there. |
| Courier costs (`/admin/courier-costs`) | Monthly courier spend against delivery charged. | Folded into the same calculation (see findings). |
| GA4 (Milestone 183) | Live on the site (Measurement ID set in the deploy). Consent-gated: nothing is sent unless the visitor accepts analytics. Events: page_view, view_item, add_to_cart, remove_from_cart, view_cart, begin_checkout, add_shipping_info, add_payment_info, checkout_validation_error, payment_initiation_failed, purchase (only once an order is actually PAID, once per order). | Source for visitors, sessions, product views, add to cart and traffic sources. |
| UTM links (Milestone 185) | Admin Marketing Link Builder creates tagged links for Facebook, Instagram, TikTok, WhatsApp and email. GA4 reads the tags automatically. | Campaign reporting through GA4. |
| Checkout (Milestone 207) | Payment attempts, abandoned (expired) checkouts, payment exceptions, test orders, confirmed orders only in the normal views. Checkout intents are recorded once a customer types their email at checkout. | Checkout funnel from the database. |
| Coupons, referral affiliates, preorder discounts | Coupon redemptions, order affiliate commissions, preorder discount redemptions, each linked to its order. | Discount and referral reporting. |
| Affiliate clicks | Outbound clicks to Seasonedz products sold on other stores (with campaign and source). | Reported as-is under Marketing. |

## 2. Findings that affect the numbers

1. **Very little sales data so far.** 9 paid, non-test orders ever, R857 in total, the last on 16 October 2026 (July 2, August 1, September 4, October 2, of which 2 were R0 orders). Period comparisons will swing a lot until sales grow. The dashboard will show counts next to percentages so small numbers are never mistaken for trends.
2. **Costs are mostly missing.** 4 of 14 products and 0 of 2 options have a cost price. None of the 32 order lines has a cost recorded at purchase. No order has an actual or estimated courier cost or a packaging cost. Until costs are entered on the Profit page, margin will show as "incomplete", never as 100% profit. This is the most useful thing the owner can do before launch.
3. **Month boundaries are in UTC, not South African time.** The Profit and Courier costs reports start each month at 02:00 SAST. All new reports will use Africa/Johannesburg, and the existing two will be corrected.
4. **Two delivery cost calculations can disagree.** Courier costs groups by booking month, does not exclude test orders and ignores multi-parcel shipments. Profit groups by order month, excludes test orders and includes them. Both will use the same calculation.
5. **One paid order is cancelled** (a R0 order). "Confirmed" will mean paid, not a test, and not cancelled or refunded, everywhere.
6. **Refunds are whole-order only.** An order can be marked REFUNDED, but no partial refund amount exists. Refunds will be reported as refunded orders and their totals.
7. **PayFast fees, referral commissions and overheads are not recorded on orders.** Contribution will exclude them and say so. It is order contribution, not net business profit.
8. **No traffic source is stored on orders.** Sales by source can only come from GA4 (consented visitors only) or from referral codes in the database.
9. **No advertising spend is recorded anywhere.** Return on ad spend cannot be shown until spend is entered.
10. **GA4 data cannot be read by the backend yet.** It needs one-off authorisation (section 6).
11. Checkout intents: 37 so far (21 marked reminded by the old reminder system, now switched off; 16 recovered). 6 customer accounts, 8 distinct paying customers. 5 bundles. 0 referral commissions. 3 coupons, 2 uses.

## 3. Proposed dashboard

One new Admin menu item, **Analytics** (ADMIN role only, like Profit), with tabs:

- **Overview.** The headline figures below, each with the equivalent previous period.
- **Sales.** Confirmed orders by day, delivery method, payment method; discounts by type; refunds.
- **Products.** Per product and bundle: views, add to cart, units, confirmed revenue, discounts, cost, contribution, conversion. Best sellers and underperformers.
- **Marketing.** Visitors, sessions, confirmed orders, revenue and conversion by channel and by UTM campaign; referral codes; ad return only where spend was entered.
- **Checkout.** The Milestone 207 funnel with links into the existing order views.
- **Delivery and Profit.** Delivery revenue, courier and packaging cost, free delivery cost, locker versus door, estimated versus actual courier cost, orders needing attention. Links to the existing Profit page for cost entry.
- **Weekly summary.** The rules-based weekly insights (section 7).

Every tab: date filter (Today, Yesterday, Last 7 days, Last 30 days, This month, Previous month, Custom), comparison with the equivalent previous period, CSV export, rand, South African time. Every figure is labelled **Measured**, **Estimated** or **Not available** (with the reason). Plain tables and a few number cards. One simple daily line for revenue at most, no chart library.

The existing Dashboard, Profit, Orders and Checkout pages stay as they are. Analytics links into them rather than copying them.

## 4. Metric definitions

All money in rand, inclusive of VAT as charged. Periods use the order's creation time in South African time.

| Metric | Definition | Source |
| --- | --- | --- |
| Confirmed order | Payment status PAID, not a test order, status not CANCELLED or REFUNDED. Unpaid attempts never count. | Database |
| Confirmed revenue | Sum of confirmed orders' totals (what customers paid, after discounts, including delivery and gift wrap). | Database |
| Product revenue | Confirmed revenue less delivery charged. | Database |
| Delivery revenue | Delivery fees on confirmed orders. | Database |
| Discounts | Discount total on confirmed orders, split into coupon, referral and preorder where recorded. | Database |
| Refunds | Orders marked REFUNDED in the period, and their totals. | Database |
| Cost of goods | Unit cost recorded at purchase, else today's product or option cost, else the bundle's parts. Missing cost makes the order "incomplete". | Database (Profit logic) |
| Courier cost | Actual cost from the booking, else the saved estimate. Labelled actual or estimate. | Database (Profit logic) |
| Order contribution | Revenue less cost of goods, courier and packaging, only for orders with complete costs. Excludes PayFast fees, commissions and overheads. | Database (Profit logic) |
| Margin | Contribution divided by revenue of the same complete orders. | Database |
| Average order value | Confirmed revenue divided by confirmed orders (R0 orders shown separately). | Database |
| New / returning customer | New if the order is that email's first confirmed order ever, else returning. | Database |
| Visitors, sessions | GA4 total users and sessions. Consented visitors only. | GA4 Data API |
| Product views, add to cart | GA4 view_item and add_to_cart counted once per session (sessions containing the event), not raw clicks. | GA4 Data API |
| Checkout started | Database checkout intent (email typed at checkout), one per email per day. GA4 begin_checkout shown alongside. | Database (+ GA4) |
| Payment attempted | PayFast attempts started (Milestone 207 attempts; older PayFast orders count once). Bank transfer orders placed shown separately. | Database |
| Failed payment | Attempt reported FAILED or CANCELLED by PayFast, or confirmed not paid by an admin. Unanswered attempts are shown as "unresolved", never as failed. | Database |
| Abandoned checkout | Checkout intent with no confirmed order for that email within 7 days, plus provisional checkouts that expired. | Database |
| Recovered checkout | Abandoned checkout whose email later placed a confirmed order. | Database |
| Website conversion rate | Confirmed orders divided by GA4 sessions. Shown as "Not available" without GA4 access. | Database / GA4 |
| Channel | GA4 session default channel group, mapped to: Google organic, Google Ads, Facebook, Instagram, TikTok, WhatsApp, Email, Referral, Direct, Other. UTM source wins where present. | GA4 Data API |
| Ad return | Confirmed revenue attributed to a channel divided by spend entered for that channel and period. Hidden when no spend was entered. | Database + manual spend |

## 5. Implementation plan

**Phase A. Database analytics (no outside access needed).**
1. One shared reporting module: South African date ranges, previous period, the confirmed order rule, and the Profit calculation reused (not copied). Correct the UTC month boundaries and make Courier costs use the same calculation.
2. Read-only reporting endpoints under `/api/admin/analytics/*` (ADMIN only, JSON, stable field names, no customer names, emails or phone numbers in aggregate responses). These are the endpoints future tools (Sales Brain, Marketing Brain, AI agents, marketplace reports) will read. External tools get access later through a separate, revocable read-only token, not built now.
3. Analytics pages: Overview, Sales, Products, Checkout, Delivery and Profit, Weekly summary. CSV export for each table.
4. Tests: unit tests for every metric (including R0, cancelled, refunded, test and missing-cost orders, SAST day boundaries), plus Playwright smoke on desktop and mobile with mocked data.

**Phase B. GA4 (after the owner authorises access, section 6).** Visitors, sessions, product views and add to cart per product, channels and UTM campaigns, conversion rates. Called server-side with Node's built-in crypto (no new paid service, likely no new package), cached for an hour.

**Phase C. Optional, needs the owner's decision.**
- Order attribution: store the visitor's UTM source, medium, campaign and referring site on the order (one additive migration), only for visitors who accepted analytics, so sales by source come from the database too.
- Advertising spend: a small Admin form to enter verified spend per channel per month, so ad return can be shown.

No orders, payments, bookings or emails are created by any phase. No customer emails are sent. Prices, delivery fees, Courier Guy automation and Milestone 207 checkout are untouched.

## 6. GA4 Data API: what the owner needs to do (about 10 minutes, free)

The Google Analytics Data API is free within Google's normal limits. No paid subscription is needed.

1. In Google Cloud Console (console.cloud.google.com), with the Google account that owns the GA4 property, create a project (for example "Seasonedz Analytics").
2. APIs and Services > Library > search "Google Analytics Data API" > Enable.
3. IAM and Admin > Service Accounts > Create service account (for example "seasonedz-reporting"). No roles are needed. Open it > Keys > Add key > JSON. A file downloads.
4. In GA4: Admin > Property access management > add the service account's email (ending in `iam.gserviceaccount.com`) with the **Viewer** role.
5. In GA4: Admin > Property details. Copy the numeric **Property ID** (not the G-... Measurement ID).
6. In Render, on the backend service > Environment, add `GA4_PROPERTY_ID` (the number) and `GA4_SERVICE_ACCOUNT_JSON` (the whole contents of the JSON file). Never put the file in GitHub, email or chat.

Limits to know: GA4 only sees visitors who accepted analytics cookies, so visitor numbers are lower than reality, and some small numbers may be hidden by Google's privacy thresholds. Google Ads traffic shows as "Google Ads" only if the Ads account is linked to GA4. WhatsApp traffic is only identifiable through tagged links from the Link Builder.

## 7. Weekly summary (rules-based)

Monday to Sunday, South African time, shown in Analytics (not emailed unless the owner later asks for it). Sales and conversion against the previous week; top products and sources; checkout problems (unresolved payments, abandoned checkouts, failed payments, open exceptions); delivery and margin concerns (orders where courier cost exceeded the delivery charged, products missing costs). Up to five actions, each triggered by a rule with its evidence shown, for example: "4 of 11 products have no cost price: add them on the Profit page", "Locker orders cost R12 more to ship than charged on average", "Product X has views but no add to cart in 30 days: check price, photos or description", "3 checkouts abandoned at payment this week", "No confirmed sale from Instagram campaign Y in 30 days". No AI service is used.

## 8. Decisions needed from the owner

1. Approve Phase A as described.
2. GA4: will you set up the access in section 6 (Phase B)?
3. Order attribution (Phase C): store traffic source on orders for consenting visitors? Recommended yes.
4. Advertising spend entry (Phase C): add it now, or later when you run paid ads?
5. Weekly summary: Admin page only (recommended), or also a weekly email to you?
