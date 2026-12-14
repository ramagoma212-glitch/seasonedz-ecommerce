// Backend Order API calls. Building the request body is intentionally
// simple: only productSlug/quantity/giftWrap/giftMessage ever go in for
// items, and no price/subtotal/deliveryFee/giftWrapTotal/total is ever
// sent — the backend recalculates all of that itself from real database
// prices and its own authoritative R30/wrapped-item rule, and trusting
// a client-supplied amount (gift-wrap fee included — see
// order.service.ts's verifyItems()) would defeat the point.

import { getAttributionForOrder } from "../attribution.js";
import { apiGet, apiPost } from "../apiClient.js";
import { mapPaymentMethodToBackend } from "./mappers.js";
import { getStoredReferralAttribution } from "../referral.js";

// Version 7, Milestone 168C.1: `deliveryMethod` is required.
// `deliveryAddress` is sent for COURIER_DOOR (full: street/suburb/
// city/province/postalCode) and COURIER_LOCKER (partial: city/province
// only — caller passes an object with just those two keys; the other
// fields are simply absent here and JSON.stringify drops them, rather
// than sending empty strings that would misleadingly imply a real
// street address was collected). Omitted entirely for COLLECTION,
// which has no physical address at all. `collectionCity` is only sent
// for COLLECTION. Still no price/fee/total field is ever sent — the
// backend independently recomputes and validates every fee itself,
// exactly as before.
export function buildOrderPayload({ customer, deliveryMethod, deliveryAddress, collectionCity, lockerPickupPoint, deliveryNotes, paymentMethod, items, couponCode }) {
  // Milestone 206: a locker chosen in the picker replaces the area fields.
  const hasLocker = deliveryMethod === "COURIER_LOCKER" && Boolean(lockerPickupPoint?.id);
  const requiresAddress = (deliveryMethod === "COURIER_LOCKER" && !hasLocker) || deliveryMethod === "COURIER_DOOR";
  const referralAttribution = getStoredReferralAttribution();
  // Milestone 208: null unless the visitor accepted analytics cookies.
  const attribution = getAttributionForOrder();

  return {
    customer: {
      firstName: customer.firstName,
      lastName: customer.lastName,
      email: customer.email,
      phone: customer.phone,
    },
    deliveryMethod,
    ...(requiresAddress
      ? {
          deliveryAddress: {
            streetAddress: deliveryAddress.street,
            suburb: deliveryAddress.suburb,
            city: deliveryAddress.city,
            province: deliveryAddress.province,
            postalCode: deliveryAddress.postalCode,
            country: "South Africa",
            deliveryNotes: deliveryNotes || undefined,
          },
        }
      : {}),
    ...(deliveryMethod === "COLLECTION" ? { collectionCity } : {}),
    ...(hasLocker ? { lockerPickupPoint } : {}),
    paymentMethod: mapPaymentMethodToBackend(paymentMethod),
    ...(attribution ? { attribution } : {}),
    items: items.map((item) => ({
      productSlug: item.slug,
      quantity: item.quantity,
      giftWrap: Boolean(item.giftWrap),
      giftMessage: item.giftWrap ? item.giftMessage || null : null,
      // Milestone 188: absent for every simple-product line, exactly as
      // before — the backend re-derives price/stock/sku from ITS OWN
      // ProductVariant row whenever this is present, never trusting
      // anything else this payload claims (see order.service.ts's
      // verifyItems()).
      ...(item.variantId ? { variantId: item.variantId } : {}),
    })),
    // Version 7, Milestone 172B.4: the referral programme's ONLY input
    // from this frontend — the exact {code, capturedAt, signature}
    // object the backend itself issued at capture time (js/referral.js),
    // never anything the checkout form lets a customer type or that
    // this file computes. Omitted entirely (not even sent as null) when
    // nothing is stored, so an order placed with no referral looks
    // exactly like it did before this milestone.
    ...(referralAttribution ? { referralAttribution } : {}),
    // Milestone 197, Part 7/8: the coupon-code system's ONLY input from
    // this frontend — a plain string the customer typed and the
    // checkout page's own "Apply" preview already confirmed valid, never
    // any discount amount or eligibility this file computes itself.
    // order.service.ts re-validates and re-resolves everything from
    // scratch at real order-creation time regardless of what this
    // preview showed. Omitted entirely (not even sent as null) when no
    // coupon is applied, so an order placed without one looks exactly
    // like it did before this milestone.
    ...(couponCode ? { couponCode } : {}),
  };
}

// Version 7, Milestone 129: credentials: "include" so a logged-in
// customer's customer_session cookie reaches the backend — the backend
// only ever reads it via optionalCustomerAuth, which never requires it
// and never blocks a guest checkout either way.
export function createOrder(payload) {
  return apiPost("/orders", payload, { credentials: "include" });
}

export function getOrderByNumber(orderNumber) {
  return apiGet(`/orders/${encodeURIComponent(orderNumber)}`);
}

export function getOrderTracking(orderNumber) {
  return apiGet(`/orders/${encodeURIComponent(orderNumber)}/tracking`);
}

// Milestone 181, Part L: a non-binding preview of the first-registered-
// customer preorder discount, shown on the cart/checkout order summary
// before submission — same credentials:"include" discipline as
// createOrder() above, since the preview must see the logged-in
// customer's own session to check "has this customer already used the
// benefit". Read-only: never reserves anything, safe to call on every
// page render.
export function previewPreorderDiscount(items) {
  return apiPost(
    "/orders/preorder-discount-preview",
    { items: items.map((item) => ({ productSlug: item.slug, quantity: item.quantity })) },
    { credentials: "include" }
  );
}
