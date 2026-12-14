// Milestone 207: browser-side record of a provisional PayFast checkout.
//
// With provisional checkout on, the cart is NOT cleared when the order is
// created. It is kept until the backend confirms the payment, and then
// only the quantities that were actually bought are taken out, once per
// order (a marker stops a second tab or a page reload from taking them
// out again).
//
// The checkout token is the customer's key to their own checkout status.
// It lives only in this browser and is sent only to the Seasonedz API.
// The checkout form draft (name, contact, delivery and address details)
// is kept on this device for 30 days, so a failed or cancelled payment
// (even one PayFast returns in a new tab) and the customer's next visit
// never mean typing everything again. Once an order is paid or placed,
// only the contact and delivery details are kept; the coupon and notes
// are dropped.

import { getStorageItem, setStorageItem, removeStorageItem } from "./storage.js";
import { getCart, saveCart } from "./cart.js";

const RECORD_KEY = "seasonedz_provisional_checkout";
const SETTLED_KEY = "seasonedz_settled_orders";
const DRAFT_KEY = "seasonedz_checkout_draft";
const RECORD_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const SETTLED_MAX_ENTRIES = 20;

export function saveProvisionalCheckout({ orderNumber, token, reservationExpiresAt }) {
  if (!orderNumber || !token) return;
  setStorageItem(RECORD_KEY, { orderNumber, token, reservationExpiresAt: reservationExpiresAt || null, createdAt: new Date().toISOString() });
}

// With an order number: that order's record, or null. Without one: the
// current record, if any.
export function getProvisionalCheckout(orderNumber = null) {
  const record = getStorageItem(RECORD_KEY, null);
  if (!record || typeof record !== "object" || !record.orderNumber || !record.token) return null;
  const createdAt = Date.parse(record.createdAt);
  if (Number.isNaN(createdAt) || Date.now() - createdAt > RECORD_MAX_AGE_MS) {
    removeStorageItem(RECORD_KEY);
    return null;
  }
  if (orderNumber && record.orderNumber !== orderNumber) return null;
  return record;
}

export function clearProvisionalCheckout(orderNumber = null) {
  const record = getStorageItem(RECORD_KEY, null);
  if (!record) return;
  if (orderNumber && record.orderNumber !== orderNumber) return;
  removeStorageItem(RECORD_KEY);
}

function settledOrders() {
  const list = getStorageItem(SETTLED_KEY, []);
  return Array.isArray(list) ? list.filter((entry) => typeof entry === "string") : [];
}

export function isOrderSettledInCart(orderNumber) {
  return settledOrders().includes(orderNumber);
}

// Takes the purchased quantities out of the cart, once per order. Lines
// match on product (slug) and variant; a product split over several lines
// (for example with and without gift wrap) is taken from each in turn.
// Returns true only the first time it runs for an order.
export function settlePaidOrderInCart(orderNumber, purchasedItems) {
  if (!orderNumber || isOrderSettledInCart(orderNumber)) return false;
  // Mark first, so a second tab reading a moment later skips it.
  setStorageItem(SETTLED_KEY, [...settledOrders(), orderNumber].slice(-SETTLED_MAX_ENTRIES));

  const cart = getCart();
  for (const purchased of Array.isArray(purchasedItems) ? purchasedItems : []) {
    let remaining = Number(purchased.quantity) || 0;
    for (const line of cart) {
      if (remaining <= 0) break;
      if (line.productId !== purchased.productSlug) continue;
      if ((line.variantId || null) !== (purchased.variantId || null)) continue;
      const take = Math.min(line.quantity, remaining);
      line.quantity -= take;
      remaining -= take;
    }
  }
  saveCart(cart.filter((line) => line.quantity > 0));
  return true;
}

const DRAFT_FIELDS = ["fullName", "email", "phone", "street", "suburb", "city", "province", "postalCode", "deliveryMethod", "collectionCity", "deliveryNotes", "paymentMethod"];
// Kept after an order is paid or placed, for the customer's next visit.
const REMEMBERED_FIELDS = ["fullName", "email", "phone", "street", "suburb", "city", "province", "postalCode", "deliveryMethod", "collectionCity"];
const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function writeDraft(draft) {
  if (Object.keys(draft).length === 0) {
    removeStorageItem(DRAFT_KEY);
    return;
  }
  setStorageItem(DRAFT_KEY, { ...draft, savedAt: new Date().toISOString() });
}

export function saveCheckoutDraft(data, couponCode) {
  const draft = {};
  for (const field of DRAFT_FIELDS) {
    if (typeof data?.[field] === "string" && data[field].trim()) draft[field] = data[field].slice(0, 500);
  }
  if (couponCode) draft.couponCode = String(couponCode).slice(0, 64);
  writeDraft(draft);
}

export function loadCheckoutDraft() {
  const draft = getStorageItem(DRAFT_KEY, null);
  if (!draft || typeof draft !== "object") return null;
  const savedAt = Date.parse(draft.savedAt);
  if (Number.isNaN(savedAt) || Date.now() - savedAt > DRAFT_MAX_AGE_MS) {
    removeStorageItem(DRAFT_KEY);
    return null;
  }
  return draft;
}

// After a paid or placed order: keep who the customer is and where they
// get their parcels, forget the coupon, notes and payment choice.
export function clearCheckoutDraft() {
  const draft = loadCheckoutDraft();
  if (!draft) return;
  const kept = {};
  for (const field of REMEMBERED_FIELDS) if (draft[field]) kept[field] = draft[field];
  writeDraft(kept);
}

export const CHECKOUT_DRAFT_FIELDS = DRAFT_FIELDS;
