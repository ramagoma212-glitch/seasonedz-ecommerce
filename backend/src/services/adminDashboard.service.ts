// Version 7, Milestone 59: read-only admin dashboard data. Every
// function here is a query — none of them write to the database. Order
// detail reuses order.service.ts's existing getOrderByNumber(), which
// already builds its output field-by-field (no internal ids, no
// costPrice) — the same safe shape this milestone needs, not
// duplicated here.

import { EnquiryStatus, EnquiryType, OrderStatus, PaymentMethod, PaymentStatus, Prisma, ProductStatus } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { whereForFulfilmentView, type FulfilmentView } from "./courierFulfilment.service.js";
import { CheckoutState, PaymentExceptionStatus } from "@prisma/client";

// --- Milestone 207: checkout views -------------------------------------------------
// Admin's order list defaults to genuine, confirmed orders. Provisional
// checkouts, abandoned (expired) checkouts, payment exceptions and internal
// test orders each have their own view. checkoutState is nullable (every
// order before Milestone 207 is null), so "legacy or X" is written as an OR.

export const CHECKOUT_VIEWS = ["confirmed", "bank_transfer", "payment_attempts", "abandoned", "exceptions", "test", "all"] as const;
export type CheckoutView = (typeof CHECKOUT_VIEWS)[number];

export function isCheckoutView(value: unknown): value is CheckoutView {
  return typeof value === "string" && (CHECKOUT_VIEWS as readonly string[]).includes(value);
}

const notClosed: Prisma.OrderWhereInput = { status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] } };

export function whereForCheckoutView(view: CheckoutView): Prisma.OrderWhereInput {
  switch (view) {
    case "confirmed":
      return { isTestOrder: false, paymentStatus: PaymentStatus.PAID, OR: [{ checkoutState: null }, { checkoutState: CheckoutState.CONFIRMED }] };
    case "bank_transfer":
      return { ...notClosed, isTestOrder: false, paymentMethod: PaymentMethod.BANK_TRANSFER, paymentStatus: { not: PaymentStatus.PAID } };
    case "payment_attempts":
      return {
        ...notClosed,
        isTestOrder: false,
        paymentMethod: PaymentMethod.PAYFAST,
        paymentStatus: { not: PaymentStatus.PAID },
        OR: [{ checkoutState: null }, { checkoutState: CheckoutState.AWAITING_PAYMENT }],
      };
    case "abandoned":
      return { isTestOrder: false, checkoutState: CheckoutState.EXPIRED };
    case "exceptions":
      return { OR: [{ checkoutState: CheckoutState.PAYMENT_EXCEPTION }, { paymentExceptions: { some: { status: PaymentExceptionStatus.OPEN } } }] };
    case "test":
      return { isTestOrder: true };
    case "all":
      return {};
  }
}

export async function countCheckoutViews(): Promise<Record<CheckoutView, number>> {
  const counts = await Promise.all(CHECKOUT_VIEWS.map((view) => prisma.order.count({ where: whereForCheckoutView(view) })));
  return Object.fromEntries(CHECKOUT_VIEWS.map((view, index) => [view, counts[index]])) as Record<CheckoutView, number>;
}

// Orders that are real business: not a test, and not a checkout that never
// became an order. Used by the dashboard counts and revenue.
const genuineOrder: Prisma.OrderWhereInput = { isTestOrder: false, OR: [{ checkoutState: null }, { checkoutState: CheckoutState.CONFIRMED }] };

const RECENT_ORDERS_LIMIT = 10;
const RECENT_ENQUIRIES_LIMIT = 10;
const MESSAGE_PREVIEW_LENGTH = 140;

// Static, honest text describing today's real (manual) operational
// process — matches VERSION_6_ADMIN_ORDER_MONITORING_PLAN.md. Nothing
// here is derived from data or actionable from the dashboard itself;
// no button, no automation — see VERSION_7_ADMIN_DASHBOARD_PLAN.md's
// "Read Only First Approach".
const MANUAL_REMINDERS: readonly string[] = [
  "Check pending Bank Transfer payments against the bank account.",
  "Confirm delivery details before packing each order.",
  "Pack confirmed orders.",
  "Record each parcel's real weight and size, confirm it packed, then approve the courier booking on the order page.",
  "Respond to new enquiries.",
];

// Products a "low stock" view should surface — draft/archived products
// aren't customer-facing, so restocking them isn't an operational
// concern the same way. Matches the storefront's own VISIBLE_STATUSES
// concept in product.service.ts.
const LOW_STOCK_VISIBLE_STATUSES: ProductStatus[] = [ProductStatus.ACTIVE, ProductStatus.OUT_OF_STOCK];

const orderListSelect = {
  orderNumber: true,
  customerFirstName: true,
  customerLastName: true,
  customerEmail: true,
  customerPhone: true,
  total: true,
  paymentMethod: true,
  paymentStatus: true,
  status: true,
  createdAt: true,
  _count: { select: { items: true } },
  // Milestone 181, Part Q: lets the admin order list flag a preorder
  // order at a glance, without a second query per row.
  containsPreorder: true,
  latestPreorderReleaseAt: true,
  deliveryMethod: true,
  // Milestone 207: list badges.
  checkoutState: true,
  isTestOrder: true,
  reservationExpiresAt: true,
} satisfies Prisma.OrderSelect;

type OrderListRow = Prisma.OrderGetPayload<{ select: typeof orderListSelect }>;

export interface AdminOrderListItem {
  orderNumber: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  total: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  status: OrderStatus;
  createdAt: Date;
  itemCount: number;
  containsPreorder: boolean;
  latestPreorderReleaseAt: Date | null;
  deliveryMethod: string;
  checkoutState: string | null;
  isTestOrder: boolean;
  reservationExpiresAt: Date | null;
}

function toAdminOrderListItem(order: OrderListRow): AdminOrderListItem {
  return {
    orderNumber: order.orderNumber,
    customerName: `${order.customerFirstName} ${order.customerLastName}`.trim(),
    customerEmail: order.customerEmail,
    customerPhone: order.customerPhone,
    total: order.total.toNumber(),
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    status: order.status,
    createdAt: order.createdAt,
    itemCount: order._count.items,
    containsPreorder: order.containsPreorder,
    latestPreorderReleaseAt: order.latestPreorderReleaseAt,
    deliveryMethod: order.deliveryMethod,
    checkoutState: order.checkoutState ?? null,
    isTestOrder: order.isTestOrder ?? false,
    reservationExpiresAt: order.reservationExpiresAt ?? null,
  };
}

const enquiryListSelect = {
  id: true,
  type: true,
  status: true,
  name: true,
  email: true,
  phone: true,
  companyName: true,
  subject: true,
  message: true,
  createdAt: true,
} satisfies Prisma.EnquirySelect;

type EnquiryListRow = Prisma.EnquiryGetPayload<{ select: typeof enquiryListSelect }>;

export interface AdminEnquiryListItem {
  id: string;
  type: EnquiryType;
  status: EnquiryStatus;
  name: string;
  email: string;
  phone: string | null;
  subjectOrCompany: string | null;
  messagePreview: string;
  createdAt: Date;
}

function truncateMessage(message: string): string {
  if (message.length <= MESSAGE_PREVIEW_LENGTH) return message;
  return `${message.slice(0, MESSAGE_PREVIEW_LENGTH).trimEnd()}…`;
}

function toAdminEnquiryListItem(enquiry: EnquiryListRow): AdminEnquiryListItem {
  return {
    id: enquiry.id,
    type: enquiry.type,
    status: enquiry.status,
    name: enquiry.name,
    email: enquiry.email,
    phone: enquiry.phone,
    subjectOrCompany: enquiry.subject ?? enquiry.companyName ?? null,
    messagePreview: truncateMessage(enquiry.message),
    createdAt: enquiry.createdAt,
  };
}

export interface AdminLowStockProduct {
  name: string;
  sku: string | null;
  slug: string;
  stockQuantity: number;
  lowStockThreshold: number;
  status: ProductStatus;
}

// Prisma can't compare two columns of the same row in a `where` clause
// without raw SQL, and the product catalogue is small — so this filters
// in JS after fetching, same approach product.service.ts's own
// deriveStockStatus() already uses for the equivalent customer-facing
// "Low Stock" label.
export async function getLowStockProducts(): Promise<AdminLowStockProduct[]> {
  const products = await prisma.product.findMany({
    // Milestone 188: a variable product's own stockQuantity is never
    // touched (its real stock lives on each ProductVariant instead —
    // see product.service.ts's own comment) and always reads 0, which
    // would otherwise make every variable product permanently appear
    // "low stock" here regardless of its actual variant stock levels.
    // Excluded entirely rather than reporting a false alarm; per-variant
    // low-stock alerting is a reasonable future enhancement, not part
    // of this milestone.
    where: { status: { in: LOW_STOCK_VISIBLE_STATUSES }, hasVariants: false },
    select: { name: true, sku: true, slug: true, stockQuantity: true, lowStockThreshold: true, status: true },
    orderBy: { stockQuantity: "asc" },
  });

  return products.filter((product) => product.stockQuantity <= product.lowStockThreshold);
}

export interface AdminDashboardOverview {
  counts: {
    totalOrders: number;
    pendingOrders: number;
    paidOrders: number;
    // Milestone 207.
    awaitingBankTransfer: number;
    openPaymentExceptions: number;
    testOrders: number;
  };
  // Genuine revenue, not an estimate: the sum of Order.total (the
  // backend's own final, authoritative figure — subtotal + giftWrap +
  // delivery - discounts, see order.service.ts's createOrder()) across
  // every Order whose paymentStatus is genuinely PAID. Never includes
  // a PENDING/FAILED/CANCELLED order's total, and never recalculates
  // anything client-side — this is the one real "how much has actually
  // been paid" figure on the dashboard.
  paidRevenueTotal: number;
  recentOrders: AdminOrderListItem[];
  recentEnquiries: AdminEnquiryListItem[];
  lowStockProducts: AdminLowStockProduct[];
  manualReminders: readonly string[];
}

export async function getDashboardOverview(): Promise<AdminDashboardOverview> {
  // Milestone 207: test orders and provisional checkouts that never became
  // orders are left out of every figure here, including revenue.
  const [totalOrders, pendingOrders, paidOrders, paidRevenueAggregate, recentOrders, recentEnquiries, lowStockProducts, awaitingBankTransfer, openPaymentExceptions, testOrders] = await Promise.all([
    prisma.order.count({ where: genuineOrder }),
    prisma.order.count({ where: { ...genuineOrder, paymentStatus: PaymentStatus.PENDING } }),
    prisma.order.count({ where: { ...genuineOrder, paymentStatus: PaymentStatus.PAID } }),
    prisma.order.aggregate({ where: { ...genuineOrder, paymentStatus: PaymentStatus.PAID }, _sum: { total: true } }),
    prisma.order.findMany({ where: genuineOrder, select: orderListSelect, orderBy: { createdAt: "desc" }, take: RECENT_ORDERS_LIMIT }),
    prisma.enquiry.findMany({ select: enquiryListSelect, orderBy: { createdAt: "desc" }, take: RECENT_ENQUIRIES_LIMIT }),
    getLowStockProducts(),
    prisma.order.count({ where: whereForCheckoutView("bank_transfer") }),
    prisma.paymentException.count({ where: { status: PaymentExceptionStatus.OPEN } }),
    prisma.order.count({ where: { isTestOrder: true } }),
  ]);

  return {
    counts: { totalOrders, pendingOrders, paidOrders, awaitingBankTransfer, openPaymentExceptions, testOrders },
    paidRevenueTotal: paidRevenueAggregate._sum.total?.toNumber() ?? 0,
    recentOrders: recentOrders.map(toAdminOrderListItem),
    recentEnquiries: recentEnquiries.map(toAdminEnquiryListItem),
    lowStockProducts,
    manualReminders: MANUAL_REMINDERS,
  };
}

export interface AdminOrderListFilters {
  page: number;
  limit: number;
  status?: OrderStatus;
  paymentStatus?: PaymentStatus;
  // Milestone 206: fulfilment views (see courierFulfilment.service.ts).
  view?: FulfilmentView;
  // Milestone 207: checkout views (see whereForCheckoutView above).
  checkoutView?: CheckoutView;
}

export interface AdminOrderListResult {
  orders: AdminOrderListItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export async function listOrdersForAdmin(filters: AdminOrderListFilters): Promise<AdminOrderListResult> {
  const conditions: Prisma.OrderWhereInput[] = [];
  if (filters.status) conditions.push({ status: filters.status });
  if (filters.paymentStatus) conditions.push({ paymentStatus: filters.paymentStatus });
  if (filters.view) conditions.push(whereForFulfilmentView(filters.view));
  if (filters.checkoutView) conditions.push(whereForCheckoutView(filters.checkoutView));
  const where: Prisma.OrderWhereInput = conditions.length ? { AND: conditions } : {};

  const [total, orders] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      select: orderListSelect,
      orderBy: { createdAt: "desc" },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
    }),
  ]);

  return {
    orders: orders.map(toAdminOrderListItem),
    total,
    page: filters.page,
    limit: filters.limit,
    totalPages: Math.max(1, Math.ceil(total / filters.limit)),
  };
}

export interface AdminEnquiryListFilters {
  page: number;
  limit: number;
  type?: EnquiryType;
  status?: EnquiryStatus;
}

export interface AdminEnquiryListResult {
  enquiries: AdminEnquiryListItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export async function listEnquiriesForAdmin(filters: AdminEnquiryListFilters): Promise<AdminEnquiryListResult> {
  const where: Prisma.EnquiryWhereInput = {};
  if (filters.type) where.type = filters.type;
  if (filters.status) where.status = filters.status;

  const [total, enquiries] = await Promise.all([
    prisma.enquiry.count({ where }),
    prisma.enquiry.findMany({
      where,
      select: enquiryListSelect,
      orderBy: { createdAt: "desc" },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
    }),
  ]);

  return {
    enquiries: enquiries.map(toAdminEnquiryListItem),
    total,
    page: filters.page,
    limit: filters.limit,
    totalPages: Math.max(1, Math.ceil(total / filters.limit)),
  };
}

export interface CourierBookingFields {
  courierProvider: string | null;
  courierShipmentId: string | null;
  courierServiceCode: string | null;
  courierServiceName: string | null;
  courierCost: number | null;
  courierBookedAt: Date | null;
  // Version 7, Milestone 139: admin-only failure visibility — same
  // "never touches the shared customer-facing shape" boundary as every
  // field above (see this function's own comment).
  courierBookingAttemptedAt: Date | null;
  courierBookingError: string | null;
  // Version 7, Milestone 173: automatic courier status sync — same
  // admin-only boundary as every field above.
  lastCourierStatus: string | null;
  lastCourierStatusAt: Date | null;
}

// Version 7, Milestone 112: the admin order detail view needs the
// Courier Guy booking fields (courierShipmentId/courierCost/etc.),
// but order.service.ts's getOrderByNumber()/toOrderOutput() is shared
// with the public, unauthenticated customer order-tracking endpoint —
// adding these fields there would leak an internal shipment ID and
// what Seasonedz Group actually pays for courier to any customer who
// knows their own order number. This is a small, admin-only
// augmentation queried separately and merged into the response only
// by adminDashboard.controller.ts's getOrderDetailHandler, never
// touching the shared customer-facing shape.
export async function getCourierBookingFieldsForOrder(orderNumber: string): Promise<CourierBookingFields | null> {
  const shipping = await prisma.shipping.findFirst({
    where: { order: { orderNumber } },
    select: {
      courierProvider: true,
      courierShipmentId: true,
      courierServiceCode: true,
      courierServiceName: true,
      courierCost: true,
      courierBookedAt: true,
      courierBookingAttemptedAt: true,
      courierBookingError: true,
      lastCourierStatus: true,
      lastCourierStatusAt: true,
    },
  });

  if (!shipping) return null;

  return {
    courierProvider: shipping.courierProvider,
    courierShipmentId: shipping.courierShipmentId,
    courierServiceCode: shipping.courierServiceCode,
    courierServiceName: shipping.courierServiceName,
    courierCost: shipping.courierCost ? Number(shipping.courierCost) : null,
    courierBookedAt: shipping.courierBookedAt,
    courierBookingAttemptedAt: shipping.courierBookingAttemptedAt,
    courierBookingError: shipping.courierBookingError,
    lastCourierStatus: shipping.lastCourierStatus,
    lastCourierStatusAt: shipping.lastCourierStatusAt,
  };
}
