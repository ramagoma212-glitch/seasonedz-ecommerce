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
// The checkout form draft (name, contact and address details) is kept in
// sessionStorage, so it disappears when the tab is closed.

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

const DRAFT_FIELDS = ["firstName", "lastName", "email", "phone", "street", "suburb", "city", "province", "postalCode", "deliveryMethod", "collectionCity", "deliveryNotes", "paymentMethod"];

export function saveCheckoutDraft(data, couponCode) {
  try {
    const draft = {};
    for (const field of DRAFT_FIELDS) {
      if (typeof data?.[field] === "string" && data[field]) draft[field] = data[field].slice(0, 500);
    }
    if (couponCode) draft.couponCode = String(couponCode).slice(0, 64);
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage blocked: the customer simply fills the form in again.
  }
}

export function loadCheckoutDraft() {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    const draft = raw ? JSON.parse(raw) : null;
    return draft && typeof draft === "object" ? draft : null;
  } catch {
    return null;
  }
}

export function clearCheckoutDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Nothing stored, or storage blocked.
  }
}

export const CHECKOUT_DRAFT_FIELDS = DRAFT_FIELDS;
