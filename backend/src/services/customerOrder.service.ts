// Customer-facing order history (Version 7, Milestone 130). Fully
// separate from order.service.ts's admin/public-tracking shapes and
// from adminDashboard.service.ts's admin-only augmentation — every
// query here is scoped by `customerId` at the database level, never
// filtered client-side after the fact, and every field returned is
// deliberately narrow. Never includes: passwordHash, session data,
// Payment.provider/providerReference/failureReason (PayFast/ITN
// internals), or any Shipping.courier* admin-booking field (see
// schema.prisma's own comment on Shipping — those are Courier Guy
// internal IDs/costs, admin-only, added in Milestone 112).
//
// `Order.paymentStatus`/`Order.paymentMethod` are the Order model's own
// columns (kept in sync with Payment.status/method at write time — see
// payfast.service.ts) — reading them means never touching the Payment
// table at all here, so there's no separate "don't expose this Payment
// field" filtering to get right.

import { ProductType, DeliveryMethod } from "@prisma/client";
import { prisma } from "../config/prisma.js";

export interface CustomerOrderSummary {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  paymentMethod: string;
  subtotal: number;
  giftWrapTotal: number;
  deliveryFee: number;
  total: number;
  createdAt: Date;
  itemCount: number;
  firstItemName: string | null;
  firstItemImageUrl: string | null;
  // Version 7, Milestone 157: order composition — see order.service.ts's
  // OrderOutput for the same fields and why they exist.
  hasPhysicalItems: boolean;
  hasDigitalItems: boolean;
  isDigitalOnly: boolean;
}

export interface CustomerOrderDetail {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  paymentMethod: string;
  subtotal: number;
  giftWrapTotal: number;
  deliveryFee: number;
  discountTotal: number;
  total: number;
  createdAt: Date;
  customer: { firstName: string; lastName: string; email: string; phone: string };
  // Version 7, Milestone 168C: which of the three owner-approved
  // fulfilment methods was chosen. deliveryAddress is null only for
  // COLLECTION orders — collectionCity is set instead.
  deliveryMethod: DeliveryMethod;
  deliveryAddress: {
    streetAddress: string;
    suburb: string;
    city: string;
    province: string;
    postalCode: string;
    country: string;
    deliveryNotes: string | null;
  } | null;
  collectionCity: string | null;
  // Milestone 206.11: the Courier Guy locker chosen at checkout (locker
  // picker orders have no address of their own).
  locker: { name: string; address: string | null } | null;
  items: Array<{
    productName: string;
    productSlug: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    imageUrl: string | null;
    isGiftWrapped: boolean;
    giftMessage: string | null;
    giftWrapFee: number;
    // Milestone 188: null for a simple-product line — see
    // order.service.ts's OrderItemOutput for the same fields.
    variantLabel: string | null;
  }>;
  shipping: {
    status: string;
    courierName: string | null;
    trackingNumber: string | null;
    trackingUrl: string | null;
    estimatedDelivery: Date | null;
    shippedAt: Date | null;
    deliveredAt: Date | null;
    // Milestone 206.11: an order sent as separate shipments has one
    // tracking number per shipment instead of one for the order.
    shipments: { trackingNumber: string | null; trackingUrl: string | null }[];
  } | null;
  hasPhysicalItems: boolean;
  hasDigitalItems: boolean;
  isDigitalOnly: boolean;
}

// Best-effort only — an order line item's own productId is nullable
// (a product can be deleted after the sale; see schema.prisma's own
// comment on OrderItem), so a missing image here just means the
// product no longer exists or has no images, never an error.
const firstItemImageInclude = {
  product: {
    include: {
      // Milestone 197: variantId: null — order history intentionally
      // shows the product's own shared representative image, not the
      // specific variant that was purchased (out of scope for this
      // milestone; see OrderItem's own immutable variant snapshot for
      // what was actually bought).
      images: { where: { variantId: null }, orderBy: { sortOrder: "asc" as const }, take: 1 },
    },
  },
} satisfies import("@prisma/client").Prisma.OrderItemInclude;

function computeComposition(items: { productType: ProductType }[]): {
  hasPhysicalItems: boolean;
  hasDigitalItems: boolean;
  isDigitalOnly: boolean;
} {
  const hasPhysicalItems = items.some((item) => item.productType === ProductType.PHYSICAL);
  const hasDigitalItems = items.some((item) => item.productType === ProductType.DIGITAL);
  return { hasPhysicalItems, hasDigitalItems, isDigitalOnly: hasDigitalItems && !hasPhysicalItems };
}

// Ordered newest-first — the natural, expected order for "my orders".
export async function getOrdersForCustomer(customerId: string): Promise<CustomerOrderSummary[]> {
  const orders = await prisma.order.findMany({
    // Milestone 207: a checkout that was never paid is not a purchase.
    where: { customerId, OR: [{ checkoutState: null }, { checkoutState: "CONFIRMED" }] },
    orderBy: { createdAt: "desc" },
    include: { items: { include: firstItemImageInclude, orderBy: { createdAt: "asc" } } },
  });

  return orders.map((order) => {
    const firstItem = order.items[0];
    return {
      orderNumber: order.orderNumber,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      subtotal: order.subtotal.toNumber(),
      giftWrapTotal: order.giftWrapTotal.toNumber(),
      deliveryFee: order.deliveryFee.toNumber(),
      total: order.total.toNumber(),
      createdAt: order.createdAt,
      itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0),
      firstItemName: firstItem?.productName ?? null,
      firstItemImageUrl: firstItem?.product?.images?.[0]?.url ?? null,
      ...computeComposition(order.items),
    };
  });
}

// Returns null both when the order doesn't exist AND when it exists
// but belongs to a different customer — deliberately the same result
// either way, so the controller can return one 404 that never reveals
// which case it was (see customerOrder.controller.ts).
export async function getOrderForCustomer(orderNumber: string, customerId: string): Promise<CustomerOrderDetail | null> {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    include: {
      items: { include: firstItemImageInclude, orderBy: { createdAt: "asc" } },
      shipping: true,
      courierShipmentParts: { where: { status: "BOOKED" }, orderBy: { partIndex: "asc" }, select: { trackingNumber: true, trackingUrl: true } },
    },
  });

  if (!order || order.customerId !== customerId) return null;
  // Milestone 207: same rule as the list above.
  if (order.checkoutState && order.checkoutState !== "CONFIRMED") return null;

  return {
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    subtotal: order.subtotal.toNumber(),
    giftWrapTotal: order.giftWrapTotal.toNumber(),
    deliveryFee: order.deliveryFee.toNumber(),
    discountTotal: order.discountTotal.toNumber(),
    total: order.total.toNumber(),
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
    items: order.items.map((item) => ({
      productName: item.productName,
      productSlug: item.productSlug,
      quantity: item.quantity,
      unitPrice: item.unitPrice.toNumber(),
      lineTotal: item.lineTotal.toNumber(),
      imageUrl: item.product?.images?.[0]?.url ?? null,
      isGiftWrapped: item.isGiftWrapped,
      giftMessage: item.giftMessage,
      giftWrapFee: item.giftWrapFeePerUnit ? item.giftWrapFeePerUnit.times(item.quantity).toNumber() : 0,
      variantLabel: item.variantLabel,
    })),
    shipping: order.shipping
      ? {
          status: order.shipping.status,
          courierName: order.shipping.courierName,
          trackingNumber: order.shipping.trackingNumber,
          trackingUrl: order.shipping.trackingUrl,
          estimatedDelivery: order.shipping.estimatedDelivery,
          shippedAt: order.shipping.shippedAt,
          deliveredAt: order.shipping.deliveredAt,
          shipments: (order.courierShipmentParts ?? []).map((p) => ({ trackingNumber: p.trackingNumber, trackingUrl: p.trackingUrl })),
        }
      : null,
    ...computeComposition(order.items),
  };
}
