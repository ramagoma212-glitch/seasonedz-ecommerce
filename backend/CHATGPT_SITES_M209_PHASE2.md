# Milestone 209 phase 2: full Seasonedz Admin integration for ChatGPT

Phase 1 (the coupon proof of concept, `CHATGPT_SITES_POC_M209.md`) proved the route:

```
ChatGPT (Plus) -> Seasonedz Assistant Site (MCP plugin, server code)
               -> https://api.seasonedzgroup.co.za/api/agent/v1 (access key)
               -> owner approves in Seasonedz Admin > ChatGPT
```

Phase 2 keeps that route and its security unchanged. It adds products, images, SEO, prices, cost prices, stock, bundles, categories, activation, coupon deactivation, orders, reports and campaign briefs.

## What did not change

- **No new services.** There are no new subscriptions, hosting or paid APIs. The only database change is one small, additive table on the existing database.
- **Access keys.** Only a hash of each key is stored. Keys are revocable, expire, and carry fixed permissions.
- **Server calls only.** A call from a browser (one with an `Origin` header) is refused.
- **Rate limit.** Each key can make 30 calls a minute.
- **Every change is a request.** Nothing changes until the owner approves it in Seasonedz Admin > ChatGPT. Unapproved requests expire after 24 hours.
- **Activity log.** Every call is written to the activity log, without image data or personal details.

## New safeguards

- **Values are checked again at approval.** Each request records the current value of everything it would change. On approval, Seasonedz checks those values again. If anything changed in the meantime, it stops, changes nothing and marks the request FAILED. Examples are an order taking stock, or an edit made in Admin. ChatGPT then has to ask again.
- **Same services as Admin.** Approval runs the services the Admin pages use, with the same validation: `createProduct`, `updateProduct`, `updateVariant`, `uploadImageForProduct`, `updateProductMeasurements`, `updateProductCost`, `createCoupon`, `setCouponActive` and the campaign brief services.
- **Customer privacy.** The orders and reports ChatGPT can read are built from an explicit list of fields. Every response is also filtered: fields named like email, phone, name, address, gift message, tracking, IP address or customer id are removed, and email addresses and South African phone numbers in free text are hidden.
- **Images are held privately.** An image is checked by its own bytes:
  - JPEG, PNG or WebP only;
  - at most 5 MB;
  - between 300 and 8000 pixels per side;
  - not too long and narrow.

  It is held in the database and shown only to a signed-in admin until approval. It is then uploaded through the normal product image pipeline. The held copy is deleted when the request is approved, rejected or expired.
- **Never available:** refunds, payment confirmation, courier bookings and settings, delivery fees, administrator accounts, customer contact details, digital download files, and deleting anything.

## Permissions

A key's permissions are fixed when it is created. To give the Site the new permissions, create a new key and revoke the old one.

| Permission | Allows |
|---|---|
| `coupons:read` | List coupons |
| `coupons:request` | Request new coupons and coupon deactivation |
| `catalogue:read` | Products, categories, bundles, images, measurements, activation readiness |
| `catalogue:request` | Request new products, product and SEO edits, images, categories, bundles, activation and deactivation |
| `pricing:request` | Request selling price, "was" price and cost price changes |
| `stock:request` | Request stock changes |
| `orders:read` | Orders and payment and delivery status, without customer contact details |
| `reports:read` | Sales, profit, cost prices and website analytics |
| `campaigns:read` | Campaign briefs, audiences and content pillars |
| `campaigns:request` | Request new or changed campaign briefs and stage changes |

## Business limits for ChatGPT

**Products**
- New products are always created as hidden drafts, and always as physical products.
- Every new product needs a packed weight (grams) and size (cm) for courier quotes.
- SKUs must be unique across products and options.

**Activation.** A product can only go live with all of these:
- a main image;
- a short description and a full description;
- a price;
- a visible category;
- a weight and a size.

**Prices**
- A selling price can at most halve or double per request.
- A price can never be set at or below cost.
- The "was" price must stay above the selling price.
- The maximum price is R50,000.

**Stock.** A count can be set from 0 to 10,000. Products with options keep stock per option.

**Request size and duplicates**
- At most 20 lines per price or stock request.
- At most 20 products per bundle, and bundles cannot contain bundles.
- At most 30 requests can wait for approval per key.

**Categories.** A category cannot be hidden while it has live products. Its web address never changes.

**Coupons.** At most 50% or R200 off, 90 days, 500 uses and 5 uses per customer, as in phase 1.

## API (all under `/api/agent/v1`, header `Authorization: Bearer <key>`)

**Reading**
- `GET /me`
- `GET /capabilities`: request types, permissions, limits and report names.
- `GET /products?search=&status=&categoryId=&page=&limit=`
- `GET /products/{id or slug}`: includes images, options, measurements, bundle contents and `activationGaps`. Cost prices are included for keys with `pricing:request` or `reports:read`.
- `GET /categories`
- `GET /orders?from=YYYY-MM-DD&to=YYYY-MM-DD&paymentStatus=&status=&deliveryStatus=&page=&limit=`
- `GET /orders/{orderNumber}`
- `GET /reports/{name}?period=`
  - Names: `overview`, `sales`, `products`, `marketing`, `checkout`, `delivery`, `weekly`, `profit`, `product-costs` and `analytics-status`.
  - Period for `overview`, `sales`, `products`, `marketing`, `checkout` and `delivery`: `today`, `yesterday`, `last_7_days`, `last_30_days` (default), `this_month` or `previous_month`. Or give `from` and `to` (YYYY-MM-DD) for a custom period.
  - Period for `profit`: a month as `YYYY-MM` (default this month), or `all`.
  - An unknown period is refused, never replaced by another one.
- `GET /coupons`
- `GET /campaigns?status=`, `GET /campaigns/{id}`, `GET /campaigns/options`
- `GET /requests?status=`, `GET /requests/{id}`

**Requesting changes:** `POST /requests` with body `{ "type": "...", "data": { ... } }`. The exception is images, which go to `POST /product-images/requests`.

| type | data |
|---|---|
| `CREATE_PRODUCT` | Required: `name`, `sku`, `categoryId`, `shortDescription` (up to 200), `description` (HTML allowed, sanitised), `price`, `stockQuantity`, `measurements: { weightGrams, lengthCm, widthCm, heightCm, verified }`. Optional: `costPrice`, `oldPrice`, `lowStockThreshold`, `ageRange`, `features[]`, `discountLabel`, `isFeatured`, `isBestSeller`, `isNewArrival`, `slug`, `bundleComponents: [{ productId, variantId?, quantity }]` |
| `UPDATE_PRODUCT_DETAILS` | `productId`, `changes: { name, shortDescription, description, ageRange, features, discountLabel, categoryId, isFeatured, isBestSeller, isNewArrival, lowStockThreshold }` (any of them), `imageAltTexts: [{ imageId, altText }]` |
| `UPDATE_PRICES` | `lines: [{ productId, variantId?, price?, oldPrice? (null removes it), costPrice? (null removes it) }]` |
| `UPDATE_STOCK` | `lines: [{ productId, variantId? (required for products with options), stockQuantity }]` |
| `SET_PRODUCT_STATUS` | `productId`, `status`: `ACTIVE`, `DRAFT` or `ARCHIVED` |
| `CREATE_CATEGORY` | `name`, optional `description`, `sortOrder`, `isActive` |
| `UPDATE_CATEGORY` | `categoryId`, `changes: { name, description, sortOrder, isActive }` |
| `SET_BUNDLE_COMPONENTS` | `bundleProductId`, `components: [{ productId, variantId?, quantity }]` (replaces the list; empty makes it a normal product) |
| `CREATE_COUPON` | As in phase 1 (also still available at `POST /coupons/requests`) |
| `DEACTIVATE_COUPON` | `code` |
| `CREATE_CAMPAIGN_BRIEF` | `productId`, `audienceId`, `pillarId`, `platforms[]`, `goal`, optional `campaignType`, `contentQuantity`, `campaignStartAt`, `campaignEndAt`, `callToAction`, `additionalInstructions` |
| `UPDATE_CAMPAIGN_BRIEF` | `campaignBriefId`, `changes: { ...any of the fields above }` |
| `SET_CAMPAIGN_BRIEF_STATUS` | `campaignBriefId`, `status` (the next stage, or `ARCHIVED`) |

`POST /product-images/requests` takes `{ productId, imageBase64, altText, kind?: "main" | "gallery", fileName? }`. The body limit is 8 MB, so the image itself can be at most 5 MB.

Each request answers with `requestId`, `summary`, `changes` (what, now, requested), `warnings` and `status: PENDING_OWNER_APPROVAL`.

## Owner steps

1. **Pull request.** Merge the phase 2 pull request after its build check passes. The database table it needs is applied to production before the merge.
2. **Create a new key.** In Seasonedz Admin > ChatGPT, create a key named "Seasonedz Assistant" with the permissions you want, valid for 90 days. Copy it; it is shown once.
3. **Store the key in the Site.** In the Seasonedz Assistant Site, go to settings, then environment variables and secrets, and replace the value of `SEASONEDZ_AGENT_KEY` with the new key. Never paste a key into a chat.
4. **Update the Site.** In a ChatGPT chat, type **@Sites**, choose the existing Seasonedz Assistant Site, and paste the prompt below. Review the preview, keep access at **owner only**, and publish.
5. **Check the connection.** Ask "Check the Seasonedz connection." It should list the new permissions.
6. **Revoke the old key.** Revoke the phase 1 key in Admin > ChatGPT.
7. **Run the checks.**
   - Ask for a price change on one product. Admin shows the current and requested price. Approve, and check the product page.
   - Ask for a stock count. Approve.
   - Attach a product photo and ask to add it as a gallery image. In Admin, click **Show the image**, then approve.
   - Ask "List yesterday's orders". The reply must contain no names, email addresses, phone numbers or addresses.
   - Ask for this month's profit report.

### Prompt for @Sites (extends the existing Seasonedz Assistant Site)

```
Update my existing private "Seasonedz Assistant" Site. Keep everything it already does, keep it private (owner only), keep the one-line status page, and keep using the secret SEASONEDZ_AGENT_KEY.

All tools call the Seasonedz API only from server-side code:
- Base URL: https://api.seasonedzgroup.co.za/api/agent/v1
- Header: Authorization: Bearer <value of the secret SEASONEDZ_AGENT_KEY>
- Never put the key in pages, browser code, tool results, logs or chat replies. Never ask me for it.
- Responses are JSON { success, message, data }. If success is false, return message to me as the result.
- For every request_* tool: return data.summary, data.changes, data.warnings and data.requestId, and always say that nothing has changed yet: I must approve it in Seasonedz Admin > ChatGPT.

Read-only tools (mark them read-only):
1. seasonedz_connection_check: GET /me
2. seasonedz_capabilities: GET /capabilities
3. list_products: GET /products with optional query search, status, categoryId, page, limit
4. get_product: GET /products/{productId}
5. list_categories: GET /categories
6. list_orders: GET /orders with optional query from, to (YYYY-MM-DD), paymentStatus, status, deliveryStatus, page, limit
7. get_order: GET /orders/{orderNumber}
8. get_report: GET /reports/{name} with optional query period, from, to. name is one of overview, sales, products, marketing, checkout, delivery, weekly, profit, product-costs, analytics-status. period is today, yesterday, last_7_days, last_30_days, this_month or previous_month (or give from and to as YYYY-MM-DD); for the profit report, period is a month as YYYY-MM or all
9. list_coupons: GET /coupons
10. list_campaigns: GET /campaigns with optional query status
11. get_campaign: GET /campaigns/{campaignBriefId}
12. get_campaign_options: GET /campaigns/options
13. list_my_requests: GET /requests with optional query status
14. check_request: GET /requests/{requestId}

Tools that create a request for my approval (they change nothing by themselves). Each sends POST /requests with JSON body { "type": <TYPE>, "data": <the tool's input> }:
15. request_new_product (type CREATE_PRODUCT): name, sku, categoryId, shortDescription, description, price, stockQuantity, measurements {weightGrams, lengthCm, widthCm, heightCm, verified}; optional costPrice, oldPrice, lowStockThreshold, ageRange, features (list of text), discountLabel, isFeatured, isBestSeller, isNewArrival, bundleComponents (list of {productId, variantId, quantity})
16. request_product_edit (type UPDATE_PRODUCT_DETAILS): productId, changes {name, shortDescription, description, ageRange, features, discountLabel, categoryId, isFeatured, isBestSeller, isNewArrival, lowStockThreshold}, optional imageAltTexts (list of {imageId, altText})
17. request_price_change (type UPDATE_PRICES): lines (list of {productId, variantId optional, price optional, oldPrice optional or null, costPrice optional or null})
18. request_stock_change (type UPDATE_STOCK): lines (list of {productId, variantId optional, stockQuantity})
19. request_product_status (type SET_PRODUCT_STATUS): productId, status (ACTIVE, DRAFT or ARCHIVED)
20. request_category_create (type CREATE_CATEGORY): name, optional description, sortOrder, isActive
21. request_category_edit (type UPDATE_CATEGORY): categoryId, changes {name, description, sortOrder, isActive}
22. request_bundle_contents (type SET_BUNDLE_COMPONENTS): bundleProductId, components (list of {productId, variantId optional, quantity})
23. request_coupon (type CREATE_COUPON): code, description, discountType (PERCENTAGE or FIXED_AMOUNT), discountValue, expiresAt (YYYY-MM-DD), maxTotalUses, optional maxUsesPerCustomer, minimumOrderSubtotal, freeDelivery
24. request_coupon_deactivation (type DEACTIVATE_COUPON): code
25. request_campaign_brief (type CREATE_CAMPAIGN_BRIEF): productId, audienceId, pillarId, platforms (list), goal; optional campaignType, contentQuantity, campaignStartAt, campaignEndAt, callToAction, additionalInstructions
26. request_campaign_edit (type UPDATE_CAMPAIGN_BRIEF): campaignBriefId, changes (any campaign brief fields)
27. request_campaign_stage (type SET_CAMPAIGN_BRIEF_STATUS): campaignBriefId, status

28. request_product_image: takes productId, altText, kind ("main" or "gallery", optional) and an image file I attach in the chat (or an https image link I give). In server code, download the file, refuse it if it is larger than 5 MB or not JPEG, PNG or WebP, base64-encode it and send POST /product-images/requests with JSON body { productId, altText, kind, fileName, imageBase64 }. Never return the image data in the result.

Before calling a request_* tool, use the read-only tools to look up real ids (never guess an id), and show me the values you are about to request. Add no other tools, no database and no other external services.
```

## Verification record

| Check | Result |
|---|---|
| Backend type check (`tsc --noEmit`) | Clean |
| Backend unit tests | 1821 / 1821 |
| Integration tests (local database, real HTTP) | 47 / 47, including 12 new phase 2 tests |
| Admin ChatGPT smoke tests | 7 / 7 (desktop and mobile) |

The phase 2 integration tests cover, for every capability:
- the limits;
- that nothing changes before approval;
- approval through the Admin services;
- that a change made in the meantime stops the approval;
- that the wrong permission is refused.

They also cover three privacy and image cases:
- an order with a name, email, phone, address and gift message: none of them reaches the orders or reports API;
- images: never in the audit log, deleted after a decision, uploaded only on approval;
- revoking a key: its waiting requests are rejected and their images are deleted.
