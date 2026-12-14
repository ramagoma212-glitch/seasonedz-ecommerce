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
// The checkout form draft (contact, delivery, address, notes, coupon) is
// kept for the current browser session only (sessionStorage), so leaving
// checkout, going to PayFast and coming back never means typing it again.
// Only when the customer ticks "Remember my details" are their name,
// contact and delivery details also kept on this device, for 30 days.
// Unticking it forgets them.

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

const DRAFT_FIELDS = ["fullName", "email", "phone", "street", "suburb", "city", "province", "postalCode", "deliveryMethod", "collectionCity", "deliveryNotes", "paymentMethod", "rememberDetails"];
// Kept after an order (this session), and on the device only if the customer asked.
const REMEMBERED_FIELDS = ["fullName", "email", "phone", "street", "suburb", "city", "province", "postalCode", "deliveryMethod", "collectionCity"];
const REMEMBERED_KEY = "seasonedz_remembered_details";
const REMEMBERED_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function pick(data, fields) {
  const out = {};
  for (const field of fields) {
    if (typeof data?.[field] === "string" && data[field].trim()) out[field] = data[field].slice(0, 500);
  }
  return out;
}

function readSession() {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    const draft = raw ? JSON.parse(raw) : null;
    return draft && typeof draft === "object" ? draft : null;
  } catch {
    return null;
  }
}

function writeSession(draft) {
  try {
    if (Object.keys(draft).length === 0) sessionStorage.removeItem(DRAFT_KEY);
    else sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage blocked: the customer simply fills the form in again.
  }
}

// Every change on the checkout form, and every order, saves the draft for
// this session. `couponCode` is the applied coupon, if any.
export function saveCheckoutDraft(data, couponCode) {
  const draft = pick(data, DRAFT_FIELDS);
  if (couponCode) draft.couponCode = String(couponCode).slice(0, 64);
  writeSession(draft);
}

// Called once an order is placed: keep the details on this device only if
// "Remember my details" is ticked, otherwise forget any earlier copy.
export function applyRememberChoice(data) {
  if (data?.rememberDetails === "yes") {
    const details = pick(data, REMEMBERED_FIELDS);
    if (Object.keys(details).length) setStorageItem(REMEMBERED_KEY, { ...details, savedAt: new Date().toISOString() });
  } else {
    removeStorageItem(REMEMBERED_KEY);
  }
}

function loadRememberedDetails() {
  const saved = getStorageItem(REMEMBERED_KEY, null);
  if (!saved || typeof saved !== "object") return null;
  const savedAt = Date.parse(saved.savedAt);
  if (Number.isNaN(savedAt) || Date.now() - savedAt > REMEMBERED_MAX_AGE_MS) {
    removeStorageItem(REMEMBERED_KEY);
    return null;
  }
  return { ...pick(saved, REMEMBERED_FIELDS), rememberDetails: "yes" };
}

// This session's draft first; details the customer asked to remember fill
// whatever the session does not have.
export function loadCheckoutDraft() {
  // A short-lived earlier build kept the draft on the device without asking.
  removeStorageItem(DRAFT_KEY);
  const session = readSession();
  const remembered = loadRememberedDetails();
  if (!session && !remembered) return null;
  return { ...(remembered || {}), ...(session || {}) };
}

// After a paid or placed order: this session keeps the contact and delivery
// details (and the remember choice), and forgets the coupon, notes and
// payment choice.
export function clearCheckoutDraft() {
  const session = readSession();
  if (!session) return;
  const kept = pick(session, [...REMEMBERED_FIELDS, "rememberDetails"]);
  writeSession(kept);
}

export const CHECKOUT_DRAFT_FIELDS = DRAFT_FIELDS;
