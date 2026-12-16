// Shopping cart logic, persisted to Local Storage.
//
// IMPORTANT (future backend note): this cart — including every price
// in it — lives entirely in the customer's browser. It is convenient
// for showing totals on the frontend, but it must never be trusted as
// the source of truth once a real backend exists. When checkout is
// wired up to a server in a later milestone, every price and every
// item's availability must be re-verified server-side before an order
// is accepted.

import { getStorageItem, setStorageItem, clearStorageItem } from "./storage.js";
import { calculateDeliveryFee as calculateDeliveryFeeForMethod, FREE_DELIVERY_THRESHOLD } from "../config/delivery.js";

const CART_KEY = "seasonedz_cart";

// Version 7, Milestone 159: optional paid gift wrapping — display-only
// mirror of the backend's own authoritative config
// (backend/src/config/giftWrap.ts). Used here purely to show an
// estimate before checkout; the backend independently recomputes and
// validates every fee itself from the same R30/150 rule, never trusting
// anything this file (or the request body) claims — see
// order.service.ts's verifyItems().
export const GIFT_WRAP_FEE_PER_ITEM = 30;
export const GIFT_MESSAGE_MAX_LENGTH = 150;

// Version 7, Milestone 159: a cart LINE is a product plus its gift-wrap
// configuration, not just a product — a wrapped and unwrapped copy of
// the same product, or two wrapped copies with different messages,
// must never silently merge into one line (doing so would either lose
// a customer's gift message or incorrectly charge/not-charge R30 for
// part of the quantity). For an UNWRAPPED item, lineId is deliberately
// identical to productId — every existing cart entry (saved before
// this milestone, or added via a flow that never mentions gift
// wrapping) already satisfies this by construction, so nothing else in
// this file or its callers needs to change for the plain, no-wrap case.
// Milestone 188: a variant is now part of line identity too — two
// different variants of the same product (or a variant vs. the bare
// product) must never merge into one cart line, mirroring
// order.service.ts's own groupItemsByLine() extension.
function computeLineId(productId, variantId, giftWrap, giftMessage) {
  const base = variantId ? `${productId}::variant::${variantId}` : productId;
  if (!giftWrap) return base;
  return `${base}::gift::${encodeURIComponent((giftMessage || "").trim())}`;
}

// Version 7, Milestone 159: migrates an item saved before gift wrapping
// existed (or before lineId existed) to the current shape, in place, on
// every read — same "old data still works, treated as the safe
// default" discipline productType || "PHYSICAL" already uses elsewhere
// in this file. Never mutates Local Storage itself (saveCart() is the
// only writer); a pre-existing item is simply presented with these
// fields filled in every time getCart() runs.
//
// Re-enforces the same physical-only eligibility rule addToCart()
// applies at write time — a DIGITAL item's giftWrap is always forced
// false here too, so a directly-edited Local Storage entry (or any
// other future write path that skips addToCart) can never display a
// gift-wrap fee estimate for a digital product, even though the
// backend would independently reject the charge anyway (see
// order.service.ts's verifyItems()). Defense in depth, not the actual
// authority — that's still the backend, never this file.
function normalizeCartItem(item) {
  const productType = item.productType || "PHYSICAL";
  const giftWrap = item.giftWrap === true && productType === "PHYSICAL";
  const giftMessage = giftWrap && item.giftMessage ? item.giftMessage : null;
  return {
    ...item,
    productType,
    giftWrap,
    giftMessage,
    // Milestone 188: absent for every item saved before variations
    // existed, and for every simple-product line — normalized to null,
    // never undefined, so every consumer's `item.variantId ? ... : ...`
    // check behaves identically regardless of when the line was added.
    variantId: item.variantId || null,
    variantLabel: item.variantLabel || null,
    lineId: item.lineId || computeLineId(item.productId, item.variantId || null, giftWrap, giftMessage),
    // Milestone 181, Part K: a cart item saved before this milestone
    // existed has neither field at all — safely treated as "not a
    // preorder", the correct default since preorder didn't exist yet.
    isPreorder: item.isPreorder === true,
    preorderReleaseAt: item.isPreorder === true ? item.preorderReleaseAt || null : null,
  };
}

// Version 7, Milestone 168C: re-exported so existing importers (e.g.
// the homepage FAQ) keep working unchanged — the real values now live
// in config/delivery.js (this file's own single-responsibility cart
// logic no longer owns the delivery constants directly). This is a
// client-side estimate for display purposes only (cart/checkout
// pages) — the backend independently recalculates the real fee at
// order-creation time from verified DB-priced items, never trusting
// anything this function returns.
export { calculateDeliveryFeeForMethod as calculateDeliveryFee };

export function getCart() {
  return getStorageItem(CART_KEY, []).map(normalizeCartItem);
}

export function saveCart(cart) {
  setStorageItem(CART_KEY, cart);
}

// Milestone 213: brings saved prices in line with the live catalogue, so
// the total shown is the total the backend will charge. A cart line can
// be older than a price change, or come from a prerendered page whose
// price dates from the last deploy. Lines that are no longer sold are
// left alone (see getUnavailableCartItems below).
export function updateCartPrices(products) {
  const cart = getCart();
  let changed = false;
  cart.forEach((item) => {
    const product = products.find((candidate) => candidate.slug === item.slug);
    const source = item.variantId ? product?.variants?.find((variant) => variant.id === item.variantId) : product;
    if (!Number.isFinite(source?.price) || source.price === item.price) return;
    item.price = source.price;
    changed = true;
  });
  if (changed) saveCart(cart);
}

// product: { productId, slug, name, price, image, productType }
// Version 7, Milestone 152: `productType` defaults to "PHYSICAL" when
// absent — both for a caller that predates this field (none do today,
// but defensive) and for any cart item already saved in a customer's
// browser from before this milestone, which is always safely a
// physical product (digital products didn't exist yet).
// Version 7, Milestone 159: `giftOptions` defaults to {} so every
// existing caller (shop grid/homepage quick-add, which never mentions
// gift wrapping) keeps adding a plain, unwrapped line exactly as
// before. Matches by lineId, not productId — a wrapped and unwrapped
// add of the same product become two separate lines instead of merging
// (see computeLineId's own comment above); two wrapped adds with the
// SAME message still merge (increment quantity), same as the plain
// case always has.
export function addToCart(product, quantity = 1, giftOptions = {}) {
  const giftWrap = giftOptions.giftWrap === true && (product.productType || "PHYSICAL") === "PHYSICAL";
  const giftMessage = giftWrap && giftOptions.giftMessage ? giftOptions.giftMessage.trim().slice(0, GIFT_MESSAGE_MAX_LENGTH) || null : null;
  // Milestone 188: `product.variantId`/`product.variantLabel` are
  // undefined for every existing caller (shop grid/homepage quick-add,
  // which only ever sells simple products) — added backward-compatibly,
  // never a required field.
  const variantId = product.variantId || null;
  const variantLabel = product.variantLabel || null;
  const lineId = computeLineId(product.productId, variantId, giftWrap, giftMessage);

  const cart = getCart();
  const existing = cart.find((item) => item.lineId === lineId);

  if (existing) {
    existing.quantity += quantity;
  } else {
    cart.push({
      productId: product.productId,
      lineId,
      slug: product.slug,
      name: product.name,
      price: product.price,
      image: product.image,
      productType: product.productType || "PHYSICAL",
      giftWrap,
      giftMessage,
      quantity,
      isPreorder: product.isPreorder === true,
      preorderReleaseAt: product.isPreorder === true ? product.preorderReleaseAt || null : null,
      variantId,
      variantLabel,
    });
  }

  saveCart(cart);
  return cart;
}

// Version 7, Milestone 152: used by cart/checkout to decide which
// delivery messaging to show. A cart item with no productType at all
// (saved before this milestone existed) is treated as PHYSICAL — the
// safe default, since every product in this catalogue was physical
// until now.
export function getCartComposition(items) {
  const hasPhysical = items.some((item) => (item.productType || "PHYSICAL") === "PHYSICAL");
  const hasDigital = items.some((item) => item.productType === "DIGITAL");
  return { hasPhysical, hasDigital, isDigitalOnly: hasDigital && !hasPhysical, isMixed: hasDigital && hasPhysical };
}

// Version 7, Milestone 159: identifies a cart line by lineId, not
// productId — for an unwrapped item these are identical (see
// computeLineId), so every pre-existing call site that still passes a
// bare productId keeps working exactly as before. Only a wrapped line
// (whose lineId differs from its productId) needs its caller to pass
// the real lineId, which cartItem.js's markup now does.
export function removeFromCart(lineId) {
  const cart = getCart().filter((item) => item.lineId !== lineId);
  saveCart(cart);
  return cart;
}

// Sets a cart item's quantity directly (e.g. from a typed input).
// Quantity can never go below 1 — use removeFromCart to delete an item.
export function updateCartQuantity(lineId, quantity) {
  const cart = getCart();
  const item = cart.find((cartItem) => cartItem.lineId === lineId);
  if (!item) return cart;

  item.quantity = Math.max(1, Math.round(quantity));
  saveCart(cart);
  return cart;
}

export function increaseCartQuantity(lineId, step = 1) {
  const cart = getCart();
  const item = cart.find((cartItem) => cartItem.lineId === lineId);
  if (!item) return cart;

  item.quantity += step;
  saveCart(cart);
  return cart;
}

export function decreaseCartQuantity(lineId, step = 1) {
  const cart = getCart();
  const item = cart.find((cartItem) => cartItem.lineId === lineId);
  if (!item) return cart;

  item.quantity = Math.max(1, item.quantity - step);
  saveCart(cart);
  return cart;
}

export function clearCart() {
  clearStorageItem(CART_KEY);
}

export function getCartItemCount() {
  return getCart().reduce((total, item) => total + item.quantity, 0);
}

export function getCartSubtotal() {
  return getCart().reduce((total, item) => total + item.price * item.quantity, 0);
}

// Version 7, Milestone 159: R30 per wrapped UNIT, not per line/order —
// a wrapped line of quantity 3 costs 3x this. Display-only estimate;
// see this file's own header note on GIFT_WRAP_FEE_PER_ITEM.
export function getCartGiftWrapTotal(items) {
  return items.reduce((total, item) => total + (item.giftWrap ? GIFT_WRAP_FEE_PER_ITEM * item.quantity : 0), 0);
}

// Version 7, Milestone 168C: the R600 free-delivery threshold is
// judged against PHYSICAL products only — a digital item's price must
// never help a physical delivery qualify for free shipping (mirrors
// the backend's own physicalSubtotal in order.service.ts's
// createOrder()). Items with no productType at all (saved before
// productType existed) are treated as PHYSICAL, matching
// getCartComposition()'s own safe default.
export function getCartPhysicalSubtotal(items) {
  return items.reduce((total, item) => total + ((item.productType || "PHYSICAL") === "PHYSICAL" ? item.price * item.quantity : 0), 0);
}

// Convenience bundle for pages that need the items, count, subtotal,
// gift-wrap total, delivery fee and total together (avoids reading/
// looping over the cart several separate times).
//
// Version 7, Milestone 171E: `deliveryMethod` now defaults to `null` —
// "no delivery method chosen yet" — instead of silently assuming
// "COURIER_DOOR". A physical/mixed cart with no method selected gets
// `deliveryFee: null` (genuinely unknown, never a fabricated R100/R120
// and never confused with a real R0/FREE outcome); a digital-only cart
// still always gets `deliveryFee: 0` regardless, since no delivery
// selection is ever needed for it. checkoutPage.js passes the
// customer's actually-selected method once one exists; cartPage.js
// still explicitly passes its own pre-existing "COURIER_DOOR" estimate
// method (a deliberate, already-documented Milestone 168C choice for
// that page, unchanged by this milestone) rather than relying on this
// default.
// Milestone 180, Part A: `isRegisteredCustomer` is a new, optional 2nd
// parameter (not a positional change to `deliveryMethod`) — every
// existing call site that doesn't pass it keeps behaving exactly as
// before (guest-shaped estimate). Callers derive the real value from
// an actual logged-in-customer lookup, never a guess.
// Milestone 205: `rates` is a new, optional 3rd parameter — the real,
// admin-configured {courierLockerFee, courierDoorFee,
// freeDeliveryThreshold} from js/api/deliveryApi.js's
// getPublicDeliverySettings(), once a caller has fetched it. Every
// existing call site that omits it keeps reading the config/delivery.js
// fallback constants, unchanged.
export function getCartSummary(deliveryMethod = null, isRegisteredCustomer = false, rates = null) {
  const items = getCart();
  const itemCount = items.reduce((total, item) => total + item.quantity, 0);
  const subtotal = items.reduce((total, item) => total + item.price * item.quantity, 0);
  const giftWrapTotal = getCartGiftWrapTotal(items);
  const composition = getCartComposition(items);
  const physicalSubtotal = getCartPhysicalSubtotal(items);
  const deliveryFee = composition.hasPhysical
    ? deliveryMethod
      ? calculateDeliveryFeeForMethod(deliveryMethod, physicalSubtotal, composition.hasPhysical, isRegisteredCustomer, rates)
      : null
    : 0;
  const total = subtotal + giftWrapTotal + (deliveryFee ?? 0);
  const freeDeliveryThreshold = rates?.freeDeliveryThreshold ?? FREE_DELIVERY_THRESHOLD;
  // Milestone 205, Task 1 Part 4: how much more physical merchandise
  // would push this cart to the free-delivery threshold — null once
  // already qualifying (never negative), and always null for a
  // digital-only cart (nothing to qualify).
  const amountToFreeDelivery = composition.hasPhysical ? Math.max(0, freeDeliveryThreshold - physicalSubtotal) || null : null;
  return {
    items,
    itemCount,
    subtotal,
    giftWrapTotal,
    physicalSubtotal,
    deliveryFee,
    deliveryMethod,
    total,
    composition,
    isRegisteredCustomer,
    freeDeliveryThreshold,
    amountToFreeDelivery,
  };
}

export function isInCart(productId) {
  return getCart().some((item) => item.productId === productId);
}

// Version 7, Milestone 171E: cross-references cart items against live,
// authoritative product data — the exact same catalogue data shop/
// homepage/product pages already use (js/api/productsApi.js's
// getCatalog()), never a second competing stock system. A cart item is
// "unavailable" once the matching live product is out of stock, or has
// disappeared from the catalogue entirely (e.g. archived/deleted since
// it was added) — either way it can no longer genuinely be bought.
// DIGITAL items are never flagged: physical inventory rules have never
// applied to them (see productType checks throughout this file), and
// this milestone doesn't introduce a digital-availability concept.
// `liveProductsBySlug` is a Map<slug, { stockStatus, productType,
// isPreorder }> — callers build it once from getCatalog() and reuse it
// for every line.
// Milestone 181, Part J: an explicitly active preorder Product (judged
// from the LIVE catalogue, never the cart's own possibly-stale
// snapshot — the preorder window may have started or ended since this
// item was added) is never flagged unavailable purely for being out of
// stock. It can still be flagged if the Product has vanished from the
// catalogue entirely (e.g. archived) — that's a genuine unavailability,
// not a stock question.
// Milestone 188: a variant cart line's availability comes from ITS OWN
// live variant row (looked up by variantId inside the live product's
// own `variants` array — see mappers.js), never the parent product's
// stockStatus (meaningless once hasVariants is true). A variant that
// has vanished entirely (deactivated/removed since it was added to the
// cart) is unavailable, same as a vanished product.
export function getUnavailableCartItems(items, liveProductsBySlug) {
  return items.filter((item) => {
    if ((item.productType || "PHYSICAL") === "DIGITAL") return false;
    const liveProduct = liveProductsBySlug.get(item.slug);
    if (!liveProduct) return true;
    if (liveProduct.isPreorder) return false;

    if (item.variantId) {
      const liveVariant = (liveProduct.variants || []).find((variant) => variant.id === item.variantId);
      if (!liveVariant) return true;
      return liveVariant.stockQuantity <= 0;
    }

    return liveProduct.stockStatus === "Out of Stock";
  });
}
