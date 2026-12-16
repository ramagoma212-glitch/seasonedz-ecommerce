// Guest checkout page. No account/login required — the form submits
// via a delegated handler in js/app.js, which validates it
// (js/validation.js), creates a real order via the backend Orders API
// (js/api/ordersApi.js) and clears the cart. Bank Transfer and Cash /
// Card on Delivery take no online charge through this site — see
// PAYMENT_METHODS in js/orders.js.

import { getCartSummary, getUnavailableCartItems } from "../js/cart.js";
import { renderOrderSummary } from "../components/orderSummary.js";
import { renderEmptyState } from "../components/filterBar.js";
import { renderContactSupportNote } from "../components/contactSupportNote.js";
import { renderCartCompositionNotice } from "../components/cartCompositionNotice.js";
import { PAYMENT_METHODS } from "../js/orders.js";
import { getCurrentCustomer } from "../js/api/customerApi.js";
import { getCatalog, refreshCartPrices } from "../js/api/productsApi.js";
import { escapeHtml } from "../js/search.js";
import { DELIVERY_METHODS, COLLECTION_CITIES, calculateDeliveryFee as calculateDeliveryFeeForMethod } from "../config/delivery.js";
import { withBase } from "../js/paths.js";
import { getStoredReferralAttribution } from "../js/referral.js";
import { previewReferral } from "../js/api/referralApi.js";
import { previewPreorderDiscount as previewPreorderDiscountApi } from "../js/api/ordersApi.js";
import { getLatestPreorderReleaseAt, preorderShipTogetherNotice, preorderAvailabilityText } from "../js/preorder.js";
import { renderPreorderDiscountNotice } from "../components/preorderDiscountNotice.js";
import { trackBeginCheckout } from "../js/analytics.js";
import { getDeliveryFeesSafely } from "./shippingPolicy.js";
import { getLockerAvailability } from "../js/api/deliveryApi.js";
import { loadCheckoutLocker } from "../js/lockerChoice.js";

// Milestone 206: best effort. Any failure keeps the city/province fallback.
async function isLockerPickerAvailableSafely() {
  try {
    const response = await getLockerAvailability();
    return response?.data?.available === true;
  } catch {
    return false;
  }
}

// Milestone 206.10: compact picker. Search, see the five closest lockers
// (more on request), pick one, and the search folds away into a short
// summary with a "Change locker" button. A locker picked earlier in this
// browser tab is shown straight away (see lockerChoice.js).
function renderLockerPicker() {
  const saved = loadCheckoutLocker();
  const field = (name) => escapeHtml(saved?.[name] || "");
  return `
    <div class="form-field form-field--full locker-picker" data-locker-picker data-field-group="lockerId" hidden>
      <label class="form-field__label" for="lockerSearch">
        Choose your Courier Guy locker <span class="form-field__required" aria-hidden="true">*</span>
      </label>
      <div class="locker-picker__selected" data-locker-selected ${saved ? "" : "hidden"}>
        <div class="locker-picker__selected-text">
          <span class="locker-picker__selected-label">Your locker</span>
          <strong data-locker-selected-name>${field("lockerName")}</strong>
          <span class="locker-option__address" data-locker-selected-address>${field("lockerAddress")}</span>
        </div>
        <button type="button" class="btn btn--secondary btn--sm locker-picker__change" data-action="change-locker">Change locker</button>
      </div>
      <div class="locker-picker__search" data-locker-search-panel ${saved ? "hidden" : ""}>
        <div class="locker-picker__row">
          <input type="search" id="lockerSearch" class="form-field__input" placeholder="Suburb, town, postal code or locker name" autocomplete="off" maxlength="60" aria-describedby="lockerSearchHint" data-locker-search />
          <button type="button" class="btn btn--secondary btn--sm" data-action="search-lockers">Search</button>
        </div>
        <p class="form-field__hint" id="lockerSearchHint" data-locker-status aria-live="polite">Search by suburb, town, postal code or locker name, then pick the locker you'll collect from.</p>
        <ul class="locker-picker__results" data-locker-results></ul>
        <button type="button" class="btn btn--secondary btn--sm locker-picker__more" data-action="show-more-lockers" hidden>Show more lockers</button>
      </div>
      <input type="hidden" name="lockerId" value="${field("lockerId")}" />
      <input type="hidden" name="lockerName" value="${field("lockerName")}" />
      <input type="hidden" name="lockerProvider" value="${field("lockerProvider")}" />
      <input type="hidden" name="lockerAddress" value="${field("lockerAddress")}" />
      <input type="hidden" name="lockerToken" value="${field("lockerToken")}" />
      <span class="form-field__error" data-error-for="lockerId"></span>
    </div>
  `;
}

// Version 7, Milestone 129: best-effort only — being logged out (or
// the request failing) is never an error on the checkout page, just
// the ordinary guest state. Never throws.
async function getLoggedInCustomerSafely() {
  try {
    const response = await getCurrentCustomer();
    return response?.data?.customer || null;
  } catch {
    return null;
  }
}

// Version 7, Milestone 172B.4: a non-binding PREVIEW of the referral
// discount, shown on the checkout order summary before submission. Best-
// effort, same discipline as the logged-in-customer lookup above — a
// slow/failed backend call here must never block checkout; it just
// means no preview shows for this page load. The REAL, binding amount
// is only ever decided at actual order-creation time
// (order.service.ts), re-derived from scratch there — this preview
// exists purely so the customer isn't surprised, never trusted as the
// authoritative figure (see js/app.js's own handling of the real order
// response). Deliberately calls previewReferral(), never
// captureReferral() — the latter mints a fresh capturedAt and would
// silently re-arm the attribution window on every checkout page load.
async function getReferralDiscountPreview(qualifyingSubtotal) {
  const stored = getStoredReferralAttribution();
  if (!stored) return null;

  try {
    const response = await previewReferral(stored);
    if (!response?.data?.isValid) return null;
    const discountRatePercent = response.data.discountRatePercent;
    const discountTotal = Math.round(qualifyingSubtotal * discountRatePercent) / 100;
    return discountTotal > 0 ? discountTotal : null;
  } catch {
    return null;
  }
}

// Milestone 181, Part L: a non-binding PREVIEW of the first-registered-
// customer preorder discount — same discipline as
// getReferralDiscountPreview() just above (never trusted as
// authoritative; the real amount is only ever decided at actual
// order-creation time). Best-effort: a slow/failed backend call must
// never block checkout, it just means no preview shows for this page
// load. Returns a "not qualifying" shape (never throws) on any error,
// so callers never need their own try/catch.
async function getPreorderDiscountPreview(items) {
  try {
    const response = await previewPreorderDiscountApi(items);
    return response?.data || { qualifies: false, discountPercent: 0, discountAmount: 0, alreadyUsed: false, eligibleSubtotal: 0, minimumEligibleSubtotal: 0 };
  } catch {
    return { qualifies: false, discountPercent: 0, discountAmount: 0, alreadyUsed: false, eligibleSubtotal: 0, minimumEligibleSubtotal: 0 };
  }
}

const PROVINCES = [
  "Eastern Cape",
  "Free State",
  "Gauteng",
  "KwaZulu Natal",
  "Limpopo",
  "Mpumalanga",
  "Northern Cape",
  "North West",
  "Western Cape",
];

// `conditional` fields are required whenever they are visible, but only
// get the `required` attribute from js/app.js's
// updateCheckoutDeliveryMethodUI() once their delivery method is chosen.
function renderField({ id, label, type = "text", required = true, conditional = false, placeholder = "", span = "", value = "", autocomplete = "", inputmode = "", hint = "", autocapitalize = "", maxlength = "" }) {
  const showsRequired = required || conditional;
  return `
    <div class="form-field ${span}">
      <label class="form-field__label" for="${id}">
        ${label}
        ${showsRequired ? '<span class="form-field__required" aria-hidden="true">*</span>' : '<span class="form-field__optional">(optional)</span>'}
      </label>
      <input
        type="${type}"
        id="${id}"
        name="${id}"
        class="form-field__input"
        placeholder="${placeholder}"
        value="${escapeHtml(value)}"
        ${autocomplete ? `autocomplete="${autocomplete}"` : ""}
        ${inputmode ? `inputmode="${inputmode}"` : ""}
        ${autocapitalize ? `autocapitalize="${autocapitalize}"` : ""}
        ${maxlength ? `maxlength="${maxlength}"` : ""}
        ${hint ? `aria-describedby="${id}-hint"` : ""}
        ${required ? "required" : ""}
      />
      ${hint ? `<p class="form-field__hint" id="${id}-hint">${hint}</p>` : ""}
      <span class="form-field__error" data-error-for="${id}"></span>
    </div>
  `;
}

// Version 7, Milestone 129: sits above the delivery form — never
// forces a decision, just states the current state plainly. Logged in:
// confirms the order will be linked to the account. Logged out: a
// soft, easy-to-ignore invitation, never a requirement — checkout
// proceeds identically either way.
function renderAccountNote(customer) {
  if (customer) {
    return `
      <div class="demo-notice">
        <span class="demo-notice__icon" aria-hidden="true">&#10003;</span>
        <div>
          <strong>Signed in as ${escapeHtml(customer.email)}.</strong>
          <p>This order will be saved to your account.</p>
        </div>
      </div>
    `;
  }

  return `
    <div class="demo-notice">
      <span class="demo-notice__icon" aria-hidden="true">&#8505;</span>
      <div>
        <p>Have an account? <a href="/account">Sign in</a> to save this order.</p>
      </div>
    </div>
  `;
}

// Version 7, Milestone 168C: three owner-approved delivery methods
// (Section F of the milestone brief). `physicalSubtotal`/
// `hasPhysicalItems` decide each method's displayed fee (Locker/Door
// show FREE once the qualifying subtotal reaches R600 — see
// config/delivery.js's calculateDeliveryFee()); Collection is always
// free. Selecting a method toggles the address vs. collection-city
// fields below (see js/app.js's updateCheckoutDeliveryMethodUI()) —
// this is a real accessible radio group, not a custom widget.
// Version 7, Milestone 171E: no option is pre-checked — the customer
// must make an explicit choice (Part 13 of the milestone brief). A
// radio group with nothing checked is valid HTML/ARIA and behaves
// correctly with a screen reader and keyboard; the previous
// `defaultMethod` parameter (and the auto-selection it caused) is gone.
// Version 7, Milestone 180, Part A: `isRegisteredCustomer` swaps in the
// R500 threshold for each method's displayed fee — see
// config/delivery.js's own calculateDeliveryFee().
// Collection first: it is free and needs the fewest details.
const DELIVERY_DISPLAY_ORDER = ["COLLECTION", "COURIER_LOCKER", "COURIER_DOOR"];
const DELIVERY_METHOD_DESCRIPTIONS = {
  COLLECTION: `Collect your order in ${COLLECTION_CITIES.join(" or ")}. No address needed.`,
  COURIER_LOCKER: "Collect from a Courier Guy locker near you.",
  COURIER_DOOR: "Delivered to your door by The Courier Guy.",
};

function renderDeliveryMethods(physicalSubtotal, hasPhysicalItems, isRegisteredCustomer, rates) {
  const methods = DELIVERY_DISPLAY_ORDER.map((value) => DELIVERY_METHODS.find((method) => method.value === value)).filter(Boolean);
  return `
    <fieldset class="delivery-methods" data-field-group="deliveryMethod">
      <legend class="checkout-section__label">1. How would you like to get your order? <span class="form-field__required" aria-hidden="true">*</span></legend>
      ${methods.map((method) => {
        const fee = calculateDeliveryFeeForMethod(method.value, physicalSubtotal, hasPhysicalItems, isRegisteredCustomer, rates);
        return `
          <label class="delivery-method">
            <input
              type="radio"
              name="deliveryMethod"
              value="${method.value}"
              class="delivery-method__radio"
              data-action="select-delivery-method"
            />
            <span class="delivery-method__content">
              <span class="delivery-method__text">
                <span class="delivery-method__label">${method.label}</span>
                <span class="delivery-method__desc">${DELIVERY_METHOD_DESCRIPTIONS[method.value]}</span>
              </span>
              <span class="delivery-method__fee" data-delivery-method-fee="${method.value}">${fee === 0 ? "FREE" : `R${fee.toFixed(2)}`}</span>
            </span>
          </label>
        `;
      }).join("")}
      <span class="form-field__error" data-error-for="deliveryMethod"></span>
    </fieldset>
  `;
}

// Version 7, Milestone 171E: always starts hidden/not-required — no
// delivery method is pre-selected, so no method-specific field can be
// known to apply yet. js/app.js's updateCheckoutDeliveryMethodUI()
// reveals and requires this the moment the customer picks Collection.
function renderCollectionCityField() {
  return `
    <fieldset class="form-field form-field--full collection-cities" data-collection-fields data-field-group="collectionCity" hidden>
      <legend class="form-field__label">
        Collection location <span class="form-field__required" aria-hidden="true">*</span>
      </legend>
      <div class="collection-cities__options">
        ${COLLECTION_CITIES.map(
          (city) => `
          <label class="collection-city">
            <input type="radio" name="collectionCity" value="${city}" class="collection-city__radio" />
            <span>${city}</span>
          </label>`
        ).join("")}
      </div>
      <span class="form-field__error" data-error-for="collectionCity"></span>
      <p class="form-field__hint">Collection is free and by arrangement. Once your order is ready, we'll contact you by email or phone to agree a collection time and place.</p>
    </fieldset>
  `;
}

// Version 7, Milestone 168E: informational trust artwork placed
// immediately under the PayFast option — the same owner-approved WebP
// already used on the product page (productDetails.js's
// renderPaymentMethodsBlock()). PayFast itself still presents and
// processes whichever of these nine methods the customer picks; this
// is plain informational content, not an input/button/radio, so it
// can't be selected and doesn't add a checkout choice.
function renderPaymentTrustPanel() {
  return `
    <div class="payment-trust-panel">
      <p class="payment-trust-panel__heading">Secure payments powered by PayFast</p>
      <p class="payment-trust-panel__desc">Pay securely using Visa, Mastercard, Instant EFT, Apple Pay, Google Pay, Samsung Pay, SnapScan, Zapper or Payflex.</p>
      <img
        class="payment-trust-panel__logos"
        src="${withBase("/images/payment-methods-payfast.webp")}"
        alt="Secure payment methods available through PayFast including Visa, Mastercard, Apple Pay, Google Pay, Samsung Pay, Instant EFT, SnapScan, Zapper and Payflex."
        width="720"
        height="480"
        loading="lazy"
        decoding="async"
      />
    </div>
  `;
}

// Milestone 207: PayFast is listed first and already selected, so most
// customers never touch this section. Bank transfer stays available as a
// plain second option. If PayFast is unavailable, bank transfer is
// selected instead.
export function defaultPaymentMethod() {
  return PAYMENT_METHODS.find((method) => method.value === "payfast" && !method.disabled) ? "payfast" : "bank-transfer";
}

const PAYMENT_DISPLAY_ORDER = ["payfast", "bank-transfer"];

function renderPaymentMethods() {
  const selected = defaultPaymentMethod();
  const methods = PAYMENT_DISPLAY_ORDER.map((value) => PAYMENT_METHODS.find((method) => method.value === value)).filter(Boolean);
  return `
    <fieldset class="payment-methods" data-field-group="paymentMethod">
      <legend class="checkout-section__label">3. Payment</legend>
      ${methods.map(
        (method) => `
          <label class="payment-method ${method.disabled ? "payment-method--disabled" : ""}">
            <input
              type="radio"
              name="paymentMethod"
              value="${method.value}"
              class="payment-method__radio"
              ${method.value === selected ? "checked" : ""}
              ${method.disabled ? "disabled" : ""}
            />
            <span class="payment-method__content">
              <span class="payment-method__label">${method.label}</span>
              <span class="payment-method__desc">${method.description}</span>
            </span>
          </label>
          ${method.value === "payfast" ? renderPaymentTrustPanel() : ""}
        `
      ).join("")}
      <span class="form-field__error" data-error-for="paymentMethod"></span>
    </fieldset>
  `;
}

// Milestone 205 follow-up: merged what used to be two separate notice
// boxes (payment + delivery) into one, per explicit owner feedback that
// two stacked boxes repeated themselves and were hard to scan. Also
// deliberately drops every specific fee/threshold number this notice
// used to hardcode (Locker/Door fees, the free-delivery threshold) —
// those already show live, correctly, in the delivery method selector
// right below this notice (see renderDeliveryMethods()); repeating them
// here in prose was exactly what went stale and silently showed the
// pre-Milestone-205 R100/R120/R600 figures after the real fees changed.
// Wording stays accurate regardless of whether PayFast is currently
// selectable (see PAYMENT_METHODS in js/orders.js) — only Bank Transfer
// and PayFast exist as payment methods; there is no Cash/Card on
// Delivery option to mention. Delivery is still arranged manually, and
// real-time courier tracking doesn't exist yet either way.
// Milestone 205 checkout simplification: the payment-method
// descriptions already explain PayFast and Bank Transfer, so this only
// keeps what they don't say.
function renderDemoNotice() {
  return `
    <div class="checkout-help">
      <p>We confirm every order personally and share tracking details once a courier order is booked.</p>
      ${renderContactSupportNote("Need help with your order?")}
    </div>
  `;
}

// Version 7, Milestone 171E: a physical/mixed cart carrying an item
// that's gone out of stock (or vanished from the catalogue) since it
// was added — checked against live product data (js/api/productsApi.js's
// getCatalog(), the same source every other page already uses), never
// a second inventory system. Renders a clear banner naming the
// affected product(s) and links back to the cart page (where the item
// can actually be removed — see cartPage.js's own matching badge) —
// this page never lets the customer silently proceed past it.
// Milestone 181, Part K/L: mixed-cart ship-together notice, identical
// wording to the cart page's own (see cartPage.js) — never hidden after
// the customer reaches checkout (Part L: "Do not hide preorder status
// after the Product leaves the Product page").
function renderPreorderFulfilmentNotice(latestPreorderReleaseAt) {
  if (!latestPreorderReleaseAt) return "";
  return `
    <div class="demo-notice" data-checkout-preorder-notice>
      <span class="demo-notice__icon" aria-hidden="true">&#8505;</span>
      <div><p>${preorderShipTogetherNotice(latestPreorderReleaseAt)}</p></div>
    </div>
  `;
}

function renderUnavailableItemsNotice(unavailableItems) {
  if (!unavailableItems.length) return "";

  return `
    <div class="demo-notice demo-notice--error" data-checkout-unavailable-notice>
      <span class="demo-notice__icon" aria-hidden="true">&#9888;</span>
      <div>
        <strong>Some items in your cart are no longer available.</strong>
        <p>
          ${unavailableItems.map((item) => escapeHtml(item.name)).join(", ")}
          ${unavailableItems.length === 1 ? "is" : "are"} out of stock. Please
          <a href="/cart">return to your cart</a> to remove ${unavailableItems.length === 1 ? "it" : "them"} before placing your order.
        </p>
      </div>
    </div>
  `;
}

// One clear action. A fully discounted (R0) order needs no payment, so it
// is simply placed. The backend still decides the real total.
export function checkoutSubmitLabel(paymentMethod, estimatedTotal) {
  if (estimatedTotal !== null && estimatedTotal !== undefined && Number(estimatedTotal) <= 0) return "Place order";
  return paymentMethod === "payfast" ? "Pay securely with PayFast" : "Place order";
}

export async function renderCheckoutPage() {
  if (!getCartSummary().items.length) {
    return `
      <section class="stub-page container">
        <h1 class="stub-page__title">Checkout</h1>
        ${renderEmptyState({
          title: "Your cart is empty",
          message: "Add a few products to your cart before checking out.",
          actionHref: "/shop",
          actionLabel: "Continue Shopping",
        })}
      </section>
    `;
  }

  // Version 7, Milestone 129: never blocks or delays checkout on a
  // slow/failed lookup beyond this one awaited call — a guest sees
  // exactly the same page either way, just without prefilled fields.
  const [customer, liveFees, lockerPickerAvailable] = await Promise.all([getLoggedInCustomerSafely(), getDeliveryFeesSafely(), isLockerPickerAvailableSafely(), refreshCartPrices()]);
  const rates = { courierLockerFee: liveFees.lockerFee, courierDoorFee: liveFees.doorFee, freeDeliveryThreshold: liveFees.threshold };
  // Version 7, Milestone 180, Part A: derived from this exact same
  // lookup — never a second, separately-guessable check. A failed/slow
  // lookup above already resolves `customer` to null, so this
  // correctly falls back to the guest threshold in that case too.
  const isRegisteredCustomer = Boolean(customer);

  // Version 7, Milestone 171E: no delivery method is assumed anymore —
  // getCartSummary() with no argument returns deliveryFee: null for a
  // physical/mixed cart (composition.hasPhysical true), which
  // renderOrderSummary shows as a neutral "Select a delivery option"
  // state, never a fabricated R100/R120 or a misleading "FREE"/"R0"
  // before the customer has actually chosen anything. js/app.js's
  // updateCheckoutDeliveryMethodUI() recomputes the real fee/total live
  // the moment a method is picked — still purely a client-side
  // estimate either way; the backend independently recalculates the
  // authoritative fee at order-creation time from verified DB-priced
  // items and the delivery method actually submitted.
  const { items, composition, subtotal, giftWrapTotal, deliveryFee, physicalSubtotal } = getCartSummary(null, isRegisteredCustomer);
  trackBeginCheckout(items, subtotal);

  // Version 7, Milestone 171E: best-effort, same discipline as the
  // logged-in-customer lookup above — a slow/failed catalogue fetch
  // must never block checkout entirely; it just means stale cart items
  // can't be detected on this particular page load (the backend's own
  // authoritative stock check at order-creation time still protects
  // the order either way — see order.service.ts's verifyItems()).
  let unavailableItems = [];
  let latestPreorderReleaseAt = null;
  let hasEligiblePreorderItems = false;
  let preorderEligibleSubtotal = 0;
  let preorderEligibleProductIds = [];
  try {
    const { products } = await getCatalog();
    const productsBySlug = new Map(
      products.map((product) => [
        product.slug,
        {
          id: product.id,
          stockStatus: product.stockStatus,
          productType: product.productType,
          isPreorder: product.isPreorder,
          preorderReleaseAt: product.preorderReleaseAt,
          isPreorderDiscountEligible: product.isPreorderDiscountEligible,
          // Milestone 188: needed by getUnavailableCartItems() to judge
          // a variant line's own stock, never the parent product's.
          variants: product.variants,
        },
      ])
    );
    unavailableItems = getUnavailableCartItems(items, productsBySlug);
    // Milestone 181, Part K: the LIVE preorder status/release date
    // decides the ship-together hold date — never the cart line's own
    // possibly-stale snapshot (see cart.js's own comment on this).
    latestPreorderReleaseAt = getLatestPreorderReleaseAt(
      items.map((item) => ({
        isPreorder: productsBySlug.get(item.slug)?.isPreorder ?? false,
        preorderReleaseAt: productsBySlug.get(item.slug)?.preorderReleaseAt ?? null,
      }))
    );
    hasEligiblePreorderItems = items.some((item) => productsBySlug.get(item.slug)?.isPreorderDiscountEligible);
    preorderEligibleSubtotal = items.reduce(
      (sum, item) => (productsBySlug.get(item.slug)?.isPreorderDiscountEligible ? sum + item.price * item.quantity : sum),
      0
    );
    // Milestone 197, Part 9: the same lines the preorder discount will
    // actually cover (order.service.ts's own couponEligibleLines filter)
    // must never also be offered to the coupon-preview call below — a
    // customer must never see a coupon preview claim a bigger discount
    // than the real, backend-authoritative order-creation calculation
    // will actually grant.
    preorderEligibleProductIds = items.filter((item) => productsBySlug.get(item.slug)?.isPreorderDiscountEligible).map((item) => item.productId);
  } catch {
    unavailableItems = [];
  }
  const hasUnavailableItems = unavailableItems.length > 0;

  // Milestone 181, Part L: a non-binding preview — the backend
  // independently confirms real qualification at order-creation time
  // regardless (see order.service.ts's resolvePreorderDiscountForOrder()).
  const preorderPreview = hasEligiblePreorderItems ? await getPreorderDiscountPreview(items) : { qualifies: false, discountPercent: 0, discountAmount: 0, alreadyUsed: false };

  // Version 7, Milestone 172B.4 / Milestone 181, Part H: qualifying
  // subtotal for the referral preview is the cart's own `subtotal` —
  // gift wrap/delivery are already excluded from it (see js/cart.js's
  // getCartSummary()) — MINUS any line that will actually receive the
  // stronger preorder discount instead (never both on the same line;
  // mirrors order.service.ts's own referralEligibleSubtotal exclusion).
  const referralEligibleSubtotal = preorderPreview.qualifies ? subtotal - preorderEligibleSubtotal : subtotal;
  const referralDiscountTotal = (await getReferralDiscountPreview(referralEligibleSubtotal)) ?? 0;
  const discountTotal = referralDiscountTotal + preorderPreview.discountAmount;

  return `
    <section class="stub-page container checkout-page">
      <h1 class="stub-page__title">Checkout</h1>
      <p class="stub-page__text">
        No account needed. Choose delivery, add your contact details, then pay securely.
      </p>

      ${renderAccountNote(customer)}
      ${renderCartCompositionNotice(composition)}
      ${renderPreorderFulfilmentNotice(latestPreorderReleaseAt)}
      ${renderPreorderDiscountNotice({ isRegisteredCustomer, hasEligibleItems: hasEligiblePreorderItems, preview: preorderPreview, dataAttribute: "data-checkout-preorder-discount-notice" })}
      ${renderUnavailableItemsNotice(unavailableItems)}

      <div class="checkout-layout">
        <form
          id="checkout-form"
          class="checkout-form"
          novalidate
          data-physical-subtotal="${physicalSubtotal}"
          data-has-physical-items="${composition.hasPhysical}"
          data-subtotal="${subtotal}"
          data-gift-wrap-total="${giftWrapTotal}"
          data-discount-total="${discountTotal}"
          data-is-registered-customer="${isRegisteredCustomer}"
          data-preorder-discount-total="${preorderPreview.discountAmount}"
          data-referral-discount-total="${referralDiscountTotal}"
          data-preorder-excluded-product-ids="${preorderPreview.qualifies ? preorderEligibleProductIds.join(",") : ""}"
          data-coupon-code=""
          data-coupon-discount-total="0"
          data-locker-fee="${rates.courierLockerFee}"
          data-door-fee="${rates.courierDoorFee}"
          data-free-delivery-threshold="${rates.freeDeliveryThreshold}"
          data-locker-picker-on="${lockerPickerAvailable}"
        >
          <input type="hidden" name="lockerPickerAvailable" value="${lockerPickerAvailable}" />
          <div class="checkout-section">
            ${renderDeliveryMethods(physicalSubtotal, composition.hasPhysical, isRegisteredCustomer, rates)}

            ${renderCollectionCityField()}

            ${lockerPickerAvailable ? renderLockerPicker() : ""}

            <div class="form-grid" data-delivery-address-fields hidden>
              <p class="form-field--full form-field__hint" data-locker-area-note hidden>
                We don't yet have live locker selection online. Tell us your city and province and we'll arrange the nearest Courier Guy locker to you, then confirm it with you before dispatch.
              </p>

              <div data-address-full-only hidden>
                ${renderField({ id: "street", label: "Street address", span: "form-field--full", placeholder: "12 Colouring Lane, Unit 4", required: false, conditional: true, autocomplete: "address-line1", autocapitalize: "words" })}
                ${renderField({ id: "suburb", label: "Suburb", placeholder: "Sunnyside", required: false, conditional: true, autocomplete: "address-level3", autocapitalize: "words" })}
              </div>

              ${renderField({ id: "city", label: "City or town", placeholder: "Pretoria", required: false, conditional: true, autocomplete: "address-level2", autocapitalize: "words" })}

              <div class="form-field">
                <label class="form-field__label" for="province">
                  Province <span class="form-field__required" aria-hidden="true">*</span>
                </label>
                <select id="province" name="province" class="form-field__input" autocomplete="address-level1">
                  <option value="">Select a province</option>
                  ${PROVINCES.map((province) => `<option value="${province}">${province}</option>`).join("")}
                </select>
                <span class="form-field__error" data-error-for="province"></span>
              </div>

              <div data-address-full-only hidden>
                ${renderField({ id: "postalCode", label: "Postal code", placeholder: "0001", required: false, conditional: true, autocomplete: "postal-code", inputmode: "numeric", maxlength: "4" })}
              </div>

              <details class="form-field form-field--full checkout-optional" data-delivery-notes-toggle>
                <summary class="checkout-optional__summary">Add delivery notes (optional)</summary>
                <label class="visually-hidden" for="deliveryNotes">Delivery notes</label>
                <textarea
                  id="deliveryNotes"
                  name="deliveryNotes"
                  class="form-field__input form-field__textarea"
                  rows="3"
                  maxlength="500"
                  placeholder="e.g. Gate code, landmark, preferred delivery time"
                ></textarea>
              </details>
            </div>
          </div>

          <fieldset class="checkout-section checkout-details">
            <legend class="checkout-section__label">2. Your details</legend>
            <div class="form-grid">
              ${renderField({ id: "fullName", label: "Full name", placeholder: "Thandiwe Nkosi", span: "form-field--full", value: [customer?.firstName, customer?.lastName].filter(Boolean).join(" "), autocomplete: "name", autocapitalize: "words", maxlength: "120" })}
              ${renderField({ id: "email", label: "Email address", type: "email", placeholder: "you@example.com", value: customer?.email || "", autocomplete: "email", inputmode: "email", hint: "For your order confirmation." })}
              ${renderField({ id: "phone", label: "Mobile number", type: "tel", placeholder: "082 123 4567", value: customer?.phone || "", autocomplete: "tel", inputmode: "tel", hint: "For delivery or collection updates." })}
            </div>
            <label class="checkout-remember">
              <input type="checkbox" name="rememberDetails" value="yes" />
              <span>Remember my details on this device</span>
            </label>
            <p class="form-field__hint">For a quicker checkout next time. Leave unticked on a shared device.</p>
          </fieldset>

          <div class="checkout-section">
            ${renderPaymentMethods()}
          </div>

          <div class="form-banner form-banner--error" data-checkout-banner hidden role="alert"></div>

          <p class="checkout-form__total" aria-live="polite">Order total: <strong data-checkout-total>${deliveryFee === null ? "select a delivery option" : `R${(subtotal + giftWrapTotal + deliveryFee - discountTotal).toFixed(2)}`}</strong></p>

          <button type="submit" class="btn btn--primary btn--block" data-checkout-submit ${hasUnavailableItems ? "disabled" : ""}>${checkoutSubmitLabel(defaultPaymentMethod(), deliveryFee === null ? null : subtotal + giftWrapTotal + deliveryFee - discountTotal)}</button>

          ${renderDemoNotice()}
        </form>

        ${renderOrderSummary({
          subtotal,
          giftWrapTotal,
          discountTotal,
          preorderDiscountTotal: preorderPreview.discountAmount,
          preorderDiscountPercent: preorderPreview.qualifies ? preorderPreview.discountPercent : null,
          deliveryFee,
          deliveryMethodLabel: null,
          hasPhysicalItems: composition.hasPhysical,
          showCheckoutButton: false,
          showItems: true,
          items,
          isRegisteredCustomer,
          showCouponInput: true,
          couponCode: null,
        })}
      </div>
    </section>
  `;
}
