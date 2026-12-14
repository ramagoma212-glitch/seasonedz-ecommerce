# Delivery Setup (Version 3, Milestone 25 — Preparation Only)

This document covers delivery rules and courier workflow **as they
exist today** plus **preparation only** for a future real courier
integration. No courier API is integrated, no courier credentials
exist anywhere in this codebase, and courier fulfilment remains
entirely manual.

## Current Delivery Fee Rule

- Standard delivery: **R80** flat rate.
- Free delivery: only for a **logged-in registered customer**, on a
  subtotal of **R650 or more**. A guest checkout always pays R80,
  regardless of subtotal.
- Version 7, Milestone 131 replaced the old flat "free from R700 for
  everyone" rule with this registered-account benefit — see
  `backend/src/config/delivery.ts`'s own header comment for the full
  rule and rationale.
- **Version 7, Milestone 152B**: a **digital-only** order (every line
  item `DIGITAL`, none `PHYSICAL`) is never charged a delivery fee —
  **R0** regardless of subtotal or registered-customer status, since
  there is nothing to physically deliver. A **mixed** order (at least
  one `PHYSICAL` item alongside digital ones) is charged the normal
  fee above, unaffected by the digital items also being present.

Eligibility is decided **only** from the verified `customer_session`
cookie (`req.customerUser.type === "REGISTERED"`, read in
`order.controller.ts` via `optionalCustomerAuth` and passed into
`order.service.ts`'s `createOrder()`) — never from anything a request
body claims. Whether an order has any physical item is likewise decided
only from the verified line items themselves
(`order.service.ts`'s own `verifiedItems`), never a client claim.

Single source of truth: `backend/src/config/delivery.ts`
(`STANDARD_DELIVERY_FEE`, `REGISTERED_FREE_DELIVERY_THRESHOLD`).
`backend/src/utils/money.ts`'s `calculateDeliveryFee(subtotal,
isRegisteredCustomer, hasPhysicalItems = true)` (Decimal-based, used
directly by `order.service.ts`'s real order transaction) and
`backend/src/services/delivery.service.ts`'s plain-number
`calculateDeliveryFee()`/`getDeliverySummary()` (for anything else that
needs the rule) both read from this one config module — the third
`hasPhysicalItems` parameter defaults `true` so every pre-Milestone-152B
caller keeps its exact prior behaviour unless it explicitly says an
order has no physical items. The frontend's own copy (`src/js/cart.js`,
used for the cart/checkout display before an order is even created)
still has its own matching constants and the same
`hasPhysicalItems`-parameter shape — this duplication is intentional
(client-side display estimate vs. server-side authoritative
calculation); the backend never trusts a client-supplied delivery fee,
customerId, registered status, or product-type composition regardless.

## Manual Courier Process

There is no courier API integration. Today, the full lifecycle is:

1. An order is created (`POST /api/orders`) with `Shipping.status:
   NOT_STARTED` and no courier details.
2. Once payment is confirmed — immediately for `BANK_TRANSFER`/
   `CASH_ON_DELIVERY` (nothing currently verifies those server-side
   beyond order creation itself), or via a verified PayFast ITN for
   `PAYFAST` (Milestone 22) — Seasonedz Group staff manually prepare
   the order.
3. Staff manually update `Order.fulfilmentStatus` and `Shipping`
   fields (`status`, `courierName`, `trackingNumber`, `trackingUrl`,
   `shippedAt`, `deliveredAt`) directly — there is no admin dashboard
   yet (out of scope for this milestone and several before it), so
   this happens via direct database access.
4. The customer's Track Order page reflects whatever was manually set
   — it is a real, honest status display, but it is **not** a live
   courier feed. See "Why Courier Tracking Is Not Live Yet" below.

## How Order Status and Fulfilment Status Should Work

Three separate status fields already exist on `Order` (unchanged by
this milestone, documented here for clarity since courier prep touches
all three):

| Field | Meaning | Set by |
|---|---|---|
| `Order.status` | Overall order lifecycle (`PENDING` → `CONFIRMED` → ... → `DELIVERED`, or `CANCELLED`/`REFUNDED`) | Order creation; PayFast ITN moves `PENDING` → `CONFIRMED` on a verified `COMPLETE` (Milestone 22) |
| `Order.paymentStatus` | Whether payment is confirmed | Order creation (`PENDING`); PayFast ITN (`PAID`/`FAILED`/`CANCELLED`) |
| `Order.fulfilmentStatus` / `Shipping.status` | Physical preparation/delivery progress (`NOT_STARTED` → `PACKING` → `READY` → `SHIPPED` → `DELIVERED`, or `RETURNED`) | Manually, by Seasonedz Group staff |

`fulfilmentStatus`/`Shipping.status` should only meaningfully advance
past `NOT_STARTED` once `paymentStatus` reflects a genuinely confirmed
payment (or, for bank transfer/cash on delivery, once staff have
otherwise confirmed the order) — this is a process expectation for
whoever operates the manual workflow today, not something enforced in
code yet (there's no admin dashboard to enforce it through).

## Future Courier Integration Options

No provider has been chosen. Realistic options for a future milestone,
similar in spirit to the email provider options documented in
`EMAIL_SETUP.md`:

- **The Courier Guy** — widely used in South Africa, has a developer
  API for rate quotes, waybill generation, and tracking.
- **PUDO** — locker/pickup-point network, useful if Seasonedz Group
  wants a cheaper collection-point delivery option alongside door-to-door.
- **Bob Go (formerly Bob Go / "Bobgo")** — a South African multi-courier
  aggregator API (quotes across several couriers at once), which could
  reduce the need to integrate multiple courier APIs individually.

Whichever is chosen, the integration work would replace the manual
steps above with real API calls, most likely inside a new
`courier.service.ts` alongside the existing `delivery.service.ts`
(delivery *fee* rules) and `payfast.service.ts` (a useful structural
parallel: a `*.service.ts` per external concern, an `*Enabled` flag,
and a config module).

## Future Courier Environment Variables (Documentation Only)

**Placeholders only — nothing here is read by any code yet, and none
of these should ever contain real values in this milestone:**

```
COURIER_PROVIDER=
COURIER_API_KEY=
COURIER_API_SECRET=
COURIER_WEBHOOK_SECRET=
COURIER_COLLECTION_ADDRESS_ID=
```

Following the same pattern as `PAYFAST_ENABLED`/`EMAIL_ENABLED`, a
future `COURIER_INTEGRATION_ENABLED` flag (already present, hardcoded
`false`, in `backend/src/config/delivery.ts`) would need to become a
real env-driven flag at that point, defaulting to `false`, with
credentials only eagerly required once it's explicitly turned on.

## What Not to Do Yet

- Do not add real Courier Guy, PUDO, Bob Go, or any other courier
  credentials anywhere (env files, code, or otherwise).
- Do not call any courier API, sandbox or production.
- Do not invent specific delivery timeframes (e.g. "3-5 business
  days") anywhere customer-facing unless that number is actually
  configured and meant — the current wording deliberately stays
  general ("times will vary").
- Do not claim live/real-time courier tracking exists anywhere in the
  UI — every tracking-related notice must stay honest that this is a
  manually-updated backend status, not a live feed.
- Do not build an admin dashboard for this (explicitly out of scope
  for this and prior milestones).

## Why Courier Tracking Is Not Live Yet

There is no courier API integrated, so there is nothing to poll or
receive webhooks from. Every "tracking" surface in this codebase
(`GET /api/orders/:orderNumber/tracking`, the Track Order page, the
order confirmation page) reflects `Order.fulfilmentStatus`/`Shipping`
fields that a human sets directly — the same honest framing already
established for payment (a browser redirect isn't proof of payment;
here, a status field isn't a live courier feed). This will only change
once a real courier provider is chosen and integrated in a future
milestone, at which point tracking data would come from that
provider's API/webhooks instead of manual entry.

## Automatic Courier Guy Booking (Version 7, Milestones 139-141 — foundation built, DISABLED by default)

Courier Guy quoting (Milestone 108) and manual admin booking (Milestone
112) are both real and live, gated behind `COURIER_GUY_ENABLED` and
`COURIER_GUY_BOOKING_ENABLED`. Milestone 139 adds the foundation for
**automatic** booking — triggered by the backend itself the moment a
PayFast payment is confirmed PAID, with no admin action needed — but
**this stays fully disabled in production until the owner explicitly
approves turning it on.**

### The new flag: `COURIER_GUY_AUTO_BOOKING_ENABLED`

A third, independent flag — separate from `COURIER_GUY_ENABLED` (quote)
and `COURIER_GUY_BOOKING_ENABLED` (manual admin booking). All three must
be `true` for automatic booking to ever run. Turning automatic booking
off never disables the admin's own manual quote/book flow, and vice
versa. **Defaults to `false`.**

### `COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` — the approved priority list (Milestone 141)

Automatic booking no longer relies on one fixed service code. Instead,
`autoBookCourierForPaidOrder()` calls the existing, read-only
`getCourierQuote()` first, then picks the **first code from this list
(in order) that actually appears in that order's live quote**:

```
COURIER_GUY_AUTO_BOOKING_SERVICE_CODES=LOF,ECO
```

- Comma-separated, case-insensitive, trimmed. Matched against each
  quote option's `serviceLevelCode` only (not `serviceLevelId`).
- If multiple quote options share the same approved code, the cheapest
  is chosen (first occurrence if tied on price).
- If the list is missing or empty, automatic booking safely skips
  every order and records `courierBookingError` — it never falls back
  to picking an arbitrary/cheapest service outside this list.
- **`SDX` (Same Day Express) is deliberately never included by
  default.** It is the one code that appears in *every* zone's quote
  (see the Milestone 140 finding below), which would make it tempting
  to include as a universal fallback — but it is a premium, same-day
  price tier, not an appropriate default for ordinary automatic
  fulfilment. Only `LOF` and `ECO` — the respective cheapest tier in
  each of the two zone families Seasonedz Group actually ships to —
  are approved by default.
- If neither `LOF` nor `ECO` appears in a quote (e.g. only `SDX` was
  returned), the attempt fails safely and is recorded, exactly like any
  other automatic-booking failure — no booking is ever made outside the
  approved list.

### `COURIER_GUY_DEFAULT_SERVICE_CODE` — legacy/reference only, no longer used

This single fixed-code variable predates the quote-first approach above
(Milestone 139) and is **no longer read by the automatic-booking
selection logic**. It is kept in code only for reference/rollback and
can be left unset. Do not rely on it — set
`COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` instead.

### Milestone 140 finding: a single fixed code is not enough

Real quote checks (2026-07-26, against 4 real orders covering Pretoria,
Johannesburg/Sandton, Polokwane, and Cape Town — all deleted afterward)
found that Courier Guy's own `/rates` response depends on the
**delivery zone relative to the collection address**, not just parcel
size:

- **Gauteng addresses** (Pretoria, Johannesburg/Sandton both confirmed
  identical): only "Local" tier codes are offered — `LOF` (Local
  Overnight, ~R117), `LSF`/`LSE` (Local Same Day Flyer/Economy,
  ~R134), `LOX` (Local Overnight Parcel, ~R135), plus `SDX` (Same Day
  Express, premium, ~R1031).
- **Everywhere else** (Polokwane, Cape Town both confirmed identical in
  code set, though `OVN`/`SDX` pricing varies by distance): only
  "national" tier codes are offered — `ECO` (Economy, ~R117), `OVN`
  (Overnight, R187-R197 depending on distance), plus `SDX` again.

**`ECO` and `LOF` never appear in the same quote response.** A fixed
`COURIER_GUY_DEFAULT_SERVICE_CODE` set to either one will make
automatic booking fail (safely — see below — but still fail) for
every order in the *other* zone. Since Seasonedz Group's collection
address is in Gauteng, this means roughly half of South Africa's
provinces would never auto-book successfully with a single fixed
code — not a rare edge case.

**Implemented in Milestone 141:** `autoBookCourierForPaidOrder()` now
calls `getCourierQuote()` first, then picks the first match from the
approved `COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` list (default
`LOF,ECO`) tried in priority order, rather than assuming one fixed code
is always present. If neither approved code appears in the quote, the
attempt fails safely and records `courierBookingError`, exactly as it
already did before. Automatic booking is still disabled by default
(`COURIER_GUY_AUTO_BOOKING_ENABLED=false`) until a real, controlled
live test is explicitly approved — see the checklist below.

### What happens on a real PayFast payment once enabled

`processPayfastNotification()`'s `"COMPLETE"` handling calls
`autoBookCourierForPaidOrder(orderNumber)` immediately after an order's
`paymentStatus` genuinely transitions to `PAID` for the first time —
fire-and-forget, exactly like the existing payment-confirmation email.
A duplicate ITN can never trigger a second attempt (the same
idempotency guard that protects the email protects this too). If
Courier Guy accepts the booking, the order gets the same
`courierShipmentId`/`trackingNumber`/etc. fields a manual booking would
save. If Courier Guy rejects it, is unreachable, or the order is
missing something it needs, the attempt fails safely: **the PayFast
payment itself is never affected, the order stays `PAID`**, and
`Shipping.courierBookingAttemptedAt`/`courierBookingError` are set so
an admin can see something needs attention — visible on the admin
order detail page. Retrying is simply using the existing manual
quote/book form on that same page; no separate "retry" button exists
because none is needed.

### Rollback and cancellation warning — read this before ever enabling

**Once a real Courier Guy shipment is created via the API, turning
`COURIER_GUY_AUTO_BOOKING_ENABLED` back to `false` (or reverting the
code) does not cancel that shipment.** The booking already happened on
Courier Guy's side and is a real, billable, physical-world commitment.
This codebase has no cancellation API call implemented anywhere. **A
wrong-address booking, or any booking that needs to be undone, must be
handled directly in the Courier Guy portal or via their support** —
never assume disabling the website feature undoes anything already
booked.

### Before ever setting `COURIER_GUY_AUTO_BOOKING_ENABLED=true` in production

1. Confirm `COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` (default `LOF,ECO`) still matches what Courier Guy actually returns, via a real, manually-confirmed quote first.
2. Get explicit owner approval for a real, controlled live test.
3. Watch the very first automatically-booked order closely in the admin dashboard.
4. Know how to cancel/correct a booking in the Courier Guy portal before you need to.

## Automatic Courier Delivery Status Sync (Version 7, Milestone 173 — built, DISABLED by default)

Updates the "Why Courier Tracking Is Not Live Yet" section above:
that's still true for any order without a real Courier Guy shipment
(Customer Collection, or a courier order not yet booked), but an order
**with** one now has its `Order.status`/`Shipping.status` kept current
automatically by ShipLogic's own "Tracking event" webhook — once the
owner completes the manual portal setup below. See
`courierStatusSync.service.ts` for the full mapping/effects engine and
`courierWebhook.controller.ts` for the receiving endpoint.

**Milestone 173A update:** after inspecting the real, live ShipLogic
production portal, the webhook subscription form's own "Authentication
type" offers a genuine **Static bearer token** option (field: "Auth
key") — a real, provider-native credential this backend didn't have to
invent a workaround for. The endpoint below and the owner steps
further down reflect that; the original 173 design (a secret embedded
in the URL path) was never registered in production and is no longer
how this works.

### Why a webhook, not polling

ShipLogic's own portal documentation confirms a webhook subscription
mechanism (Settings → Webhook subscriptions → "Tracking event" topic).
Their tracking/status GET endpoint could not be independently verified
against current official documentation (their API reference is a
JavaScript-rendered site this project's tooling could not access, and
no working API credentials were available to test one real call). The
webhook is therefore the preferred, better-verified mechanism; polling
was deliberately not built this milestone — see
`courierStatusSync.service.ts`'s own header comment.

### Owner action required — this feature does nothing until you do this

Deploying this milestone's code does **not** start receiving webhook
traffic. Two things need to happen, in order:

1. **Generate a secret and set two Render environment variables:**
   - `COURIER_GUY_STATUS_SYNC_ENABLED=true`
   - `COURIER_GUY_WEBHOOK_SECRET=<a long, random value — at least 24 characters, e.g. generated with `openssl rand -hex 32`>`

   The backend will refuse to start if the first is `true` without the
   second (same fail-loud discipline as `REFERRAL_ATTRIBUTION_SECRET`).
   Never commit this value or paste it anywhere public.

2. **Register the webhook in the ShipLogic/Courier Guy portal:**
   `Settings → Webhook subscriptions → Add webhook subscription`:
   - Topic = **Parcel tracking event**
   - Delivery URL = `https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event` (no secret in the URL)
   - Authentication type = **Static bearer token**
   - Auth key = the exact same value as `COURIER_GUY_WEBHOOK_SECRET` above
   - "Exclude tracking event list in webhook payload/body" = **leave OFF**, so the tracking-event detail this backend parses is actually included

   Sandbox and production are registered separately in that portal;
   register production only once you're confident this is working.

### Status vocabulary — a documented, evidence-based caveat

The raw status strings this backend recognises
(`courierStatusSync.service.ts`'s `KNOWN_STATUS_STAGE`) come from a
current third-party integration's documented ShipLogic status list,
**not** from ShipLogic's own official reference, which this project
could not access. An unrecognised status is always logged and safely
ignored — never guessed as `DELIVERED`. If ShipLogic's real webhook
payload turns out to use different field names or additional statuses
once a genuine event is observed, `courierWebhook.service.ts`'s
defensive, multi-candidate parser is the place to extend — nothing
about the security model or the safe-by-default status handling
depends on getting the vocabulary exactly right on the first attempt.

### Verifying it's working

Once both steps above are done, the fastest real check is the next
genuine physical order that reaches Courier Guy: watch its admin order
detail page for a "Latest Courier Guy Status" row appearing on its own,
without anyone touching the Update Shipping form. No fake order or fake
booking should ever be created just to test this.

## Milestone 206: Courier fulfilment workflow and owner setup

This section supersedes the earlier "automatic booking after payment"
description. After a verified payment the site now only *prepares* the
order (records the next step in its courier history). A courier is only
ever booked after a person has recorded the real packed parcel and an
authorised admin has approved the booking. Customer collection orders are
never booked. Historical orders (placed before 13 December 2026) are never
booked automatically.

### Where things are in Admin

- **Orders**: tabs for Awaiting payment, Paid, Awaiting packing, Ready for
  dispatch, Courier booked, In transit, Delivered, Customer collection and
  Delivery exceptions.
- **Order page, Fulfilment section**: contents estimate, packaging choice,
  final packed weight and size, "Get courier quote", "Approve & book
  courier", waybill, tracking, delivery costs and courier history.
- **Order page, Collection section** (collection orders): "Mark ready for
  collection and email the customer".
- **Courier** (Admin menu): connection status, booking cost limit, tracking
  emails, staff approval switch, packaging profiles; links to Product
  measurements and Courier costs.

### 1. Confirm the Courier Guy account works

1. Log in to the Courier Guy / Shiplogic portal and confirm the account is
   active and has a payment method.
2. In the portal's API or integrations area, create (or copy) the API key.
3. Ask Courier Guy which services the account may use, including whether
   **locker (pickup point) deliveries** are enabled.

### 2. Store the credentials (Render only, never in GitHub)

In Render, open the backend service, then **Environment**, and set:

| Variable | Value |
|---|---|
| `COURIER_GUY_API_KEY` | the API key (secret) |
| `COURIER_GUY_BASE_URL` | the API address Courier Guy gives you (sandbox first if offered) |
| `COURIER_GUY_COLLECTION_COMPANY`, `_STREET_ADDRESS`, `_LOCAL_AREA`, `_CITY`, `_ZONE`, `_CODE` | the dispatch address |
| `COURIER_GUY_COLLECTION_CONTACT_NAME`, `_PHONE`, `_EMAIL` | who the courier contacts at dispatch |
| `COURIER_GUY_ENABLED` | `true` to allow quotes (read-only, no charges) |

Leave `COURIER_GUY_BOOKING_ENABLED`, `COURIER_GUY_AUTO_BOOKING_ENABLED` and
`COURIER_GUY_LOCKER_PICKER_ENABLED` set to `false` (or unset) for now.
Save; Render redeploys. Admin, then Courier should now show "Courier Guy
connected: On" and "API key stored on the server: On". The key itself is
never shown anywhere on the site.

### 3. Check quotes and lockers

1. On a real paid order, record a parcel and click **Get courier quote**.
   Options with prices should appear. Nothing is booked or charged.
2. Locker search: the endpoint used (`GET /pickup-points?search=`) and the
   locker booking fields (`delivery_pickup_point_id`,
   `delivery_pickup_point_provider`) follow Shiplogic's naming but could not
   be verified against its documentation, which blocks automated readers.
   Ask Courier Guy to confirm them (or send their API document), then set
   `COURIER_GUY_LOCKER_PICKER_ENABLED=true`. Until then checkout keeps
   asking locker customers for their city and province, and staff enter the
   locker on the order page.

### 4. Enter measurements

1. Admin, then Courier, then **Product measurements**: the confirmed
   weights are already stored (ABC 108 g; Old and New Testament 187 g each;
   Mindfulness 260 g; Acrylic markers 24 colours 250 g). Weigh the
   60-colour marker set and the 12 rotating crayons and enter them. Book
   thickness is unknown, so book sizes stay "not verified".
2. Admin, then Courier, then **Packaging profiles**: add each real box or
   envelope: its weight when empty and its outside size when packed, plus
   its cost if you want it in the cost report.
3. On each order, choose the packaging, click **Use estimate**, check the
   result on the scale, correct it, tick "packed" and save. Booking stays
   blocked until this is done.

### 5. Tracking webhook

1. Create a long random secret (at least 32 characters) and store it in
   Render as `COURIER_GUY_WEBHOOK_SECRET`; set
   `COURIER_GUY_STATUS_SYNC_ENABLED=true`.
2. In the Shiplogic portal, add a tracking webhook pointing to
   `https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event`
   with the header `Authorization: Bearer <the same secret>`.
3. Admin, then Courier shows "Last courier update received" once events
   arrive. Never paste the secret into chat, email or GitHub.

### 6. One owner-authorised live test booking

Only with the owner's explicit go-ahead, because it costs a courier fee:

1. Set a **Booking cost limit** in Admin, then Courier.
2. Set `COURIER_GUY_BOOKING_ENABLED=true` in Render.
3. On one real paid order that genuinely needs sending: record the packed
   parcel, get a quote, approve and book.
4. Check: tracking number shown, **Open waybill to print** works, the
   customer received the dispatch email, the booking appears in the
   Shiplogic portal, and the actual cost matches the quote.
5. If the page says the booking outcome is unknown, do not retry. Check
   the portal and use the reconcile buttons on the order page.

### 7. Turning on automatic booking later

Only after several manual bookings went smoothly:

1. Make sure `COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` lists the approved
   services (for example `LPF,ECO`, see Milestone 206.6) and a booking cost limit is set.
2. Set `COURIER_GUY_AUTO_BOOKING_ENABLED=true`.
3. From then on, an order books itself when staff confirm it packed, using
   the first approved service within the cost limit. Anything above the
   limit, any missing service and every historical order still waits for a
   person.

### Milestone 206.1: automatic packaging (what staff do, and what to set up once)

Once set up, a normal paid order arrives with its packaging, packed weight
and outside size already filled in (and a courier quote, once Courier Guy
is connected). Staff only pack it, click **Confirm packed**, and approve
the booking. Typing measurements is only needed for exceptions.

How the site chooses:

1. **One unit of one product (or one bundle):** uses that product's
   default packaging. Packed weight = verified product weight (bundles: the
   sum of their parts) + the packaging's empty weight. Size = the
   packaging's outside size.
2. **Several items or quantities:** picks the smallest *verified*
   packaging whose inside size fits all items stacked flat and whose
   maximum contents weight is not exceeded. This needs each item's size to
   be verified.
3. **Anything missing** (an unweighed product, an unverified size, no
   verified packaging that fits): the order shows the reason and staff
   weigh and measure that parcel by hand. Nothing is guessed.

The measurements are saved on the order as a snapshot. A booked shipment
never changes. Since Milestone 206.2, open orders that are not booked and
were not measured by hand are refreshed automatically when packaging or
product measurements change.

One-time setup:

1. Admin, then Courier, then **Packaging profiles**: for each real box or
   envelope enter its empty weight, outside size, inside size and the
   most it can safely hold, then tick **Verified**. Unverified profiles are
   never used automatically.
2. Admin, then Courier, then **Product measurements**: choose each
   product's (and each bundle's) **Default packaging for one unit**.
3. Weigh the 60-colour marker set and the 12 rotating crayons, and measure
   book thickness, then tick their sizes as verified. Until book thickness
   is verified, orders with more than one book are measured by hand.
4. For orders paid before this was set up, open the order and click
   **Choose packaging again**.

### Milestone 206.2: standard A4 courier packaging

Every physical product, variant and bundle now ships in one shared
packaging profile, **Courier Guy A4 Flyer** (a flexible plastic bag,
nominal 35 x 25 cm). It is also the store's standard packaging (Courier
Settings, **Standard packaging for every order**), so new products get it
automatically. Variants use their product's packaging unless one is chosen
for the variant itself.

How a bag differs from a box:

- **Packed weight** = the products' recorded weights + the bag's empty
  weight. If either is unknown, the weight stays unknown.
- **Packed height** = the stacked thickness of the items + the bag's height
  allowance (never below 1 cm). If any item's thickness is unknown, the
  height stays unknown.
- **Length and width** = the bag's usable flat size.
- **Fit rule:** an item fits when its length plus the total stack thickness
  fits the bag's length, and its width plus the stack thickness fits the
  bag's width. An A4 book (29.7 x 21 cm) fits up to 4 cm of stacked
  thickness in a 35 x 25 cm bag.
- Orders that are larger, thicker or heavier than one bag allows are
  flagged **Needs staff** and listed under **Exceptions**. Staff pack them
  in suitable packaging and enter the measured parcel.

Until everything is verified, each paid order gets an **estimate**: the
known values are filled in, unknown ones say "Unknown", and the order lists
what is still needed. Staff can confirm it packed, but booking stays
blocked. A quote is fetched automatically (once Courier Guy is connected)
only when all four values are known; it is shown for guidance.

What the owner does once, so standard orders need no typing at all:

1. Take one empty flyer bag. Weigh it, measure its usable flat length and
   width (without the seal flap), and decide whether you want a small
   height allowance. In Courier Settings, enter these on **Courier Guy A4
   Flyer** and tick **Verified**. A profile can't be marked verified
   without its empty weight. Optionally add the bag's cost and the most
   its contents may weigh.
2. In Product measurements, enter each book's thickness, check the
   lengths, widths and weights, and tick **Length, width and height
   measured**. Do the same for the marker sets and the crayons.
3. Open orders update by themselves. Booking still needs an owner to
   approve it, and chargeable booking stays switched off in Render until a
   live test booking is authorised.


### Milestone 206.3: automatic multi-parcel packing

Orders that don't fit one flyer are no longer sent to staff. The system
splits them across as many **Courier Guy A4 Flyers** as needed. There is no
fixed number of books per bag. A flyer takes items until the next one would
break one of these rules:

- **Size:** the same fit rule as above. An item's length plus the stack
  thickness must fit the bag's length, and the same for its width.
- **Weight:** the flyer's **Max packed weight** (products plus the empty
  bag). This starts at **2 kg**. The 5 kg local flyer allowance is not
  assumed. The **Max contents weight**, if set, also applies.
- An item that can't fit even one empty flyer (too long, too thick or too
  heavy on its own) makes the order **Needs staff** as before.

Items are placed largest first (first-fit decreasing). Bundle parts are
placed separately but keep their bundle name. Each parcel records its
number, contents, packed weight, outside size, packaging allowance and what
is still unverified. Packaging cost is the flyer cost times the number of
flyers.

What staff see on the order: a table of parcels (contents, weight, size,
status), **Confirm packed** as before (pack each flyer as listed and write
its parcel number on it), the courier quote for the whole order, and
**Approve & book**. For unusual orders, **Unusual order? Choose which
items go in each flyer** lets staff move items between flyers. Every item
must be placed exactly once, and each flyer is checked and measured with
the same rules. **Back to the automatic plan** undoes it. Staff who pack
by hand can also enter several measured parcels.

Quotes and booking:

- **Door delivery:** one shipment carrying every parcel, quoted and booked
  in one request using the parcels list in Courier Guy's API.
- **Locker delivery:** Courier Guy has not confirmed that one locker
  booking can hold several parcels, so Courier Settings > **Parcels per
  locker shipment** starts at **1**. A two-flyer locker order becomes two
  separate shipments. Each one has its own quote, cost, tracking number
  and waybill. A service is offered only if it is quoted for every
  shipment, and its price is the total.
- **Service weight limits:** Courier Settings > **Service weight limits
  per parcel** takes one line per service, for example `LOX: 2`. A
  service is shown but can't be booked (or auto-booked) when any parcel is
  heavier.
- **Cost check:** the booking cost limit applies to the whole order. Any
  quote that costs more than the delivery fee the customer paid is
  flagged. Customer delivery rates are unchanged.
- **No double booking:** split shipments are booked one at a time. Each one
  is claimed before it is sent and recorded straight after. If one is
  refused, the others stay booked and the order shows **Partly booked**.
  Approving again books only the missing shipments. If a shipment's
  outcome is unknown, the order locks until staff check the Courier Guy
  portal and reconcile that shipment. The customer gets one dispatch email
  listing every tracking number, only once all shipments are booked.
- **Waybills:** one per shipment (**Waybill 1**, **Waybill 2**). Door
  orders with several parcels have one waybill covering the shipment.

Automatic courier status sync follows single shipments only. For split
locker orders, follow each shipment in the Courier Guy portal and mark the
order shipped and delivered by hand.

**Below the scale's resolution:** the rotating wax crayons read 0.00 on
the owner's scale. This is recorded as "too light for the scale", not as a
zero weight. The weight stays empty. Any order containing the crayons
stays blocked from booking until they are weighed on a more precise scale
(for example a 0.01 g kitchen or jewellery scale) and the weight is
entered. In Product measurements, the **The scale read 0.00** box records
this for any product. Entering a real weight clears it.

Still to confirm with Courier Guy before booking is switched on:
whether one locker booking can take several parcels (then raise
**Parcels per locker shipment**), each service's real per-parcel weight
limit, and whether the label endpoint returns every parcel's label for a
multi-parcel shipment.

### Milestone 206.5: Courier test quote (prices without an order)

**Admin, then Courier, then Test quote** (`/admin/courier-test-quote`).
Only admins can use it (staff are refused). It asks Courier Guy what a
delivery would cost, using the API key and dispatch address already stored
in Render. It calls Courier Guy's rates endpoint (`POST /rates`) and
nothing else. No order, shipment, courier event, email, product or
packaging measurement is created or changed, and nothing is charged.

- **From:** the dispatch address from Render, shown as is.
- **To:** any South African address, or the Sandton and Cape Town examples.
- **Parcels:** 1 to 10, each with its own weight and size. "Start from
  packaging" fills in the length and width of a saved packaging profile
  (such as the A4 flyer); type the packed weight and thickness. These test
  numbers are never saved or marked verified.
- **Results:** each service's name, code, price including VAT, the price
  excluding VAT when Courier Guy gives it, the delivery estimate, and the
  cheapest total.
- **Customer fee comparison:** pick door delivery, locker delivery or free
  delivery to see the profit or shortfall against what the customer pays
  (minus the packaging's cost when a packaging with a cost is chosen).
  Customer prices never change from here. Locker deliveries can't be priced
  yet (that needs the locker details Courier Guy still has to confirm), so
  the locker fee is compared with a door price.
- **Errors** are named: Courier Guy rejected the API key, could not use the
  address or parcel, is not answering, or the details need fixing.
- **Limit:** 30 test quotes per 15 minutes.

### Milestone 206.6: live services, preferred services and what is still to verify

**Live quotes (13 December 2026, production account).** Courier Guy now
returns different service codes from the July checks:

| Zone | Codes returned | Cheapest |
|---|---|---|
| Gauteng (Pretoria to Sandton) | LPF Local Priority Flyer, LPP Local Priority Parcel, LSP Local Same Day Parcel, LSF Local Same Day Flyer, SDX Same Day Express | LPF |
| Other provinces (Pretoria to Cape Town) | ECO Economy, PRI Priority, SDX Same Day Express | ECO |

`LOF` and `OVN` no longer appear. Courier Guy's own answer lists
`legacy_code: LOF` under LPF, so LPF is the renamed LOF. The default for
`COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` is now `LPF,ECO`. Production
Render still sets this variable to `LOF,ECO` (the live Test quote page
said "None of LOF, ECO was offered" for Sandton), so change it there to
`LPF,ECO`, or delete it so the default applies. Admin, then Courier shows
the list in use under "Services allowed for automatic booking".
Automatic booking stays off. Before it is ever switched on, ask Courier
Guy to confirm for this account: LPF's maximum weight and size per flyer
and per shipment, whether LPF may carry more than one flyer, and ECO's
limits. Enter any stricter limit in Courier Settings under
"Service weight limits per parcel" (for example `LPF: 2`); a service
over its limit is never chosen.

The Test quote page marks the proposed preferred service ("Proposed
preferred") using the same rule automatic booking would use.

**Two flyers costing the same as one (Sandton, R128.86). Resolved.**
Checked live on 13 December 2026 with "What was sent and Courier Guy's
breakdown". Both parcels reach Courier Guy, and Courier Guy counts both:
the two-flyer quote shows a charged weight of 3 kg (1.8 + 0.9 kg, rounded
up) against 1 kg for one flyer. The price is per shipment, not per
parcel. LPF's base charge is R109.20 (VAT included) at both 1 kg and
3 kg, plus an 18% fuel surcharge (R19.66), so R128.86. A single 2.7 kg
flyer also costs R128.86. ECO to Cape Town is a flat rate that rises with
weight: R109.20 at 1 kg, R119.60 at 3 kg, plus the 18% fuel surcharge
(R128.86 and R141.13). Still to confirm with Courier Guy: the weight at
which LPF's price steps up, and whether LPF may carry more than one flyer
per shipment.

**Locker API (still off).** Checkout's locker picker and locker quotes use
`GET /pickup-points?search=` and the booking fields
`delivery_pickup_point_id` and `delivery_pickup_point_provider`. These are
unconfirmed. To verify:

1. Ask Courier Guy for their locker (pickup point) API document, and
   confirm: the search endpoint and its fields (id, provider, name,
   address); the fields for quoting and booking to a locker; whether one
   locker booking can carry several parcels; locker size and weight limits;
   which services and prices apply from our door to a locker.
2. If the names differ, they are changed in code first.
3. Then an admin-only locker search and locker price can be added to the
   Test quote page, so lockers can be checked without touching checkout.
4. Only after real locker prices are seen, set
   `COURIER_GUY_LOCKER_PICKER_ENABLED=true` and, if allowed, raise
   "Parcels per locker shipment".

**Waybill (needs a real booking).** The waybill button calls
`GET /shipments/label?id=<shipment id>` (unconfirmed). It can only be
tested on the one owner-approved test booking: after booking, click
**Open waybill to print**. A PDF or a link should open. If it fails, note
the message and print the waybill from the Courier Guy portal instead.
Ask Courier Guy to confirm the label endpoint and whether a shipment with
several parcels returns every parcel's label.

**Tracking webhook (still off).** The secret is stored in Render. The
address currently answers 404 because tracking updates are off, which is
correct. Just before the test booking:

1. In the Courier Guy portal: Settings, Webhook subscriptions, Add. Topic
   **Parcel tracking event**; URL
   `https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event`;
   authentication **Static bearer token** with the same secret as
   `COURIER_GUY_WEBHOOK_SECRET`; leave "Exclude tracking event list" off.
2. In Render set `COURIER_GUY_STATUS_SYNC_ENABLED=true`.
3. A request without the secret now gets 401 (correct). Events for
   unknown waybills are logged and ignored, so a portal "test" event will
   not show in Admin. The real check is the test booking: its order page
   should show a "Latest Courier Guy status" by itself, and Admin, then
   Courier shows "Last courier update received".

### Milestone 206.7: product costs and profit

The owner kept every customer price: collection free, locker R60, door
R90, free delivery from R350. Nothing in this milestone changes a price,
a delivery fee or the threshold, and there is no dynamic delivery pricing.

- **Admin, then Profit** (ADMIN accounts only; staff see "no permission").
  - **Product costs** (`/admin/product-costs`): what one unit of each
    product costs. Products with options take a product cost that every
    option uses unless the option has its own. A bundle with no cost of
    its own uses the sum of its parts' costs. The standard flyer's cost is
    entered under Courier, Packaging.
  - **Profit report** (`/admin/profit`, by month or all time): paid orders
    only. Profit = what the customer paid, less cost of goods, courier
    cost and packaging. Not included yet: PayFast fees, gift wrap
    materials and referral commissions. Orders missing a cost are listed
    but left out of the profit total.
  - **Delivery against courier cost**: delivery charged compared with the
    courier cost of each courier order (actual booked cost, else the
    recorded estimate, else the proposed preferred service of the quote
    saved on the order), plus how many orders cost more to send than the
    customer paid. Free-delivery orders show the whole courier cost as a
    loss, by design.
- **Costs are snapshotted.** From this milestone each new order line
  records its unit cost at the moment of purchase
  (`OrderItem.unitCostPrice`), so later cost changes never rewrite past
  profit. Older orders use today's costs and are marked as such.
- Costs are never returned by any public endpoint or shown to customers.
- Migration `20261216000000_product_costs_m206_7` (additive: two nullable
  columns) was applied to production before the code was deployed.

### Milestone 206.8: courier checks (lockers, waybill, tracking)

**Admin, then Courier, then Courier checks** (`/admin/courier-checks`,
ADMIN accounts only). Read-only checks against the live Courier Guy
account. Nothing here books a shipment, saves an order or costs anything,
and checkout is not affected. Chargeable booking, automatic booking and the
checkout locker picker all stay off.

1. **Find lockers.** `GET /pickup-points?search=...&type=locker` (or every
   pickup point). Shows what Courier Guy answered, the lockers this site
   could read, and the raw field names of the first result. If some
   results "could not be read", the field names differ from what the code
   expects and must be corrected before the locker picker is switched on.
2. **Price a parcel to a locker.** Uses the Test quote (`POST /rates`
   only) with `delivery_pickup_point_id` (and
   `delivery_pickup_point_provider` when known) instead of an address:
   exactly what a locker order sends. Compared with the R60 locker fee.
3. **Waybill and tracking for a shipment booked in the portal.** For a
   shipment the owner booked themselves in the Courier Guy portal:
   `GET /shipments/label?id=<shipment number>` (PDF or link) and
   `GET /tracking/shipments?tracking_reference=...` (then `?waybill=...`
   if the first name is refused). Both only read.
4. **Tracking messages (webhook).** New in this milestone:
   - **Observe only** (the default, `CourierSettings.trackingSyncObserveOnly`):
     an authenticated tracking message is logged with the order it would
     match, and nothing else happens: no order or shipping change, no
     customer email. If the setting cannot be read, the message is only
     logged (fail safe).
   - Every authenticated message is listed on the Courier checks page
     (`CourierWebhookReceipt`: time, result, status word, waybill
     references, matching order, top-level field names; no secrets and no
     customer details).
   - To verify: register the webhook in the portal (steps above), set
     `COURIER_GUY_STATUS_SYNC_ENABLED=true` in Render, and watch messages
     arrive for a shipment booked in the portal. When the status words and
     matches look right, press **Start applying tracking to orders**.
   - On 13 December 2026 no order had a courier shipment id or tracking
     number, so no past order can be matched by a tracking message.
- Migration `20261217000000_courier_checks_m206_8` (additive: one column
  with a safe default and one new table, RLS on, no public grants) was
  applied to production before the code was deployed.

### Live results of the courier checks (13 December 2026)

Run on the live site with the owner signed in. Nothing was booked or saved, and courier charges stayed at R0.

- Locker search works with the account's production key. Courier Guy answers `GET /pickup-points` with `pickup_points` and `count`. Each point has `pickup_point_id` (for example CG10), `pickup_point_provider` (`tcg-locker`), `name`, `type`, `lat`, `lng`, a nested `address` (street_address, local_area, city, code, zone), trading hours, `available_compartment_sizes` (V4-XS, V4-S, V4-M, V4-L, V4-XL) and `status`. These are the field names the site already reads.
- Searches returned 46 lockers for Sandton, 183 for Pretoria and 9 for postal code 0183.
- A locker price for one test flyer (0.5 kg, 35 x 25 x 3 cm) to Erasmia Crossing (CG1079) came back as three Door to Locker services, priced by compartment size: D2LS - ECO R97.01, D2LM - ECO R129.71, D2LL - ECO R191.84 (incl. VAT, with a locker fuel surcharge). Against the R60 locker fee the cheapest is a R37.01 shortfall.
- The locker service codes are `D2LS - ECO`, `D2LM - ECO` and `D2LL - ECO`, not LPF or ECO. Before locker booking is ever switched on, the owner must confirm which compartment size the flyer uses (the flyer size has not been checked against Courier Guy's compartment sizes) and the preferred locker code must be set to match.
- Waybill and tracking remain unproven: they need a shipment booked by the owner in the Courier Guy portal.

## Milestone 206.9: locker compartments, checkout locker choice and book costs

Customer prices are unchanged: collection free, locker R60, door R90, free delivery from R350. Booking and automatic booking stay off.

### Book costs (entered 13 December 2026, owner figures)

ABC R30, Old Testament R55, New Testament R55, Mindfulness R63 (the physical books only). Bundle costs are worked out from their parts: the Old and New Testament bundle is R110. Bundles with markers or crayons stay incomplete until those costs are entered under Admin, Profit, Product costs. Historical orders were not changed: the profit report uses today's costs for them and marks them as such.

### Locker compartments

Locker orders now use their own services, smallest first: `D2LS - ECO` (Small), `D2LM - ECO` (Medium), `D2LL - ECO` (Large). These are the codes Courier Guy returned in live quotes on 13 December 2026. The list can be changed with `COURIER_GUY_LOCKER_SERVICE_CODES` in Render, but the default already matches.

- The Small compartment is tried first. A larger one is used only when the parcel is too heavy or too large for the smaller one, or the smaller one was not offered.
- Fit can only be checked once the compartment limits are entered under Courier settings, Service limits per parcel, one line each, for example `D2LS - ECO: weight kg, length x width x height cm` with the figures Courier Guy confirms for the account. No sizes are assumed: none were published where they could be checked.
- Until those limits are entered, quotes and the profit estimate use Small, and the Test quote says the fit has not been checked. Automatic booking never books a locker order without entered limits, even if automatic booking is switched on.
- Door orders keep `COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` (should be `LPF,ECO`).

### Checkout locker choice

The checkout locker search now asks Courier Guy for lockers only (`type=locker`) and never offers a point marked hidden or not online. Courier checks, section 5, runs this exact search and the checkout locker list while the checkout picker is still off, and shows the fields an order would save for the chosen locker (through the same order validation and saving code). No order is created.

To switch the picker on for customers: set `COURIER_GUY_LOCKER_PICKER_ENABLED=true` in Render. Customers then must pick a locker for locker delivery, and staff still approve every booking.

### Tracking webhook

Tracking messages are logged only (observe only) by default. See Milestone 206.8 for registering the webhook in the Courier Guy portal and switching on `COURIER_GUY_STATUS_SYNC_ENABLED`.

### Locker limits and checkout locker checks (13 December 2026, later the same day)

Published compartment limits (owner supplied, from Courier Guy's published locker material) are now stored in Courier settings:

| Service | Max weight | Max size (cm) |
|---|---|---|
| D2LS - ECO (Small) | 5 kg | 60 x 41 x 8 |
| D2LM - ECO (Medium) | 10 kg | 60 x 41 x 19 |
| D2LL - ECO (Large) | 15 kg | 60 x 41 x 41 |

- The production rate responses carry no compartment size or weight limits of their own (only charged, actual and volumetric weight), so these published limits are the ones applied. The A4 flyer keeps its own stricter 2 kg packed limit.
- Courier Guy's terms allow one package per locker compartment, so `Parcels per locker shipment` stays at 1: a locker order with several parcels is booked as separate shipments until the API confirms one shipment can reserve several compartments.
- The locker docs site (api-docs.tcglocker.co.za) only renders in a browser and the terms page refuses automated readers, so these figures could not be cross-checked automatically.

Checkout now only accepts a locker that came from its own locker search: the search signs each locker it lists (hidden and offline lockers are never listed), and order creation refuses a locker that is missing that signature, edited, or older than 48 hours. With the picker on, a locker order must name a locker. The signature uses the existing `REFERRAL_ATTRIBUTION_SECRET`, so no new setting is needed. Rotating that secret only means customers mid-checkout pick their locker again.

#### Switching the checkout locker picker on

1. Courier checks, section 5: search a few towns, pick lockers, and confirm "Came from the locker search" says Passed and "Saved id matches" says Yes.
2. In Render set `COURIER_GUY_LOCKER_PICKER_ENABLED=true` and let the backend redeploy.
3. Checkout then shows "Choose your Courier Guy locker" for locker delivery. The R60 locker fee and free delivery from R350 are unchanged. Booking stays off: staff see the chosen locker on the order and book it themselves once booking is authorised.
4. To switch it off again, set the variable back to false. Locker orders then go back to "we arrange the nearest locker".

## Milestone 206.10: locker picker for customers

Checkout's locker picker was made easier to use. Nothing about how a locker is checked or charged changed.

- Search by suburb, town, postal code or locker name. Courier Guy lists results by locker ID, so the server now puts the closest matches first (name, then suburb or postal code, then town, then street), before the 20 result cap.
- Five lockers show first. "Show more lockers" adds five at a time.
- Picking a locker folds the search into a short summary (name, address, "Change locker").
- The pick is kept for the browser tab (sessionStorage) so leaving checkout and coming back keeps it. It is dropped after 47 hours (the signature lasts 48), after "Change locker", after the order is placed, or when the server refuses it.
- The server still checks the search signature on every order. A refused locker reopens the search with the server's message; no order is created.
- Delivery prices are unchanged: Collection free, Locker R60, Door R90, free delivery from R350.

## Milestone 206.11: tracking, waybills and the first live shipment

This section is the owner's runbook for finishing the Courier Guy setup. Nothing in it has been done for you: every step that changes Render, the Courier Guy portal or a real order is yours to take.

### What was checked and changed

- **Webhook URL (production):** `https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event`. On 14 December 2026 it answered 404 to every request, which means automatic tracking is switched off on Render (or no webhook secret is set). No tracking message has ever been received (0 receipts).
- **Authentication:** only the `Authorization: Bearer <secret>` header is accepted. A missing or wrong token gets 401 and is never logged. The secret is compared in constant time.
- **Observe only is on** (Courier checks page, section 4). In this mode every message is logged with the order it matches, and nothing else happens: no order change, no customer email.
- **Orders sent as several shipments now track properly.** Before this milestone, a message for one shipment of a split locker order matched nothing. Now each shipment keeps its own Courier Guy status, and the order moves on only when every shipment has reached that stage. An order is marked delivered only when all its shipments are delivered, and never while one of them is not booked or was returned.
- **Several parcels in one shipment:** if Courier Guy reports parcels one at a time, a "delivered" message naming some of the parcels is recorded and the order waits; it is marked delivered once every parcel has been reported, or when a message covers the whole shipment.
- **Customer pages and emails:** Track Order shows the chosen locker instead of a blank ", "; the account order page shows the locker and one tracking number per shipment; "on its way" and "out for delivery" emails list every tracking number of a split order. A Courier Guy tracking link is shown only when Courier Guy returns one at booking.
- **Owner-signed-in live check (14 December 2026, read only):** Admin, Courier checks reported the production key connected to `api.portal.thecourierguy.co.za`, a webhook secret set, dispatch address and contact complete, auto-booking codes `LPF,ECO`, locker codes `D2LS - ECO, D2LM - ECO, D2LL - ECO`, and flags: quotes on, booking **on**, auto-booking off, status sync **off**, locker picker on. A waybill lookup for a made-up shipment number reached Courier Guy, which answered "could not find shipment" (so the key and the label address are accepted, but a real label has not been seen). A tracking lookup for a made-up number got 404 for `tracking_reference` and "Invalid or incomplete input" for `waybill`, which suggests `tracking_reference` is the right field; a real waybill number will confirm it.
- **Database:** migration `20261218000000_split_tracking_m206_11` (additive, nullable columns only) was applied before the code was deployed. Row counts were identical before and after.

Not proven yet, and not claimed: the real webhook payload, the real label (waybill) response and the real tracking response. Courier Guy's API documentation refuses automated readers (HTTP 403), and no shipment has been booked. The first owner-authorised shipment will prove or correct them.

### Render settings the owner must check (Render dashboard, Environment)

| Setting | Should be | Why |
| --- | --- | --- |
| `COURIER_GUY_BOOKING_ENABLED` | `false` until you book the authorised shipment | Still `true` at the 206.11 live check (14 December 2026). Change it now. While `false`, Admin cannot book anything. Set it `true` only for the authorised booking (see below). |
| `COURIER_GUY_AUTO_BOOKING_ENABLED` | `false` | Automatic chargeable booking stays off. |
| `COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` | `LPF,ECO` (or delete it) | Already `LPF,ECO` at the 206.11 live check. No change needed. |
| `COURIER_GUY_STATUS_SYNC_ENABLED` | `true` | Still `false` at the 206.11 live check, which is why the webhook answers 404. Turns the webhook on (observe only first). |
| `COURIER_GUY_WEBHOOK_SECRET` | a random value, 32 or more characters | Already set at the 206.11 live check. Keep it, or replace it if you no longer have a copy for the portal. Must match the portal's Auth key exactly. The server refuses to start if sync is on without it. |
| `COURIER_GUY_LOCKER_PICKER_ENABLED` | `true` | Already live for customers. |

Changing Render settings restarts the backend. Never paste the secret anywhere except Render and the portal.

### Register the webhook (Courier Guy portal)

1. Sign in to the Courier Guy (ShipLogic) portal, production account.
2. Settings, Webhook subscriptions, Add webhook subscription.
3. Topic: **Parcel tracking event**.
4. Delivery URL: `https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event`
5. Authentication type: **Static bearer token**. Auth key: the same value as `COURIER_GUY_WEBHOOK_SECRET`.
6. Leave "Exclude tracking event list in webhook payload/body" **off**.
7. Save.

### Check the authentication without revealing the secret

After Render has restarted with the two settings above, from any computer:

```
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event
curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Authorization: Bearer wrong-value" https://api.seasonedzgroup.co.za/api/webhooks/courier-guy/tracking-event
```

Both must print `401`. A `404` means sync is still off or the secret is missing. Never test with the real secret on the command line; the correct token is proven by the first real message showing in Courier checks, section 4.

### Observe-only testing

Leave section 4 on "Observe only". After the authorised shipment is booked, every message Courier Guy sends appears in "Last 20 tracking messages" with the order it matched, the raw status and the field names of the message (never their values). Switch to "Start applying tracking to orders" only when:

- the messages show the right order in "Matching order" (not "None"), and
- each status word is marked "recognised" (a word marked "not recognised" is never acted on).

If either is wrong, stay in observe only and send the receipt details (order, status, field names) for a parser correction. Applying tracking can then email the customer at each stage (on its way, out for delivery, delivered), once per stage.

### The one owner-authorised live shipment

This costs one real Courier Guy charge (roughly R97 to R130 for a locker, R109 to R130 for door delivery). Do it only when you decide to.

1. Use a real paid order. If you place one yourself to test, that is a real order and payment.
2. Admin, Orders, open the order. Pack it. Weigh and measure the packed parcel and enter the real values (booking is refused until the parcel is measured and confirmed).
3. Click **Confirm packed**, then **Get courier quote** and check the price.
4. In Render set `COURIER_GUY_BOOKING_ENABLED=true` and wait for the restart. Keep automatic booking off.
5. Back on the order, click **Approve & book courier**. One booking is created; a second click can never book twice.
6. Click **Open waybill to print** (or **Waybill 1, 2...** for a split locker order). If the site cannot read Courier Guy's answer, it says so; print it from the Courier Guy portal instead and report what happened.
7. Attach the waybill and hand the parcel to the courier.
8. In Render set `COURIER_GUY_BOOKING_ENABLED=false` again if you don't want more bookings yet.
9. Watch Courier checks, section 4, as the parcel moves. Section 3 can also look up the waybill and tracking by shipment number.

Evidence to keep: the booking in the order's courier history, whether the waybill opened from Admin, and the first tracking messages in section 4. Only after this can waybills and tracking be called working.

### Approving, booking, printing and tracking an order in Admin

- **Approve and book:** Admin, Orders, open a paid courier order. The stage line says what is next: Awaiting packing, Ready for dispatch, Courier booked, In transit, Delivered. Pack, confirm the parcel, get a quote, then **Approve & book courier** (admins only, unless staff approval is allowed in Courier Settings). Booking stays impossible while Render's booking switch is off.
- **Print:** after booking, **Open waybill to print**. A split locker order has one waybill per shipment.
- **Track:** the order shows the latest Courier Guy status (and each shipment's own status for a split order). With tracking in observe only, update the order status yourself; once applied, it moves on by itself.
- **Problems:** "Booking needs checking" means an attempt had an unknown outcome. Check the Courier Guy portal before doing anything, then reconcile on the order.

### Measurements still outstanding

None of these block a manual booking (staff always measure the packed parcel). They only affect automatic estimates and any future automatic booking:

- **Courier Guy A4 Flyer** (the only packaging, default for every product): empty weight, height allowance and cost unknown; not verified.
- **Books SG-0001 to SG-0004:** weights verified; thickness missing, size not verified.
- **Marker set 24 colours (SG-0011):** weight verified (250 g); size 20 x 18 x 3 cm entered but not verified.
- **Marker set 60 colours (SG-0012):** no weight or size.
- **Crayons 12 colours (SG-0006):** weight below the scale's resolution; no size.
- **Bundles:** nothing needed; they add up their parts.

## Milestone 206.13: automatic courier fulfilment

Goal: staff pack, press **Pack and confirm**, print the waybill and hand the parcel over. Everything else happens by itself once the first real shipment has proven the connection.

### What is automatic

- **After verified payment:** packaging is chosen, the parcel's weight and size are worked out, a several-item order is split over as many A4 flyers as it needs, and a Courier Guy quote is fetched (all from 206.1 to 206.3, unchanged).
- **Pack and confirm** (one button on the order): once automatic booking is released, this also books the courier and waits for the answer, so the message says straight away whether the order is booked.
  - Door delivery: the cheapest approved service Courier Guy offers that can carry the parcels (`LPF` or `ECO`).
  - Locker delivery: the smallest compartment the parcel fits (`D2LS`, then `D2LM`, then `D2LL`), checked against the limits in Courier Settings.
  - Split orders: every shipment is booked, each with its own tracking number and waybill.
- **Waybill:** right after booking the site checks Courier Guy has it. The order shows "Waybill ready to print"; staff press **Open waybill to print**.
- **References:** shipment id, tracking number and parcel references are saved on the order (or on each shipment of a split order).
- **Customer emails:** the dispatch email with every tracking number goes out after booking. Collected, out for delivery and delivered emails follow from tracking messages once observe only is switched off.
- **Tracking:** Courier Guy's signed tracking messages update the order (once observe only is off). **Look up tracking** on a booked order asks Courier Guy directly, read only.
- **Delivered:** only when every parcel and every shipment of the order is delivered (206.11).
- **Costs and profit:** the actual courier cost is saved at booking and feeds Courier costs and Profit.

### Safety controls

- Never books unpaid, cancelled, collection or digital-only orders, an order already booked, or parcels whose measurements are not verified.
- **Per-order courier limit** (Courier Settings): automatic booking never goes over it; for a split order it covers the whole order. A person booking above it confirms first.
- **Daily courier limit** (new): the most spent on bookings in one South African day, counting bookings in progress and bookings with an unknown outcome. Automatic booking stops for the day at the limit; a person booking over it confirms first. Two bookings at the same moment can't both slip under it.
- **No duplicates:** one atomic claim per order (and per shipment), so a retry, a double click, a refresh or a server restart can't book twice. An unknown outcome locks the order until someone checks the Courier Guy portal and reconciles it on the order; it is never retried automatically.
- **Pilot gate:** automatic booking stays off until an admin presses **Release automatic booking** in Courier Settings, and that button stays locked until the site has seen: a real booking made through Admin, its waybill, a working tracking lookup, and a tracking message that matched an order with a status word the site recognises, plus both limits set. **Pause automatic booking** is always available.
- **Exceptions list:** every order automatic booking leaves for a person (over a limit, no suitable service, unverified parcel, locker limits missing, a failed or unknown booking) shows in Orders, Exceptions with a "Needs a person" note saying why. Pressing Pack and confirm again after fixing the cause tries again.
- Prices are untouched: collection free, locker R60, door R90, free delivery from R350.

### What still needs a person

- Packing, pressing **Pack and confirm**, printing the waybill and handing the parcel over.
- Orders in the Exceptions list.
- Reconciling a booking with an unknown outcome (check the Courier Guy portal first).
- Until the measurements below are verified, every automatic parcel is an estimate, so automatic booking holds those orders: staff weigh and measure the packed parcel and approve by hand.

### Not verified yet (needs the pilot shipment)

- The real booking response, the waybill response, the tracking lookup response and the tracking message format. Courier Guy's documentation can't be read by automated tools, and no shipment has been booked.

### Exact Render settings

| Setting | Now (pilot) | After the pilot is proven |
|---|---|---|
| `COURIER_GUY_ENABLED` | `true` | `true` |
| `COURIER_GUY_BOOKING_ENABLED` | `false`; `true` only while booking the pilot | `true` |
| `COURIER_GUY_AUTO_BOOKING_ENABLED` | `false` | `true` |
| `COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` | `LPF,ECO` | `LPF,ECO` |
| `COURIER_GUY_LOCKER_SERVICE_CODES` | not set (default `D2LS - ECO,D2LM - ECO,D2LL - ECO`) | same |
| `COURIER_GUY_STATUS_SYNC_ENABLED` | `true` | `true` |
| `COURIER_GUY_WEBHOOK_SECRET` | set (matches the portal) | same |
| `COURIER_GUY_LOCKER_PICKER_ENABLED` | `true` | `true` |

Turning the two booking switches on after the pilot does not start automatic booking by itself: it still waits for **Release automatic booking** in Admin.

### Admin settings the owner must enter (Courier Settings, Booking rules)

- **Per-order courier limit:** not set yet. Real prices seen so far, including VAT and fuel: door R109 to R141 (`ECO`) or R129 (`LPF`); locker R97 (small), R130 (medium), R192 (large). A two-flyer locker order is two shipments, about R194. A limit of about R200 covers normal orders; anything above it waits for you.
- **Daily courier limit:** not set yet. Choose what you are comfortable spending in one day without looking, for example your busiest day's orders times R150.
- **Locker compartment limits:** already entered (D2LS 5 kg 60 x 41 x 8 cm, D2LM 10 kg 60 x 41 x 19 cm, D2LL 15 kg 60 x 41 x 41 cm).

### Physical measurements still outstanding

Until these are entered and ticked as verified, automatic packaging stays an estimate and automatic booking holds those orders for a person:

1. **Courier Guy A4 Flyer:** weigh one empty flyer, measure the usable flat size (without the seal flap), set the height allowance and cost, tick Verified.
2. **Books SG-0001 to SG-0004:** measure each book's thickness and tick the size as verified.
3. **Marker set 24 colours (SG-0011):** check 20 x 18 x 3 cm and tick verified.
4. **Marker set 60 colours (SG-0012):** weigh and measure.
5. **Crayons 12 colours (SG-0006):** measure the size (the weight stays "too light for the scale"; staff weigh the packed parcel).

### Controlled activation

1. **Pilot (now):** for the first real paid order, pack it, press **Pack and confirm**, set `COURIER_GUY_BOOKING_ENABLED=true` in Render, then **Approve & book courier** on the order. Print the waybill, hand it over, set the booking switch back to `false`.
2. Once Courier Guy has collected the parcel, press **Look up tracking** on the order, and check Courier checks, section 4: the messages should show the order and "recognised".
3. Courier Settings, **Automatic booking** shows a tick for each step. When booking, waybill, tracking lookup and tracking messages are all ticked:
   - enter both limits in Booking rules;
   - switch observe only off in Courier checks (tracking then updates orders and emails customers);
   - in Render set `COURIER_GUY_BOOKING_ENABLED=true` and `COURIER_GUY_AUTO_BOOKING_ENABLED=true`;
   - press **Release automatic booking**.
4. From then on: staff pack, press **Pack and confirm**, print the waybill. Check Orders, Exceptions now and then. Press **Pause automatic booking** at any time to go back to approving every booking.

## Milestone 206.14: courier limits and measurements (saved 2026-12-15)

### Saved in production

- **Per-order courier limit:** R200. **Daily courier limit:** R2,000. Automatic booking is still paused (not released) and tracking is still observe only.
- **Books, verified:** ABC 108 g, 29.7 x 21 x 0.2 cm. Old Testament and New Testament 187 g, 29.7 x 21 x 0.4 cm. Mindfulness 260 g, 29.7 x 21 x 0.6 cm.
- **Markers 60 colours (SG-0012), verified:** 473 g, 25 x 25 x 2.5 cm. They do not fit one A4 flyer (25 cm wide plus 2.5 cm thick is more than 25 cm), so every order with them goes to Exceptions and staff pack it in other packaging and enter the measured parcel.
- **Markers 24 colours (SG-0011):** 250 g verified; size 15.5 x 12.5 x 1 cm saved but NOT verified, because an earlier entry said 20 x 18 x 3 cm.
- **Crayons 12 colours (SG-0006):** size 17 x 14 x 1.3 cm verified; weight unknown ("too light for the scale").
- **Bundles:** worked out from their parts; every bundle fits one flyer.

### Owner-reported scale readings (not used for booking)

The owner's own scale gave these readings. They are recorded here exactly as reported. They are not entered as weights in Admin because the weight fields hold whole grams, so 0.01 g could only be stored as 0 g, which would be a converted value, not the reading. Both are far lower than items of this kind normally weigh, so the scale's accuracy needs checking first.

| Item | Owner-reported reading | Status |
|---|---|---|
| Empty Courier Guy A4 flyer | 0.01 g | Needs a scale accuracy check. Flyer weight stays unknown and the flyer stays not verified. |
| Packaged set of 12 rotating crayons | 0.01 g | Needs a scale accuracy check. Weight stays unknown ("too light for the scale"). |

Until a checked weight is entered, any parcel containing these is an estimate: automatic booking holds it for a person, and staff confirm the real packed parcel weight and size on the order (Fulfilment, measured parcel) before booking. That is how the first pilot shipment is weighed.

To check the scale: weigh something of known weight first (for example a sealed 500 g or 1 kg pack from the shop). If the scale is accurate, weigh 10 empty flyers together and divide by 10, and weigh the boxed crayons again. Then enter the weights in Admin and tick Verified.

## Milestone 206.15: automatic courier activation (production pilot)

This replaces the "Controlled activation" steps and the **Release automatic booking** button of 206.13. There is no separate manually booked pilot. The owner authorised automatic fulfilment, so the first genuine eligible paid order books itself when staff press **Pack and confirm**, and that booking is the production pilot.

### How the pilot works

1. **Pilot ready.** Both Render switches are on, both limits are set and the owner's authorisation is saved. Courier Settings, Automatic booking shows "Pilot ready".
2. **The first eligible order.** Staff pack it and press **Pack and confirm**. The site claims that order as the pilot (only one order can ever hold the claim), picks the cheapest approved service within the R200 limit, books it, and saves the shipment id, tracking number and the actual cost. Collection from the dispatch address is part of the same booking request.
3. **Checks on the pilot.** Straight after booking the site fetches the waybill, then does one read-only tracking lookup.
4. **Automatic release.** When the pilot is booked and its waybill is ready, automatic booking releases itself. Orders packed while the pilot was running show "Waiting to book" and now book themselves.
5. **Tracking release.** Tracking stays observe only until the first signed tracking message that matches a booked order and has a status the site recognises. Then observe only switches off by itself and that message is applied (order status, customer email).

### Automatic pause

Automatic booking pauses itself and the administrator is emailed when:

- the pilot booking is refused by Courier Guy;
- any automatic booking ends without a clear answer (it is never retried; reconcile it on the order after checking the portal);
- a split order is only partly booked;
- the pilot's waybill can't be fetched.

A refusal after the release only holds that one order (Exceptions). A failed tracking lookup and an unrecognised tracking message are emailed to the administrator but do not pause booking. While paused, packed orders show "Waiting to book". **Resume automatic booking** in Courier Settings clears the pause and books the waiting orders. If the pilot never reached Courier Guy, the next eligible order becomes the pilot.

**Pause automatic booking** in Courier Settings stops every automatic booking at once. Staff can still approve bookings on each order.

### Weighing at Pack and confirm

Where the recorded measurements are not verified (the A4 flyer's empty weight, the crayons' weight, the 24 marker size), the order shows a short form at Pack and confirm: the actual packed weight of each flyer, with the sizes filled in from the plan. Pressing **Pack and confirm** saves those as staff-confirmed measurements and books automatically. Verified orders stay one click. Orders that don't fit a flyer (the 60 markers) use the measured parcel form, which also books automatically after Pack and confirm.

### Safety (unchanged)

- Never books unpaid, cancelled, collection or digital-only orders, or any of the 28 orders placed before this milestone.
- One atomic claim per order and per shipment: no duplicates.
- R200 per order and R2,000 per South African day, counting bookings in progress and bookings with an unknown outcome.
- 2 kg packed limit per flyer; door services `LPF` and `ECO`; the smallest locker compartment the parcel fits.
- Prices are untouched: collection free, locker R60, door R90, free delivery from R350.

### Exact Render settings

| Setting | Value |
|---|---|
| `COURIER_GUY_ENABLED` | `true` |
| `COURIER_GUY_BOOKING_ENABLED` | `true` |
| `COURIER_GUY_AUTO_BOOKING_ENABLED` | `true` |
| `COURIER_GUY_AUTO_BOOKING_SERVICE_CODES` | `LPF,ECO` |
| `COURIER_GUY_LOCKER_SERVICE_CODES` | not set (default `D2LS - ECO,D2LM - ECO,D2LL - ECO`) |
| `COURIER_GUY_LOCKER_PICKER_ENABLED` | `true` |
| `COURIER_GUY_STATUS_SYNC_ENABLED` | `true` |
| `COURIER_GUY_WEBHOOK_SECRET` | set, matching the callback URL in the Courier Guy portal |
| `ADMIN_NOTIFICATION_EMAIL` | set to the inbox that should receive pause and pilot alerts |

### Not verified until the first real shipment

- The real booking, waybill and tracking lookup responses.
- Whether Courier Guy returns a collection date in the booking response (the field names the site reads are a best guess; if none comes back, the collection is still booked, only the date is not shown).
- The tracking message format and that the webhook secret in the portal matches.

None of these can be proven without a real shipment, and no test shipment is booked.
