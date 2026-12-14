import { AffiliateStatus, FulfilmentStatus, OrderAffiliateCommissionStatus, OrderStatus, PaymentMethod, PaymentStatus, Prisma, ProductStatus, ProductType, DeliveryMethod } from "@prisma/client";
import type { Product } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { calculateDeliveryFee, calculateGiftWrapFee } from "../utils/money.js";
import { generateOrderNumber } from "../utils/orderNumber.js";
import { GIFT_WRAP_FEE_PER_ITEM } from "../config/giftWrap.js";
import { lockerColumnsFor, type ValidatedOrderInput } from "../validators/order.validator.js";
import { LOCKER_CHOICE_MESSAGES, checkLockerChoice } from "../utils/lockerChoiceToken.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import { verifyReferralCapture, captureAgeInDays } from "../utils/referralAttributionToken.js";
import { getReferralProgrammeSettings } from "./referralProgrammeSettings.service.js";
import { getDeliveryRates } from "./deliverySettings.service.js";
import { isSelfReferral, type CheckoutIdentity } from "./referralAffiliate.service.js";
import { calculateReferralPricing, roundHalfUpToCents, type ReferralPricingResult } from "./referralPricing.service.js";
import { calculateProductCommissions, type AffiliateProductSettingSnapshot, type OrderItemForCommission } from "./affiliateProductCommission.service.js";
import { isActivePreorder, isActivePreorderDiscountEligible } from "./preorder.service.js";
import { getPreorderProgrammeSettings } from "./preorderProgrammeSettings.service.js";
import { hasActivePreorderDiscountRedemption, reservePreorderDiscount } from "./preorderDiscountRedemption.service.js";
import { resolveCouponForOrder, redeemCoupon } from "./coupon.service.js";
import { scheduleProductReviewRequestForDigitalOrder } from "./productReviewRequest.service.js";
import {
  CheckoutLifecycleError,
  createCheckoutToken,
  getCheckoutSettings,
  prepareForNewProvisionalCheckout,
  assertNoUnresolvedPayment,
  recordCheckoutEvent,
  triggerOpportunisticHousekeeping,
} from "./checkoutLifecycle.service.js";
import { CheckoutState } from "@prisma/client";

// A business-rule failure (product not found/inactive/out of stock,
// insufficient stock, etc.) — distinct from an unexpected error, so
// the controller can turn it into a clean 400 instead of a 500.
export class OrderError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "OrderError";
    this.statusCode = statusCode;
  }
}

interface VerifiedItem {
  productId: string;
  productName: string;
  productSlug: string;
  sku: string | null;
  quantity: number;
  unitPrice: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
  // Milestone 206.7: internal unit cost snapshot (variant cost, else
  // product cost, else null). Never affects any price the customer pays.
  unitCostPrice: Prisma.Decimal | null;
  // Version 7, Milestone 152: secure digital downloads — see this
  // file's own createOrder() comment on why these are snapshotted onto
  // OrderItem rather than looked up live at download time.
  productType: ProductType;
  digitalAssetId: string | null;
  // Version 7, Milestone 159: optional paid gift wrapping. isGiftWrapped
  // is the RE-DERIVED, authoritative value — never a straight copy of
  // whatever the client sent (see the eligibility check below).
  // giftWrapFeePerUnit is null (not 0) when not wrapped, so a line's
  // wrap state is never ambiguous from its fee alone.
  isGiftWrapped: boolean;
  giftMessage: string | null;
  giftWrapFeePerUnit: Prisma.Decimal | null;
  giftWrapLineTotal: Prisma.Decimal;
  // Milestone 181, Part B/M: re-derived from the live Product row at
  // the moment of purchase, never trusted from the request — see
  // preorder.service.ts's own isActivePreorder(). Snapshotted onto
  // OrderItem below so a later change to the product's own preorder
  // configuration never reinterprets this historical line.
  isActivePreorder: boolean;
  isPreorderDiscountEligible: boolean;
  preorderReleaseAt: Date | null;
  // Milestone 188: null for a simple (non-variable) product line —
  // every field below is null/undefined too in that case. See
  // OrderItem's own schema comment for why sku doubles as the variant
  // SKU snapshot rather than a second column.
  variantId: string | null;
  variantLabel: string | null;
  variantOptionsSnapshot: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  // Milestone 188A, Part P: immutable ISBN/GTIN snapshot — null unless
  // this line's variant genuinely had one set at the moment of
  // purchase. Never re-derived from the live variant later (see
  // OrderItem's own schema comment).
  variantIsbnSnapshot: string | null;
  variantGtinSnapshot: string | null;
}

// Version 7, Milestone 159: a distinct order LINE is a product plus its
// gift-wrap configuration — a wrapped and unwrapped copy of the same
// product, or two wrapped copies with different messages, must price
// and store separately, mirroring the frontend cart's own line-identity
// rule (src/js/cart.js's lineId). Only exact duplicates (same product,
// same wrap state, same message) merge, same as the old plain-slug
// behaviour did for everything before this milestone. Milestone 188:
// variantId is now part of that identity too — two different variants
// of the same product (or a variant vs. the base product) must never
// merge into one line, matching cart.js's own extended lineId.
interface LineGroup {
  productSlug: string;
  variantId: string | null;
  quantity: number;
  giftWrap: boolean;
  giftMessage: string | null;
}

function groupItemsByLine(items: ValidatedOrderInput["items"]): Map<string, LineGroup> {
  const groups = new Map<string, LineGroup>();
  for (const item of items) {
    const key = `${item.productSlug}::${item.variantId ?? "base"}::${item.giftWrap ? `wrap::${item.giftMessage ?? ""}` : "plain"}`;
    const existing = groups.get(key);
    if (existing) {
      existing.quantity += item.quantity;
    } else {
      groups.set(key, {
        productSlug: item.productSlug,
        variantId: item.variantId,
        quantity: item.quantity,
        giftWrap: item.giftWrap,
        giftMessage: item.giftMessage,
      });
    }
  }
  return groups;
}

// Milestone 188: "Pack Size: 20 Colours" — joins every option group in
// the variant's own optionValues (already validated, at save time by
// adminProductVariant.service.ts, to only ever contain the product's
// defined groups/values). Order matters for readability, so this walks
// the product's variantOptions (its defined group order) rather than
// Object.keys(optionValues), which has no guaranteed order.
function buildVariantLabel(optionValues: Record<string, string>, groupOrder: { name: string }[]): string {
  return groupOrder
    .filter((group) => group.name in optionValues)
    .map((group) => `${group.name}: ${optionValues[group.name]}`)
    .join(", ");
}

// Looks up and re-prices every requested item from the database —
// nothing about price ever comes from the request body, including
// whether gift wrapping is even allowed for it: isGiftWrapped is only
// ever true here when the request asked for it AND the real product's
// own productType is PHYSICAL, regardless of what the request claims.
// Duplicate (productSlug + variant + gift-wrap-configuration) entries
// are merged (summed quantity) before the stock check; the STOCK check
// itself still totals every gift-wrap configuration of the same
// product+variant together (they draw from the same inventory pool),
// even though they end up as separate order lines below.
//
// Milestone 188: a variable product (hasVariants=true) can only ever be
// bought AS a specific variant — never as the bare product — and a
// variant's price/stock/sku come from ITS OWN ProductVariant row, never
// the parent Product's, which for a variable product no longer
// represents anything purchasable on its own. A requested variantId is
// re-verified to actually belong to the resolved product (rejecting a
// variant id copy-pasted from a different product's page) and to
// currently be active (rejecting a variant the admin has since
// deactivated) — exactly the same "never trust the client, re-derive
// from the database" discipline this function already applies to price.
async function verifyItems(items: ValidatedOrderInput["items"]): Promise<VerifiedItem[]> {
  const totalQuantityByStockKey = new Map<string, number>();
  for (const item of items) {
    const stockKey = `${item.productSlug}::${item.variantId ?? "base"}`;
    totalQuantityByStockKey.set(stockKey, (totalQuantityByStockKey.get(stockKey) ?? 0) + item.quantity);
  }

  const lineGroups = groupItemsByLine(items);
  const productCache = new Map<string, Product & { digitalAsset: { id: string; isActive: boolean } | null }>();
  const variantCache = new Map<string, { id: string; productId: string; optionValues: Prisma.JsonValue; sku: string | null; price: Prisma.Decimal; costPrice: Prisma.Decimal | null; stockQuantity: number; isActive: boolean; isbn: string | null; gtin: string | null }>();
  const verified: VerifiedItem[] = [];

  for (const [, group] of lineGroups) {
    const stockKey = `${group.productSlug}::${group.variantId ?? "base"}`;
    const totalQuantityForStockKey = totalQuantityByStockKey.get(stockKey) ?? group.quantity;
    if (totalQuantityForStockKey > 99) {
      throw new OrderError(`Total quantity for "${group.productSlug}" cannot exceed 99.`);
    }

    let product = productCache.get(group.productSlug);
    if (!product) {
      const found = await prisma.product.findUnique({
        where: { slug: group.productSlug },
        include: { digitalAsset: { select: { id: true, isActive: true } } },
      });
      if (!found) {
        throw new OrderError(`Product not found: ${group.productSlug}`);
      }
      product = found;
      productCache.set(group.productSlug, product);
    }

    if (product.status !== ProductStatus.ACTIVE) {
      throw new OrderError(`Product is not currently available: ${product.name}`);
    }

    if (product.hasVariants && !group.variantId) {
      throw new OrderError(`Please select options for: ${product.name}`);
    }
    if (!product.hasVariants && group.variantId) {
      throw new OrderError(`Product does not have variations: ${product.name}`);
    }

    let variant: { id: string; productId: string; optionValues: Prisma.JsonValue; sku: string | null; price: Prisma.Decimal; costPrice: Prisma.Decimal | null; stockQuantity: number; isActive: boolean; isbn: string | null; gtin: string | null } | null = null;
    if (group.variantId) {
      variant = variantCache.get(group.variantId) ?? null;
      if (!variant) {
        const found = await prisma.productVariant.findUnique({ where: { id: group.variantId } });
        if (!found) {
          throw new OrderError(`Product option not found for: ${product.name}`);
        }
        variant = found;
        variantCache.set(group.variantId, variant);
      }
      if (variant.productId !== product.id) {
        throw new OrderError(`Product option does not belong to: ${product.name}`);
      }
      if (!variant.isActive) {
        throw new OrderError(`The selected option is no longer available: ${product.name}`);
      }
    }

    // Version 7, Milestone 152: a DIGITAL product has no physical
    // inventory — stock checks/decrements are meaningless for it and
    // are skipped entirely, same as they've never applied to anything
    // but stockQuantity in this codebase. A digital product must still
    // have an active file attached to be purchasable — the same
    // guarantee adminProduct.service.ts's own validation already
    // enforces before it can ever become ACTIVE, re-checked here too
    // since a product's file could in principle be removed after
    // activation (defensive, not expected in normal admin use).
    // Milestone 181: re-derived from this same already-fetched Product
    // row (its full scalar set, including the new preorder fields,
    // comes back from the findUnique above with no extra query) — never
    // from anything the client claims. `now` is read once per verified
    // item rather than once per whole call so a very slow request that
    // straddles a preorder boundary is judged consistently line by
    // line; in practice this always resolves within the same instant.
    // Milestone 188, Part T: a variant inherits its parent's preorder
    // configuration entirely unchanged — isActivePreorder/eligibility is
    // always derived from `product`, never from anything on the variant
    // itself (ProductVariant has no preorder fields of its own).
    const preorderNow = new Date();
    const activePreorder = isActivePreorder(product, product.status, preorderNow);
    const preorderDiscountEligible = isActivePreorderDiscountEligible(product, product.status, preorderNow);

    // Milestone 181, Part J: an explicitly admin-enabled active preorder
    // bypasses the ordinary stock gate entirely — real inventory for a
    // preorder Product is pre-production stock, not fulfilment-ready
    // stock, so zero (or insufficient) stockQuantity never blocks a
    // preorder purchase. This is never true for a Product that simply
    // happens to be out of stock without preorder explicitly enabled —
    // isActivePreorder() already requires isPreorderEnabled=true plus a
    // currently-open configured window, never inferred from stock alone.
    const availableStock = variant ? variant.stockQuantity : product.stockQuantity;
    if (product.productType === ProductType.DIGITAL) {
      if (!product.digitalAsset || !product.digitalAsset.isActive || !product.downloadEnabled) {
        throw new OrderError(`This digital product is not currently available for download: ${product.name}`);
      }
    } else if (!activePreorder) {
      if (availableStock <= 0) {
        throw new OrderError(`Product is out of stock: ${product.name}`);
      }

      if (totalQuantityForStockKey > availableStock) {
        throw new OrderError(`Only ${availableStock} of "${product.name}" left in stock (requested ${totalQuantityForStockKey}).`);
      }
    }

    // Version 7, Milestone 159: the authoritative eligibility check —
    // a request claiming giftWrap:true for a DIGITAL product is simply
    // ignored, not an error, matching this validator layer's existing
    // "unknown/invalid extra data is dropped, not fatal" discipline.
    // giftWrapFeePerUnit is snapshotted from the one config constant
    // (config/giftWrap.ts) at the moment of purchase.
    const isGiftWrapped = group.giftWrap && product.productType === ProductType.PHYSICAL;
    const giftMessage = isGiftWrapped ? group.giftMessage : null;
    const giftWrapFeePerUnit = isGiftWrapped ? new Prisma.Decimal(GIFT_WRAP_FEE_PER_ITEM) : null;

    // Milestone 188, Part K/AB: a variant's own price/sku always win
    // over the parent product's when a variant is selected — the
    // parent's price/sku are meaningless for a variable product once it
    // has variants. sku falls back to the parent's only when the
    // variant itself has none set, so the order still carries a SKU on
    // file either way.
    const unitPrice = variant ? variant.price : product.price;
    const sku = variant ? (variant.sku ?? product.sku) : product.sku;
    const variantGroups = (product.variantOptions as unknown as { name: string; values: string[] }[] | null) ?? [];
    const variantOptionValues = variant ? ((variant.optionValues as unknown as Record<string, string>) ?? {}) : null;

    verified.push({
      productId: product.id,
      productName: product.name,
      productSlug: product.slug,
      sku,
      quantity: group.quantity,
      unitPrice,
      lineTotal: unitPrice.times(group.quantity),
      unitCostPrice: (variant ? variant.costPrice : null) ?? product.costPrice ?? null,
      productType: product.productType,
      digitalAssetId: product.productType === ProductType.DIGITAL ? product.digitalAsset!.id : null,
      isGiftWrapped,
      giftMessage,
      giftWrapFeePerUnit,
      giftWrapLineTotal: calculateGiftWrapFee(group.quantity, isGiftWrapped),
      isActivePreorder: activePreorder,
      isPreorderDiscountEligible: preorderDiscountEligible,
      preorderReleaseAt: activePreorder ? product.preorderReleaseAt : null,
      variantId: variant ? variant.id : null,
      variantLabel: variantOptionValues ? buildVariantLabel(variantOptionValues, variantGroups) : null,
      variantOptionsSnapshot: variantOptionValues ? (variantOptionValues as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
      variantIsbnSnapshot: variant?.isbn ?? null,
      variantGtinSnapshot: variant?.gtin ?? null,
    });
  }

  return verified;
}

const orderInclude = {
  items: true,
  payment: true,
  shipping: true,
  // Milestone 197: the immutable coupon-redemption snapshot for this
  // order, if any — see CouponRedemption's own schema comment.
  couponRedemption: true,
} satisfies Prisma.OrderInclude;

type OrderWithRelations = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

export interface OrderItemOutput {
  productSlug: string;
  productName: string;
  sku: string | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  // Version 7, Milestone 152: secure digital downloads — lets callers
  // (order.controller.ts's email mapping, the frontend cart/checkout
  // messaging) know without a second lookup whether this line is a
  // digital download or a physical item.
  productType: ProductType;
  // Version 7, Milestone 159: optional paid gift wrapping. giftWrapFee
  // is this LINE's total (per-unit fee x quantity), a display
  // convenience so callers never need to multiply themselves.
  isGiftWrapped: boolean;
  giftMessage: string | null;
  giftWrapFee: number;
  // Milestone 181, Part M: immutable snapshot, never re-derived from
  // today's Product configuration — see OrderItem's own schema comment.
  isPreorder: boolean;
  preorderReleaseAt: Date | null;
  preorderDiscountRate: number | null;
  preorderDiscountAmount: number | null;
  // Milestone 188, Part AB/AC: the immutable variant snapshot — null
  // for every line that was never a variant purchase (a simple product,
  // or any order placed before variations existed). Every caller that
  // renders order items (confirmation, account history, admin orders,
  // emails) shows variantLabel next to productName whenever it's set.
  variantId: string | null;
  variantLabel: string | null;
  variantOptionsSnapshot: Record<string, string> | null;
  // Milestone 188A, Part Q: shown on the admin order detail page so
  // fulfilment staff can confirm/pack the correct language edition —
  // deliberately never shown on any customer-facing surface (Part S:
  // "ISBN may be omitted from customer email unless currently useful").
  variantIsbnSnapshot: string | null;
  variantGtinSnapshot: string | null;
}

export interface OrderOutput {
  orderNumber: string;
  createdAt: Date;
  customer: { firstName: string; lastName: string; email: string; phone: string };
  // Version 7, Milestone 168C: which of the three owner-approved
  // fulfilment methods was chosen, and its resulting fee.
  deliveryMethod: DeliveryMethod;
  // Null only for COLLECTION orders — see collectionCity below.
  deliveryAddress: {
    streetAddress: string;
    suburb: string;
    city: string;
    province: string;
    postalCode: string;
    country: string;
    deliveryNotes: string | null;
  } | null;
  // Only set for COLLECTION orders — "Pretoria" or "Thohoyandou".
  collectionCity: string | null;
  // Milestone 206: the customer's chosen locker (name/address only).
  locker: { name: string; address: string | null } | null;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  fulfilmentStatus: FulfilmentStatus;
  paymentMethod: PaymentMethod;
  items: OrderItemOutput[];
  subtotal: number;
  // Version 7, Milestone 159: sum of every wrapped line's own
  // giftWrapFee — see OrderItemOutput above.
  giftWrapTotal: number;
  deliveryFee: number;
  discountTotal: number;
  total: number;
  payment: {
    method: PaymentMethod;
    status: PaymentStatus;
    amount: number;
    provider: string | null;
    paidAt: Date | null;
  } | null;
  shipping: {
    status: FulfilmentStatus;
    courierName: string | null;
    trackingNumber: string | null;
    trackingUrl: string | null;
    estimatedDelivery: Date | null;
    shippedAt: Date | null;
    deliveredAt: Date | null;
  } | null;
  // Milestone 181, Part K/M: order-level preorder facts, derived once
  // at creation time from the immutable OrderItem snapshots — see
  // Order's own schema comment. latestPreorderReleaseAt is the Part K
  // "ship together" fulfilment-hold date (the LATEST of every preorder
  // line's own release date), null whenever containsPreorder is false.
  containsPreorder: boolean;
  latestPreorderReleaseAt: Date | null;
  // Milestone 181, Part L: whether the first-registered-customer
  // preorder discount was actually applied to this order — reflects
  // what genuinely happened at order-creation time (Part L's own "do
  // not display the offer as applied if backend has not confirmed
  // qualification"), never a live re-check of today's customer state.
  preorderDiscountApplied: boolean;
  preorderDiscountTotal: number;
  // Milestone 197, Part 11: the immutable coupon snapshot for this order
  // — null/0 for every order with no coupon applied, including every
  // order placed before this milestone existed. Never re-derived from
  // the coupon's current (possibly since-changed) configuration.
  couponCode: string | null;
  couponDiscountTotal: number;
  // Milestone 197.1: same immutable-snapshot discipline as the two
  // fields above — whether THIS order's coupon redemption (if any)
  // actually granted free delivery, never re-derived from the coupon's
  // current configuration.
  couponFreeDelivery: boolean;
  // Version 7, Milestone 157: order composition, derived from `items`
  // on every response — lets every caller (order-confirmation,
  // account order detail, Track Order, admin order detail) branch on
  // "does this order need a courier at all" without re-deriving the
  // same `items.some(...)` logic in five different places. Never
  // exposes anything about the digital asset itself (see
  // OrderItemOutput above — only productType, never digitalAssetId or
  // any storage field).
  hasPhysicalItems: boolean;
  hasDigitalItems: boolean;
  isDigitalOnly: boolean;
}

// Built field-by-field, not via spreading the Prisma row — no internal
// IDs (order/customer/product/payment/shipping IDs) and no costPrice
// ever reach this shape, matching the Product API's convention from
// Milestone 12.
function toOrderOutput(order: OrderWithRelations): OrderOutput {
  const hasPhysicalItems = order.items.some((item) => item.productType === ProductType.PHYSICAL);
  const hasDigitalItems = order.items.some((item) => item.productType === ProductType.DIGITAL);

  return {
    orderNumber: order.orderNumber,
    createdAt: order.createdAt,
    customer: {
      firstName: order.customerFirstName,
      lastName: order.customerLastName,
      email: order.customerEmail,
      phone: order.customerPhone,
    },
    deliveryMethod: order.deliveryMethod,
    deliveryAddress:
      order.deliveryMethod === DeliveryMethod.COLLECTION
        ? null
        : {
            streetAddress: order.deliveryStreetAddress ?? "",
            suburb: order.deliverySuburb ?? "",
            city: order.deliveryCity ?? "",
            province: order.deliveryProvince ?? "",
            postalCode: order.deliveryPostalCode ?? "",
            country: order.deliveryCountry,
            deliveryNotes: order.deliveryNotes,
          },
    collectionCity: order.collectionCity,
    locker: order.lockerPickupPointName ? { name: order.lockerPickupPointName, address: order.lockerPickupPointAddress } : null,
    status: order.status,
    paymentStatus: order.paymentStatus,
    fulfilmentStatus: order.fulfilmentStatus,
    paymentMethod: order.paymentMethod,
    items: order.items.map((item) => ({
      productSlug: item.productSlug,
      productName: item.productName,
      sku: item.sku,
      quantity: item.quantity,
      unitPrice: item.unitPrice.toNumber(),
      lineTotal: item.lineTotal.toNumber(),
      productType: item.productType,
      isGiftWrapped: item.isGiftWrapped,
      giftMessage: item.giftMessage,
      giftWrapFee: item.giftWrapFeePerUnit ? item.giftWrapFeePerUnit.times(item.quantity).toNumber() : 0,
      isPreorder: item.isPreorderAtPurchase,
      preorderReleaseAt: item.preorderReleaseAtSnapshot,
      preorderDiscountRate: item.preorderDiscountRateApplied ? item.preorderDiscountRateApplied.toNumber() : null,
      preorderDiscountAmount: item.preorderDiscountAmountApplied ? item.preorderDiscountAmountApplied.toNumber() : null,
      variantId: item.variantId,
      variantLabel: item.variantLabel,
      variantOptionsSnapshot: (item.variantOptionsSnapshot as unknown as Record<string, string> | null) ?? null,
      variantIsbnSnapshot: item.variantIsbnSnapshot,
      variantGtinSnapshot: item.variantGtinSnapshot,
    })),
    subtotal: order.subtotal.toNumber(),
    giftWrapTotal: order.giftWrapTotal.toNumber(),
    deliveryFee: order.deliveryFee.toNumber(),
    discountTotal: order.discountTotal.toNumber(),
    total: order.total.toNumber(),
    containsPreorder: order.containsPreorder,
    latestPreorderReleaseAt: order.latestPreorderReleaseAt,
    preorderDiscountApplied: order.items.some((item) => item.preorderDiscountAmountApplied !== null),
    preorderDiscountTotal: order.items.reduce((sum, item) => sum + (item.preorderDiscountAmountApplied?.toNumber() ?? 0), 0),
    couponCode: order.couponRedemption?.codeSnapshot ?? null,
    couponDiscountTotal: order.couponRedemption?.discountAmountSnapshot.toNumber() ?? 0,
    couponFreeDelivery: order.couponRedemption?.freeDeliverySnapshot ?? false,
    payment: order.payment
      ? {
          method: order.payment.method,
          status: order.payment.status,
          amount: order.payment.amount.toNumber(),
          provider: order.payment.provider,
          paidAt: order.payment.paidAt,
        }
      : null,
    shipping: order.shipping
      ? {
          status: order.shipping.status,
          courierName: order.shipping.courierName,
          trackingNumber: order.shipping.trackingNumber,
          trackingUrl: order.shipping.trackingUrl,
          estimatedDelivery: order.shipping.estimatedDelivery,
          shippedAt: order.shipping.shippedAt,
          deliveredAt: order.shipping.deliveredAt,
        }
      : null,
    hasPhysicalItems,
    hasDigitalItems,
    isDigitalOnly: hasDigitalItems && !hasPhysicalItems,
  };
}

interface ResolvedReferral {
  affiliateId: string;
  affiliateNameSnapshot: string;
  affiliateReferralCodeSnapshot: string;
  isSelfReferral: boolean;
  pricing: ReferralPricingResult;
}

// Version 7, Milestone 172B.4: resolves input.referralAttribution (if
// any) into real discount/commission figures, entirely re-derived
// server-side — nothing here ever trusts a rate, amount, affiliate id
// or eligibility flag the client sent. The client only ever sends the
// referral CODE, wrapped in a token this backend itself signed at
// capture time (see order.validator.ts, referralCapture.service.ts,
// utils/referralAttributionToken.ts).
//
// Returns null for ANY reason the referral doesn't apply — missing,
// tampered/forged signature, expired attribution window, programme
// inactive, unknown code, or an affiliate that isn't ACTIVE. Every one
// of these is a silent "no referral" outcome, never an order-blocking
// error: a referral problem must never stop a legitimate customer order
// (the approved V1 rule — see this milestone's own audit).
//
// Deliberately runs BEFORE the transaction below, not inside it: it
// only reads (AffiliateProgrammeSettings, Affiliate), so it needs none
// of the atomicity the stock decrement requires. An admin changing
// programme settings or suspending the affiliate in the instant between
// this read and the transaction committing is the same ordinary
// "settings can change at any moment" race every other read in this
// codebase already accepts — it can only ever affect whether a discount/
// commission is granted, never stock correctness or order integrity.
async function resolveReferralForOrder(
  referralAttribution: ValidatedOrderInput["referralAttribution"],
  checkoutIdentity: CheckoutIdentity,
  qualifyingProductSubtotal: Prisma.Decimal
): Promise<ResolvedReferral | null> {
  if (!referralAttribution) return null;

  const verified = verifyReferralCapture(referralAttribution);
  if (!verified) return null;

  const settings = await getReferralProgrammeSettings();
  if (!settings.isProgrammeActive) return null;
  if (captureAgeInDays(verified.capturedAt) > settings.attributionWindowDays) return null;

  const affiliate = await prisma.affiliate.findUnique({ where: { referralCode: verified.code } });
  if (!affiliate || affiliate.status !== AffiliateStatus.ACTIVE) return null;

  const isSelf = isSelfReferral({ customerId: affiliate.customerId, email: affiliate.email }, checkoutIdentity);

  const pricing = calculateReferralPricing(
    qualifyingProductSubtotal,
    { discountRateOverride: affiliate.discountRateOverride, commissionRateOverride: affiliate.commissionRateOverride },
    {
      defaultReferralDiscountRate: new Prisma.Decimal(settings.defaultReferralDiscountRate),
      defaultCommissionRate: new Prisma.Decimal(settings.defaultCommissionRate),
    },
    isSelf
  );

  return {
    affiliateId: affiliate.id,
    affiliateNameSnapshot: affiliate.name,
    affiliateReferralCodeSnapshot: affiliate.referralCode,
    isSelfReferral: isSelf,
    pricing,
  };
}

export interface ResolvedPreorderDiscount {
  discountPercent: Prisma.Decimal;
  // Keyed by the SAME index verifiedItems is iterated at elsewhere in
  // this function — a plain array-index map is safe here because
  // verifiedItems is never reordered/filtered between this call and the
  // order-creation transaction below.
  perLineDiscountAmount: Map<number, Prisma.Decimal>;
  totalDiscountAmount: Prisma.Decimal;
}

// Milestone 181, Part E/F: decides whether THIS order receives the
// first-registered-customer preorder discount, and exactly how much
// each eligible line gets. Guests never qualify (Part G: "does NOT
// receive the 10% first registered customer preorder discount") —
// checked via the exact same already-verified `customerId` parameter
// createOrder() itself receives, never a client-claimed flag. Returns
// null whenever the order doesn't qualify at all, so the caller can
// treat "null" and "no discount" as the same thing throughout.
//
// This is a best-effort, PRE-transaction read (matching
// resolveReferralForOrder()'s own documented "settings/eligibility can
// change between this read and the transaction committing" acceptance)
// — it decides what figures get baked into the order about to be
// created. The actual concurrency guarantee against two simultaneous
// qualifying checkouts from the same customer is
// preorderDiscountRedemption.service.ts's reservePreorderDiscount(),
// called inside the transaction once the order row exists, backed by a
// database-level partial unique index.
async function resolvePreorderDiscountForOrder(customerId: string | null, verifiedItems: VerifiedItem[]): Promise<ResolvedPreorderDiscount | null> {
  if (!customerId) return null;

  const eligibleIndexes = verifiedItems.reduce<number[]>((indexes, item, index) => {
    if (item.isPreorderDiscountEligible) indexes.push(index);
    return indexes;
  }, []);
  if (eligibleIndexes.length === 0) return null;

  const settings = await getPreorderProgrammeSettings();
  if (!settings.firstRegisteredPreorderDiscountEnabled) return null;

  const alreadyHasActiveRedemption = await hasActivePreorderDiscountRedemption(prisma, customerId);
  if (alreadyHasActiveRedemption) return null;

  // Milestone 181A, owner rule change: the 10% only applies once the
  // SUM of this order's own eligible preorder lines (never gift wrap,
  // delivery, ordinary lines, or ineligible preorder lines — each
  // line's own `lineTotal` already excludes gift wrap, same as every
  // other discount in this file) reaches the configured programme-
  // level minimum. This is a single order-wide total, never applied
  // per-Product. Below it, this returns null exactly like every other
  // disqualifying condition above — createOrder() only ever reserves
  // the one-time benefit when this function returns non-null (see its
  // own call site below), so a below-minimum order never reserves or
  // consumes it: the customer must still be able to use the benefit
  // later on a genuinely qualifying order (Part D).
  const eligibleSubtotal = eligibleIndexes.reduce((sum, index) => sum.plus(verifiedItems[index]!.lineTotal), new Prisma.Decimal(0));
  if (eligibleSubtotal.lessThan(new Prisma.Decimal(settings.minimumEligiblePreorderSubtotal))) return null;

  const discountPercent = new Prisma.Decimal(settings.firstRegisteredPreorderDiscountPercent);
  const perLineDiscountAmount = new Map<number, Prisma.Decimal>();
  let totalDiscountAmount = new Prisma.Decimal(0);

  // Part E "MULTIPLE PREORDER PRODUCTS": every eligible line in this
  // one order receives the benefit, each computed on its own lineTotal
  // (never on gift wrap or delivery — verifiedItems' own lineTotal
  // already excludes both, same as every other discount in this file).
  for (const index of eligibleIndexes) {
    const lineDiscount = roundHalfUpToCents(verifiedItems[index]!.lineTotal.times(discountPercent).dividedBy(100));
    perLineDiscountAmount.set(index, lineDiscount);
    totalDiscountAmount = totalDiscountAmount.plus(lineDiscount);
  }

  return { discountPercent, perLineDiscountAmount, totalDiscountAmount };
}

export interface PreorderDiscountPreviewItem {
  productSlug: string;
  quantity: number;
}

export interface PreorderDiscountPreviewResult {
  qualifies: boolean;
  discountPercent: number;
  discountAmount: number;
  // Milestone 181, Part L: "Non-Qualifying Registered Customer... do
  // not show misleading '10% will be applied' — use normal preorder
  // messaging only." This distinguishes "no eligible preorder items in
  // the cart at all" (alreadyUsed: false, nothing preorder-related to
  // say) from "would otherwise qualify, but the benefit is already
  // used" (alreadyUsed: true) — the frontend needs to tell these apart
  // to show the right message in each case.
  alreadyUsed: boolean;
  // Milestone 181A: the real, backend-computed sum of the cart's own
  // eligible preorder lines (0 when there are none) and the currently
  // configured minimum — lets the frontend render "Add R80 more..."
  // dynamically, entirely backend-authoritative (Part C: never trust a
  // frontend-computed cart value for qualification), without a second
  // round trip to read the programme settings separately.
  eligibleSubtotal: number;
  minimumEligibleSubtotal: number;
}

// Milestone 181, Part L: a non-binding PREVIEW of the first-registered-
// customer preorder discount, shown on the cart/checkout order summary
// before submission — same discipline as this codebase's existing
// referral discount preview (referralCapture.service.ts's
// previewReferral(), surfaced to the frontend via
// checkoutPage.js's getReferralDiscountPreview()): the REAL, binding
// amount is only ever decided at actual order-creation time
// (resolvePreorderDiscountForOrder() above, called from inside
// createOrder()), re-derived from scratch there. This function is read-
// only — it never reserves anything, so calling it repeatedly (e.g. on
// every cart page render) is always safe.
export async function previewPreorderDiscount(customerId: string | null, items: PreorderDiscountPreviewItem[]): Promise<PreorderDiscountPreviewResult> {
  const settings = await getPreorderProgrammeSettings();
  const discountPercentNumber = settings.firstRegisteredPreorderDiscountPercent;
  const minimumEligibleSubtotal = settings.minimumEligiblePreorderSubtotal;
  const notQualifying: PreorderDiscountPreviewResult = {
    qualifies: false,
    discountPercent: discountPercentNumber,
    discountAmount: 0,
    alreadyUsed: false,
    eligibleSubtotal: 0,
    minimumEligibleSubtotal,
  };

  if (!customerId || !settings.firstRegisteredPreorderDiscountEnabled) return notQualifying;

  const now = new Date();
  let eligibleLineTotal = new Prisma.Decimal(0);
  for (const item of items) {
    if (!item.productSlug || !Number.isFinite(item.quantity) || item.quantity <= 0) continue;
    const product = await prisma.product.findUnique({ where: { slug: item.productSlug } });
    if (!product) continue;
    if (!isActivePreorderDiscountEligible(product, product.status, now)) continue;
    eligibleLineTotal = eligibleLineTotal.plus(product.price.times(item.quantity));
  }

  if (eligibleLineTotal.isZero()) return notQualifying;

  const notQualifyingWithSubtotal = { ...notQualifying, eligibleSubtotal: eligibleLineTotal.toNumber() };

  // Milestone 181A: "already used" is checked BEFORE the minimum, so a
  // customer who has genuinely already used the benefit always sees
  // that message — never a misleading "add R80 more" that implies
  // spending more would still unlock a discount they can no longer
  // receive at all.
  const alreadyHasActiveRedemption = await hasActivePreorderDiscountRedemption(prisma, customerId);
  if (alreadyHasActiveRedemption) return { ...notQualifyingWithSubtotal, alreadyUsed: true };

  if (eligibleLineTotal.lessThan(new Prisma.Decimal(minimumEligibleSubtotal))) return notQualifyingWithSubtotal;

  const discountAmount = roundHalfUpToCents(eligibleLineTotal.times(discountPercentNumber).dividedBy(100));
  return {
    qualifies: true,
    discountPercent: discountPercentNumber,
    discountAmount: discountAmount.toNumber(),
    alreadyUsed: false,
    eligibleSubtotal: eligibleLineTotal.toNumber(),
    minimumEligibleSubtotal,
  };
}

// Orders are created as PENDING (not CONFIRMED): paymentStatus also
// starts PENDING, since no real payment has actually been confirmed
// yet — for BANK_TRANSFER/CASH_ON_DELIVERY there's nothing to
// automatically confirm at this point. A staff member (or, once real
// PayFast integration exists, a payment webhook) is what should move
// an order to CONFIRMED.
//
// Version 7, Milestone 129: `customerId` is deliberately a separate
// parameter, never part of `ValidatedOrderInput` — it comes from the
// verified session (req.customerUser.id via optionalCustomerAuth),
// never from anything the client's request body claims, the same
// "never trust the body for identity" discipline order.validator.ts
// already applies to price/total. Defaults to null for guest checkout
// — customerFirstName/customerLastName/customerEmail/customerPhone
// below are unchanged either way; they're always the snapshot the
// customer actually typed at checkout, not derived from the account.
//
// Version 7, Milestone 168C: the old Milestone 131/152B registered-only
// free-delivery gate was removed — the three-method model applied the
// same R600 threshold to every customer.
//
// Version 7, Milestone 180, Part A: a registered-customer distinction
// is reintroduced, at a new R500 threshold — `isRegisteredCustomer`
// below is derived from this exact same already-verified `customerId`
// parameter (`customerId !== null`), never from anything else. This is
// the ONLY thing Milestone 180 changes about delivery-fee calculation;
// everything else about this function (physical-only subtotal, gift
// wrap/digital exclusion, discount-after-delivery ordering) is
// unchanged.
// Milestone 206.9: a locker order may only save a locker that came from
// this site's own locker search (signed there; hidden and offline lockers
// are never listed). With the checkout picker on, a locker order must name
// one. Checked before anything is written.
export function assertLockerChoice(input: Pick<ValidatedOrderInput, "deliveryMethod" | "lockerPickupPoint">, pickerOn: boolean, now: number = Date.now()): void {
  if (input.deliveryMethod !== "COURIER_LOCKER") return;
  const point = input.lockerPickupPoint;
  if (!point) {
    if (pickerOn) throw new OrderError(LOCKER_CHOICE_MESSAGES.missing);
    return;
  }
  const result = checkLockerChoice(point, point.token, now);
  if (result !== "ok") throw new OrderError(LOCKER_CHOICE_MESSAGES[result]);
}

// Milestone 207: present only on a provisional PayFast checkout. The raw
// token is returned once, to the customer's own browser, and never stored.
export interface ProvisionalCheckoutOutput {
  token: string;
  reservationExpiresAt: string;
}

export async function createOrder(input: ValidatedOrderInput, customerId: string | null = null): Promise<OrderOutput & { provisionalCheckout?: ProvisionalCheckoutOutput }> {
  assertLockerChoice(input, courierGuyConfig.enabled && courierGuyConfig.lockerPickerEnabled && Boolean(courierGuyConfig.apiKey));

  // Milestone 207: with provisional checkout switched on in Admin, a PayFast
  // order is a provisional payment record until a verified ITN confirms it.
  // Any earlier provisional checkout by the same customer is released first
  // (so its stock and single-use coupon are free again), unless its payment
  // is still uncertain, in which case this checkout is refused.
  const checkoutSettings = input.paymentMethod === PaymentMethod.PAYFAST ? await getCheckoutSettings() : null;
  const provisionalRequested = Boolean(checkoutSettings?.provisionalCheckoutEnabled);
  if (provisionalRequested) {
    triggerOpportunisticHousekeeping();
    try {
      await prepareForNewProvisionalCheckout(input.customer.email);
    } catch (error) {
      if (error instanceof CheckoutLifecycleError) throw new OrderError(error.message, error.statusCode);
      throw error;
    }
  }

  const verifiedItems = await verifyItems(input.items);

  const subtotal = verifiedItems.reduce((sum, item) => sum.plus(item.lineTotal), new Prisma.Decimal(0));
  // Version 7, Milestone 159: sum of every line's own giftWrapLineTotal
  // (already 0 for an unwrapped/ineligible line — see verifyItems()).
  const giftWrapTotal = verifiedItems.reduce((sum, item) => sum.plus(item.giftWrapLineTotal), new Prisma.Decimal(0));
  // Version 7, Milestone 152B: a digital-only order (every item
  // DIGITAL, none PHYSICAL) has nothing to deliver, so it's never
  // charged a delivery fee regardless of subtotal or method — see
  // utils/money.ts's own comment.
  const hasPhysicalItems = verifiedItems.some((item) => item.productType === ProductType.PHYSICAL);
  // Version 7, Milestone 168C: the R600 free-delivery threshold must be
  // judged against PHYSICAL products only — a digital item's price must
  // never help a physical delivery qualify for free shipping, and gift
  // wrapping/delivery fees themselves are already excluded by only
  // ever summing verifiedItems' own lineTotal (never giftWrapLineTotal
  // or a fee). This deliberately differs from the pre-168C behaviour,
  // which used the whole-order subtotal (including any digital items).
  const physicalSubtotal = verifiedItems
    .filter((item) => item.productType === ProductType.PHYSICAL)
    .reduce((sum, item) => sum.plus(item.lineTotal), new Prisma.Decimal(0));
  // Milestone 205: the registered-customer R500/guest R600 split from
  // Milestone 180 was removed — one admin-configured threshold applies
  // to every customer now (see deliverySettings.service.ts). isRegisteredCustomer
  // is still passed through for API compatibility, but no longer
  // changes the outcome.
  const isRegisteredCustomer = customerId !== null;
  const deliveryRates = await getDeliveryRates();
  // Milestone 181, Part I: this reads `physicalSubtotal` exactly as
  // computed above — the ORIGINAL, pre-any-discount physical subtotal.
  // The free-delivery threshold is completely unaffected by whether a
  // preorder discount later applies to any line; nothing below this
  // point ever changes `deliveryFee` again.
  const deliveryFee = calculateDeliveryFee(input.deliveryMethod, physicalSubtotal, hasPhysicalItems, isRegisteredCustomer, deliveryRates);

  // Milestone 181, Part B/M: order-level preorder facts, independent of
  // discount eligibility — a guest browsing a preorder item still needs
  // the ship-together fulfilment hold (Part K/R) even though only a
  // registered customer can ever receive the discount.
  const preorderItems = verifiedItems.filter((item) => item.isActivePreorder);
  const containsPreorder = preorderItems.length > 0;
  const latestPreorderReleaseAt =
    containsPreorder ? preorderItems.reduce<Date | null>((latest, item) => (!latest || (item.preorderReleaseAt && item.preorderReleaseAt > latest) ? item.preorderReleaseAt : latest), null) : null;

  // Milestone 181, Part H: resolved BEFORE the referral discount below,
  // since a preorder-discounted line must be excluded from the
  // referral-eligible subtotal — the customer gets the BETTER of the
  // two discounts on any one line, never both stacked (brief: "Do not
  // apply 15%").
  const preorderDiscount = await resolvePreorderDiscountForOrder(customerId, verifiedItems);

  // Milestone 181, Part H: every line the preorder discount already
  // covers is removed from the subtotal the referral calculation sees
  // — calculateReferralPricing() itself is completely unchanged (still
  // one pure whole-subtotal-percentage function), it's just handed a
  // smaller subtotal now. A line with neither preorder nor referral
  // still counts fully; a line with only a referral (no preorder) is
  // unaffected either way.
  const referralEligibleSubtotal = preorderDiscount
    ? verifiedItems.reduce((sum, item, index) => (preorderDiscount.perLineDiscountAmount.has(index) ? sum : sum.plus(item.lineTotal)), new Prisma.Decimal(0))
    : subtotal;

  // Version 7, Milestone 172B.4: qualifyingProductSubtotal is `subtotal`
  // itself — the approved V1 rule excludes gift wrap and delivery, and
  // V1 has no product-level referral exclusion, so this is exactly the
  // same value already computed above, never a second calculation that
  // could drift from it. Resolved BEFORE deliveryFee's own threshold
  // check has any bearing here — deliveryFee was already computed two
  // lines up from physicalSubtotal (the ORIGINAL, pre-discount
  // physical-only subtotal), so a referral discount can never retroactively
  // change which delivery-fee tier an order qualifies for.
  //
  // Milestone 181, Part H: `referralEligibleSubtotal` (not `subtotal`)
  // is the whole-subtotal figure this now sees — see the comment above.
  // Milestone 197, Part 3/9: the coupon system's own stacking policy —
  // resolved against the exact same post-preorder `referralEligibleSubtotal`/
  // lines the referral discount already uses below, so a coupon can never
  // stack with the preorder discount on the same line. Only ONE of
  // {coupon, referral} is ever actually applied to any order (see
  // coupon.service.ts's own header comment for the full reasoning): a
  // successfully-applied coupon takes priority, and the referral
  // resolution below is skipped entirely in that case — its own code path
  // is completely unchanged otherwise, so an order with no coupon behaves
  // exactly as it always has.
  const couponEligibleLines = verifiedItems
    .filter((_, index) => !preorderDiscount?.perLineDiscountAmount.has(index))
    .map((item) => ({ productId: item.productId, lineTotal: item.lineTotal }));
  const couponResolution = input.couponCode
    ? await resolveCouponForOrder(input.couponCode, customerId, input.customer.email, couponEligibleLines)
    : null;
  const appliedCoupon = couponResolution?.valid ? couponResolution : null;

  const referral = appliedCoupon ? null : await resolveReferralForOrder(input.referralAttribution, { customerId, email: input.customer.email }, referralEligibleSubtotal);
  const discountTotal = (preorderDiscount?.totalDiscountAmount ?? new Prisma.Decimal(0))
    .plus(appliedCoupon ? appliedCoupon.discountAmount : new Prisma.Decimal(0))
    .plus(referral ? referral.pricing.discountAmount : new Prisma.Decimal(0));
  // Milestone 197.1: a coupon's free-delivery benefit is a separate perk
  // from its merchandise discount above — it is never folded into
  // discountTotal (which only ever reduces subtotal/giftWrapTotal-side
  // value), it simply replaces the already-computed, authoritative
  // `deliveryFee` with R0. Always >= 0 (deliveryFee itself can never be
  // negative — see calculateDeliveryFee()); never double-applies (a
  // delivery already R0 from the automatic threshold or Collection
  // simply stays R0, never goes negative). The frontend's own
  // freeDelivery=true/deliveryFee=0 is never trusted — this is resolved
  // fresh from appliedCoupon, itself freshly resolved from the database
  // two lines above, never from input.couponCode alone.
  const couponGrantsFreeDelivery = appliedCoupon?.coupon?.freeDelivery ?? false;
  const chargedDeliveryFee = couponGrantsFreeDelivery ? new Prisma.Decimal(0) : deliveryFee;
  const total = subtotal.plus(giftWrapTotal).plus(chargedDeliveryFee).minus(discountTotal);

  // A fully-discounted order (e.g. a 100%-off coupon + free delivery)
  // has nothing left to collect — total can never go negative (see the
  // non-negative guards on discountTotal/chargedDeliveryFee above), so
  // lte(0) in practice only ever means exactly 0. PayFast cannot be
  // initiated for a R0 order (payfast.service.ts's own
  // `order.total.lte(0)` guard), and there is no real Bank Transfer/
  // Cash on Delivery to confirm either, so neither of those would ever
  // resolve. PaymentMethod.MANUAL already exists for exactly this —
  // previously reserved/unreachable (see adminPaymentConfirmation.
  // service.ts's own comment) because no client input could ever
  // produce it through a non-zero total; this is the one place that
  // deliberately activates it, decided here from the server's own
  // authoritative total, never from input.paymentMethod — a client
  // cannot reach this branch by sending paymentMethod="manual" on a
  // real priced cart, since the condition is the total, not the input.
  const isZeroTotalOrder = total.lte(0);
  const paidAt = isZeroTotalOrder ? new Date() : null;

  // Milestone 207: no second paid order, by any payment method, while one
  // of this customer's PayFast payments is unresolved (see
  // assertNoUnresolvedPayment). A zero-total order pays nothing.
  if (!isZeroTotalOrder) {
    try {
      await assertNoUnresolvedPayment(input.customer.email, customerId);
    } catch (error) {
      if (error instanceof CheckoutLifecycleError) throw new OrderError(error.message, error.statusCode);
      throw error;
    }
  }

  // A zero-total order needs no payment, so it is never provisional.
  const isProvisional = provisionalRequested && !isZeroTotalOrder;
  const checkoutToken = isProvisional ? createCheckoutToken() : null;
  const reservationExpiresAt = isProvisional && checkoutSettings ? new Date(Date.now() + checkoutSettings.reservationMinutes * 60 * 1000) : null;

  const orderNumber = await generateOrderNumber();

  // timeout raised from Prisma's 5s default — each query in this
  // transaction is a real round trip to the hosted Supabase instance,
  // which alone can approach 5s under normal dev-environment latency.
  const order = await prisma.$transaction(async (tx) => {
    // Atomic, race-safe stock guard: the UPDATE only matches (and
    // therefore only decrements) if stockQuantity is still enough at
    // the moment of writing, closing the gap between the check in
    // verifyItems() above and this transaction actually committing.
    // Version 7, Milestone 152: skipped entirely for DIGITAL items —
    // there is no finite inventory to decrement or race over.
    for (const item of verifiedItems) {
      if (item.productType === ProductType.DIGITAL) continue;

      // Milestone 181, Part J: an active preorder line was already let
      // through verifyItems() above with no regard to stockQuantity —
      // it must never be blocked here either. Preorder inventory isn't
      // fulfilment-ready stock, so it is deliberately never decremented
      // by a preorder purchase; normal decrement resumes for a Product
      // once its preorder period ends and ordinary stock rules apply
      // again to future orders.
      if (item.isActivePreorder) continue;

      // Milestone 188: a variant line decrements ITS OWN
      // ProductVariant.stockQuantity, never the parent Product's — same
      // atomic "only matches/decrements if still enough stock at write
      // time" guard as the simple-product path below, just against the
      // variant's own pool.
      if (item.variantId) {
        const variantResult = await tx.productVariant.updateMany({
          where: { id: item.variantId, stockQuantity: { gte: item.quantity } },
          data: { stockQuantity: { decrement: item.quantity } },
        });
        if (variantResult.count === 0) {
          throw new OrderError(`Not enough stock for "${item.productName}${item.variantLabel ? ` (${item.variantLabel})` : ""}". Please review your order and try again.`);
        }
        continue;
      }

      const result = await tx.product.updateMany({
        where: { id: item.productId, stockQuantity: { gte: item.quantity } },
        data: { stockQuantity: { decrement: item.quantity } },
      });

      if (result.count === 0) {
        throw new OrderError(`Not enough stock for "${item.productName}". Please review your order and try again.`);
      }
    }

    const createdOrder = await tx.order.create({
      data: {
        orderNumber,
        customerId,
        customerEmail: input.customer.email,
        customerPhone: input.customer.phone,
        customerFirstName: input.customer.firstName,
        customerLastName: input.customer.lastName,
        deliveryStreetAddress: input.deliveryAddress?.streetAddress ?? null,
        deliverySuburb: input.deliveryAddress?.suburb ?? null,
        deliveryCity: input.deliveryAddress?.city ?? null,
        deliveryProvince: input.deliveryAddress?.province ?? null,
        deliveryPostalCode: input.deliveryAddress?.postalCode ?? null,
        deliveryCountry: input.deliveryAddress?.country ?? "South Africa",
        deliveryNotes: input.deliveryAddress?.deliveryNotes ?? null,
        deliveryMethod: input.deliveryMethod as DeliveryMethod,
        collectionCity: input.collectionCity,
        ...lockerColumnsFor(input.lockerPickupPoint),
        // A zero-total order is genuinely complete the moment it's
        // created — there is nothing left to confirm, so it jumps
        // straight past PENDING, the same way payfast.service.ts's own
        // verified-ITN branch and adminPaymentConfirmation.service.ts's
        // manual confirmation both move status/paymentStatus together
        // once a real payment is confirmed.
        status: isZeroTotalOrder ? OrderStatus.CONFIRMED : OrderStatus.PENDING,
        paymentStatus: isZeroTotalOrder ? PaymentStatus.PAID : PaymentStatus.PENDING,
        fulfilmentStatus: FulfilmentStatus.NOT_STARTED,
        paymentMethod: isZeroTotalOrder ? PaymentMethod.MANUAL : input.paymentMethod,
        ...(isProvisional && checkoutToken
          ? { checkoutState: CheckoutState.AWAITING_PAYMENT, reservationExpiresAt, checkoutTokenHash: checkoutToken.hash }
          : {}),
        subtotal,
        giftWrapTotal,
        deliveryFee: chargedDeliveryFee,
        discountTotal,
        total,
        containsPreorder,
        latestPreorderReleaseAt,
        // Milestone 208: reporting only, never affects price, stock or payment.
        ...(input.attribution ? { attribution: { create: input.attribution } } : {}),
        items: {
          create: verifiedItems.map((item, index) => ({
            productId: item.productId,
            productName: item.productName,
            productSlug: item.productSlug,
            sku: item.sku,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            lineTotal: item.lineTotal,
            unitCostPrice: item.unitCostPrice,
            productType: item.productType,
            digitalAssetId: item.digitalAssetId,
            isGiftWrapped: item.isGiftWrapped,
            giftMessage: item.giftMessage,
            giftWrapFeePerUnit: item.giftWrapFeePerUnit,
            isPreorderAtPurchase: item.isActivePreorder,
            preorderReleaseAtSnapshot: item.preorderReleaseAt,
            preorderDiscountRateApplied: preorderDiscount?.perLineDiscountAmount.has(index) ? preorderDiscount.discountPercent : null,
            preorderDiscountAmountApplied: preorderDiscount?.perLineDiscountAmount.get(index) ?? null,
            variantId: item.variantId,
            variantLabel: item.variantLabel,
            variantOptionsSnapshot: item.variantOptionsSnapshot,
            variantIsbnSnapshot: item.variantIsbnSnapshot,
            variantGtinSnapshot: item.variantGtinSnapshot,
          })),
        },
        payment: {
          create: {
            method: isZeroTotalOrder ? PaymentMethod.MANUAL : input.paymentMethod,
            status: isZeroTotalOrder ? PaymentStatus.PAID : PaymentStatus.PENDING,
            amount: total,
            provider: isZeroTotalOrder ? "ZERO_TOTAL_NO_PAYMENT_REQUIRED" : null,
            paidAt,
          },
        },
        // Version 7, Milestone 157: a digital-only order has nothing to
        // deliver — no Shipping row is created for it at all, matching
        // the same "nothing to courier" philosophy already applied to
        // deliveryFee and Courier Guy auto-booking above. A mixed order
        // (at least one PHYSICAL item) still gets one, same as before.
        ...(hasPhysicalItems ? { shipping: { create: { status: FulfilmentStatus.NOT_STARTED, courierName: null } } } : {}),
      },
      include: orderInclude,
    });

    // Milestone 181, Part F: reserve the customer's one-time benefit
    // now that the order row exists, inside this same transaction — see
    // preorderDiscountRedemption.service.ts's own comment for why this
    // is the actual concurrency guarantee (a database-level partial
    // unique index), not the best-effort read
    // resolvePreorderDiscountForOrder() already did above. If a
    // genuinely concurrent request beat this one to the reservation,
    // this throws and rolls back the whole transaction — including the
    // stock decrement and the order itself — rather than ever persist
    // an order whose discountTotal has no matching reservation.
    if (preorderDiscount && customerId) {
      await reservePreorderDiscount(tx, {
        customerId,
        orderId: createdOrder.id,
        discountPercent: preorderDiscount.discountPercent,
        discountAmount: preorderDiscount.totalDiscountAmount,
      });
    }

    // Milestone 197, Part 11: a coupon is only ever actually consumed
    // here, inside this same transaction, now that the order row exists
    // — never merely because a customer typed a code into the cart (see
    // coupon.service.ts's own redeemCoupon() comment for the full
    // concurrency reasoning). If a genuinely concurrent order pushed the
    // coupon over its total-use limit between the earlier preview/
    // resolution and this exact moment, this throws and rolls back the
    // whole transaction, the same discipline as the preorder reservation
    // immediately above.
    if (appliedCoupon?.coupon) {
      await redeemCoupon(tx, appliedCoupon.coupon.id, createdOrder.id, customerId, input.customer.email, appliedCoupon.code, appliedCoupon.discountAmount, couponGrantsFreeDelivery);
      // `createdOrder` was captured (with include: orderInclude) at the
      // tx.order.create() call above — BEFORE this CouponRedemption row
      // existed, so its own couponRedemption relation is still null at
      // this point in memory. Rather than pay for a second round-trip to
      // re-fetch the whole order just to pick up one relation whose
      // exact values are already known (we just wrote them, right
      // above), attach the equivalent object directly — toOrderOutput()
      // below only ever reads codeSnapshot/discountAmountSnapshot off
      // it, so this is a complete, correct substitute for a re-fetch.
      createdOrder.couponRedemption = {
        id: "",
        couponId: appliedCoupon.coupon.id,
        orderId: createdOrder.id,
        customerId,
        customerEmail: input.customer.email.trim().toLowerCase(),
        codeSnapshot: appliedCoupon.code,
        discountAmountSnapshot: appliedCoupon.discountAmount,
        freeDeliverySnapshot: couponGrantsFreeDelivery,
        createdAt: new Date(),
      };
    }

    // Version 7, Milestone 172B.4: exactly one commission row per
    // referred order, created in the SAME transaction as the order
    // itself so the two can never diverge (an order with no matching
    // commission, or a commission with no matching order). Every
    // figure here is a permanent snapshot — a later change to
    // AffiliateProgrammeSettings' defaults, an affiliate's own
    // override, or even their name/code, must never retroactively
    // alter it (see OrderAffiliateCommission's own schema comment).
    //
    // Deliberately skipped ENTIRELY for a self-referral: the customer
    // still keeps their discount (already folded into discountTotal
    // above), but no commission row is ever created for it at all —
    // the strongest possible guarantee that a self-referral commission
    // can never later become payable by accident, since there is
    // nothing here to approve or pay, not even a zero-value row.
    //
    // Milestone 178, Part C: qualifyingProductSubtotal/discountAmount/
    // netQualifyingAmount/commissionAmount below are now scoped to only
    // the AFFILIATE-ELIGIBLE lines (per AffiliateProductSetting), not
    // the whole order — see affiliateProductCommission.service.ts's own
    // header comment for why showing the whole order's subtotal here
    // would be misleading once some products in the cart may not be
    // affiliate-eligible at all. The customer-facing discount
    // (discountTotal on the order itself, and discountRateApplied here)
    // is completely unchanged — still the whole-order calculation
    // above. commissionRateApplied stays the affiliate's own normal
    // resolved rate (their override, or the programme default) for
    // continuity/display — the actual per-line rate/amount that may
    // differ product-by-product lives in the itemised
    // OrderAffiliateProductCommission rows created alongside it.
    if (referral && !referral.isSelfReferral) {
      const eligibleProductIds = [...new Set(verifiedItems.map((item) => item.productId))];
      const productSettings = eligibleProductIds.length > 0 ? await tx.affiliateProductSetting.findMany({ where: { productId: { in: eligibleProductIds } } }) : [];
      const settingsByProductId = new Map<string, AffiliateProductSettingSnapshot>(
        productSettings.map((setting) => [
          setting.productId,
          {
            commissionType: setting.commissionType,
            commissionPercent: setting.commissionPercent,
            fixedCommissionAmount: setting.fixedCommissionAmount,
            maximumCommission: setting.maximumCommission,
            isAffiliateAvailable: setting.isAffiliateAvailable,
            startsAt: setting.startsAt,
            endsAt: setting.endsAt,
          },
        ])
      );

      const itemsForCommission: OrderItemForCommission[] = createdOrder.items.map((item) => ({
        orderItemId: item.id,
        productId: item.productId,
        quantity: item.quantity,
        lineTotal: item.lineTotal,
      }));

      // Milestone 181, Part H: any line that actually received the
      // stronger first-preorder discount (never the referral rate) is
      // keyed here by its real, now-known OrderItem id — createdOrder.items
      // is in the same order verifiedItems was, so the array index still
      // lines up with preorderDiscount's own index-keyed map.
      const discountRateOverrideByOrderItemId = new Map<string, Prisma.Decimal>();
      if (preorderDiscount) {
        createdOrder.items.forEach((item, index) => {
          if (preorderDiscount.perLineDiscountAmount.has(index)) {
            discountRateOverrideByOrderItemId.set(item.id, preorderDiscount.discountPercent);
          }
        });
      }

      const productCommissions = calculateProductCommissions(
        itemsForCommission,
        settingsByProductId,
        referral.pricing.commissionRateApplied,
        referral.pricing.discountRateApplied,
        createdOrder.createdAt,
        discountRateOverrideByOrderItemId
      );

      // Milestone 181, Part H: this display figure now reflects each
      // affiliate-eligible line's OWN actual discount rate (10% for a
      // preorder-discounted line, the ordinary referral rate for every
      // other one) — never a single flat-rate recomputation across the
      // whole eligible subtotal, which would have been wrong the moment
      // any eligible line's real rate differed from the order's own
      // referral rate.
      const eligibleDiscountAmount = productCommissions.lines.reduce((sum, line) => {
        const rate = discountRateOverrideByOrderItemId.get(line.orderItemId) ?? referral.pricing.discountRateApplied;
        return sum.plus(roundHalfUpToCents(line.eligibleProductSubtotal.times(rate).dividedBy(100)));
      }, new Prisma.Decimal(0));

      await tx.orderAffiliateCommission.create({
        data: {
          orderId: createdOrder.id,
          affiliateId: referral.affiliateId,
          affiliateNameSnapshot: referral.affiliateNameSnapshot,
          affiliateReferralCodeSnapshot: referral.affiliateReferralCodeSnapshot,
          qualifyingProductSubtotal: productCommissions.totalEligibleSubtotal,
          discountRateApplied: referral.pricing.discountRateApplied,
          discountAmount: eligibleDiscountAmount,
          netQualifyingAmount: productCommissions.totalEligibleSubtotal.minus(eligibleDiscountAmount),
          commissionRateApplied: referral.pricing.commissionRateApplied,
          commissionAmount: productCommissions.totalCommission,
          status: OrderAffiliateCommissionStatus.PENDING,
        },
      });

      if (productCommissions.lines.length > 0) {
        await tx.orderAffiliateProductCommission.createMany({
          data: productCommissions.lines.map((line) => ({
            orderId: createdOrder.id,
            orderItemId: line.orderItemId,
            affiliateId: referral.affiliateId,
            productId: line.productId,
            commissionType: line.commissionType,
            commissionPercent: line.commissionPercent,
            fixedCommissionAmount: line.fixedCommissionAmount,
            eligibleProductSubtotal: line.eligibleProductSubtotal,
            quantity: line.quantity,
            maximumCommission: line.maximumCommission,
            calculatedCommission: line.calculatedCommission,
          })),
        });
      }
    }

    if (isProvisional) {
      await recordCheckoutEvent(tx, {
        orderId: createdOrder.id,
        type: "CREATED",
        message: `Provisional checkout created. Stock and discounts are reserved until ${reservationExpiresAt?.toISOString()} unless payment is confirmed.`,
      });
    }

    return createdOrder;
  }, { timeout: 20000 });

  // Strictly after the transaction above has committed — same
  // post-commit discipline payfast.service.ts's own COMPLETE branch and
  // adminPaymentConfirmation.service.ts already follow for this exact
  // hook. Only ever actually schedules anything for a 100%-digital,
  // registered-customer order (the function's own internal checks);
  // never awaited, so it can never fail or delay this response.
  if (isZeroTotalOrder) {
    void scheduleProductReviewRequestForDigitalOrder(order.orderNumber, paidAt as Date).catch(() => {});
  }

  const output = toOrderOutput(order);
  if (isProvisional && checkoutToken && reservationExpiresAt) {
    return { ...output, provisionalCheckout: { token: checkoutToken.token, reservationExpiresAt: reservationExpiresAt.toISOString() } };
  }
  return output;
}

export async function getOrderByNumber(orderNumber: string): Promise<OrderOutput | null> {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    include: orderInclude,
  });

  return order ? toOrderOutput(order) : null;
}

// The same 6 stages as the frontend's demo tracking model
// (src/js/orders.js), mapped from the real backend OrderStatus enum.
// CANCELLED/REFUNDED orders aren't part of this stepper — their
// `status` field communicates that state directly instead.
const TRACKING_STEPS: Array<{ status: OrderStatus; key: string; label: string }> = [
  { status: OrderStatus.PENDING, key: "order-placed", label: "Order Placed" },
  { status: OrderStatus.CONFIRMED, key: "order-confirmed", label: "Order Confirmed" },
  { status: OrderStatus.PROCESSING, key: "preparing-order", label: "Preparing Your Order" },
  { status: OrderStatus.READY_FOR_DELIVERY, key: "ready-for-delivery", label: "Ready for Delivery" },
  { status: OrderStatus.OUT_FOR_DELIVERY, key: "out-for-delivery", label: "Out for Delivery" },
  { status: OrderStatus.DELIVERED, key: "delivered", label: "Delivered" },
];

export interface OrderTrackingStep {
  key: string;
  label: string;
  isComplete: boolean;
  isCurrent: boolean;
  isPending: boolean;
}

export interface OrderTrackingOutput {
  orderNumber: string;
  createdAt: Date;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  fulfilmentStatus: FulfilmentStatus;
  shippingStatus: FulfilmentStatus;
  deliveryMethod: DeliveryMethod;
  deliveryCity: string | null;
  deliveryProvince: string | null;
  collectionCity: string | null;
  // Milestone 206.11: the chosen locker's name (locker picker orders have
  // no city or province to show).
  lockerName: string | null;
  trackingSteps: OrderTrackingStep[];
  trackingSource: "backend-demo" | "courier-guy-automatic";
  hasPhysicalItems: boolean;
  hasDigitalItems: boolean;
  isDigitalOnly: boolean;
}

export async function getOrderTracking(orderNumber: string): Promise<OrderTrackingOutput | null> {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    include: { shipping: true, items: { select: { productType: true } }, courierShipmentParts: { where: { status: "BOOKED" }, select: { id: true } } },
  });

  if (!order) {
    return null;
  }

  const hasPhysicalItems = order.items.some((item) => item.productType === ProductType.PHYSICAL);
  const hasDigitalItems = order.items.some((item) => item.productType === ProductType.DIGITAL);

  const currentIndex = TRACKING_STEPS.findIndex((step) => step.status === order.status);

  const trackingSteps: OrderTrackingStep[] = TRACKING_STEPS.map((step, index) => ({
    key: step.key,
    label: step.label,
    isComplete: currentIndex !== -1 && index < currentIndex,
    isCurrent: index === currentIndex,
    isPending: currentIndex === -1 || index > currentIndex,
  }));

  return {
    orderNumber: order.orderNumber,
    createdAt: order.createdAt,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    fulfilmentStatus: order.fulfilmentStatus,
    shippingStatus: order.shipping?.status ?? order.fulfilmentStatus,
    deliveryMethod: order.deliveryMethod,
    deliveryCity: order.deliveryCity,
    deliveryProvince: order.deliveryProvince,
    collectionCity: order.collectionCity,
    lockerName: order.deliveryMethod === "COURIER_LOCKER" ? order.lockerPickupPointName ?? null : null,
    trackingSteps,
    // Version 7, Milestone 173: an order with a real Courier Guy
    // shipment (courierShipmentId set) now has its Order.status/
    // Shipping.status kept current automatically by the Tracking event
    // webhook (see courierStatusSync.service.ts) — genuinely live, not
    // a manual/demo value, though still only these Seasonedz-mapped
    // stages, never the courier's own raw provider payload. Every
    // other order (no courier booking — e.g. Customer Collection, or a
    // courier order not yet booked) is still purely backend-status-
    // derived, exactly as before. See API_ROUTES.md.
    // Milestone 206.11: an order sent as several shipments keeps its
    // shipment ids on each shipment, not on the order.
    trackingSource: order.shipping?.courierShipmentId || (order.courierShipmentParts?.length ?? 0) > 0 ? "courier-guy-automatic" : "backend-demo",
    hasPhysicalItems,
    hasDigitalItems,
    isDigitalOnly: hasDigitalItems && !hasPhysicalItems,
  };
}
