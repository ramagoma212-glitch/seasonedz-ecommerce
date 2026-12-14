# Milestone 208: Analytics and reporting endpoints

Admin page: **Admin > Analytics** (`/admin/analytics`). ADMIN role only, like Profit. Staff accounts get HTTP 403.

## Data sources and quality labels

- **Store database** is the only source for orders, money, costs, checkout and delivery.
- **Google Analytics 4** (optional) supplies visitors, sessions, product views, adds to cart and traffic sources. It only sees visitors who accepted analytics cookies.
- Every overview figure has `quality`: `measured`, `estimated` (partial coverage, for example consent-limited), `incomplete` (some inputs missing, for example product costs) or `unavailable` (`value: null`, shown as "Not available", never as zero). `note` explains why.

## Shared definitions

- **Confirmed order** (`CONFIRMED_ORDER_WHERE`, `services/profitability.service.ts`): payment PAID, not a test order, status not CANCELLED or REFUNDED. Unpaid payment attempts are never sales. Profit, Courier costs and Analytics all use it.
- **Periods** are South African time (`services/analyticsPeriod.ts`): midnight in Johannesburg, UTC+2, no daylight saving. The comparison period is the same number of days immediately before ("This month" compares with the same days of the previous month).
- **Order contribution** = order total less cost of goods, courier and packaging, only for orders with complete costs (`computeOrderProfit`). It is not net business profit: PayFast fees, referral commissions, advertising and overheads are not recorded per order.
- **Cost of a unit**: recorded at purchase, else today's product or option cost, else the bundle's parts. Unknown costs stay unknown.
- **Courier cost**: the booked cost (one parcel or every booked parcel of a multi-parcel shipment), else the saved estimate.
- **New customer**: the order is that email's first confirmed order ever.
- **Checkout started**: a checkout intent (email typed at checkout), one per email per South African day. Converted within 24 hours, recovered 1 to 30 days later, otherwise abandoned (or still in progress if under 24 hours old).
- **Channel**: `services/attribution.ts` `classifyChannel()` from UTM tags, click ids and the referring site, used for both orders and GA4 rows.

## Order attribution (consented visitors only)

`src/js/attribution.js` keeps the last visit that carried a source (utm_ tags, presence of gclid/fbclid, referring host, landing path, never a query string or click id) for 30 days, only while analytics consent is granted. It is sent with the order as `attribution` and stored in `OrderAttribution`. Orders placed before 14 December 2026, or by visitors who declined analytics, have no source and are reported as unattributed. Historical attribution is never inferred.

## Advertising spend

`MarketingSpend` rows are entered manually (date, platform, optional campaign, amount, optional notes). Advertising return = attributed confirmed revenue divided by spend, only for periods starting on or after 14 December 2026, and labelled as an estimate.

## Endpoints

All `GET` unless stated, under `https://api.seasonedzgroup.co.za/api/admin/analytics`, admin session cookie required, ADMIN role, `Cache-Control: no-store`. Responses use the standard envelope `{ success, message, data }`. Aggregates only: no customer names, emails or phone numbers (order numbers are included where an admin needs to open an order).

Period query (all reports except `weekly` and `status`): `period` = `today | yesterday | last_7_days | last_30_days (default) | this_month | previous_month | custom`; for `custom` also `from` and `to` (`YYYY-MM-DD`, at most 366 days). Invalid input returns HTTP 400 with a plain message.

| Endpoint | Returns |
| --- | --- |
| `/status` | GA4 connection (configured, property id, service account email, problem), attributed order count, spend entry count. No secrets. |
| `/overview` | `range`, `ga4` status, `metrics` (visitors, sessions, confirmedOrders, revenue, productRevenue, deliveryRevenue, discounts, refunds, costOfGoods, courierCost, packagingCost, contribution, margin, averageOrderValue, conversionRate, newCustomers, returningCustomers; each `{ value, previous, unit, quality, source, note }`), `costCoverage`. |
| `/sales` | Daily orders and revenue, by delivery method, by payment method, discount split (coupon, referral, preorder, other), refunded orders, confirmed order list. |
| `/products` | Per product and bundle: views, adds to cart, add-to-cart rate, orders, units, revenue, cost, contribution, margin, conversion, cost missing. Best sellers, not selling, products missing cost. |
| `/marketing` | By channel and by UTM campaign: sessions, visitors, orders, revenue, conversion, spend, advertising return. Unattributed orders, referral programme totals, spend entries. |
| `/checkout` | Funnel steps (with source and step rate, biggest drop), PayFast attempt outcomes, checkout outcomes, open exceptions and unresolved attempts now, paid rate by delivery method. |
| `/delivery` | By delivery method, free delivery, delivery subsidy, estimated against actual courier cost, orders needing attention, contribution and contribution after recorded advertising. |
| `/weekly` | Last complete Monday to Sunday week: eight summary sections and up to five rules-based recommendations, each with its evidence and action. Nothing is emailed. |
| `/ad-spend` | Spend entries for the period. `POST` creates `{ spendDate, platform: GOOGLE_ADS|FACEBOOK|INSTAGRAM|TIKTOK|OTHER, campaign?, amount, notes? }`; `PUT /ad-spend/:id` replaces; `DELETE /ad-spend/:id` removes. |

**For Milestone 209 (Sales and Marketing agents):** use these endpoints read-only. They currently require an admin session. Agent access should be added as a separate, revocable, read-only token that can only call the `GET` endpoints above, never the spend writes, orders, payments or courier routes. That token is not built in this milestone.

## GA4 setup (owner, free, about 10 minutes)

1. console.cloud.google.com, with the Google account that owns the GA4 property: create a project.
2. APIs and Services > Library: enable **Google Analytics Data API**.
3. IAM and Admin > Service Accounts > Create service account. Skip roles. Keys > Add key > JSON.
4. GA4 Admin > Property access management: add the service account email with the **Viewer** role.
5. GA4 Admin > Property details: copy the numeric **Property ID**. Check the property time zone is South Africa.
6. Render > backend service > Environment: `GA4_PROPERTY_ID` = the number, `GA4_SERVICE_ACCOUNT_JSON` = the whole JSON file contents (base64 also accepted). Never commit, email or paste the key anywhere else.

The backend signs its own token with Node's built-in crypto (no extra package), calls `properties/{id}:batchRunReports` once per period, caches results for an hour (5 minutes after a failure) and never logs the key or tokens. If GA4 is not configured or fails, every database figure still works and GA4 figures read "Not available" with the reason.
