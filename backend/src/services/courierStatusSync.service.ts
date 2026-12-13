// Version 7, Milestone 173: automatic courier delivery status sync —
// the mapping/effects engine behind the Courier Guy (ShipLogic)
// "Tracking event" webhook. See courierWebhook.controller.ts for the
// HTTP endpoint and courierWebhook.service.ts for payload parsing.
//
// STATUS VOCABULARY — IMPORTANT CAVEAT: the raw status strings in
// KNOWN_STATUS_STAGE below come from a current, third-party
// integration's documented ShipLogic/Courier Guy status list, NOT
// from ShipLogic's own official API reference — that reference is a
// JavaScript-rendered site this project's tooling could not access,
// and no working API credentials were available to verify it with one
// real authenticated call either. Treat every mapping below as
// evidence-based, not certified. The design compensates for that
// uncertainty structurally, not by trusting the list harder: an
// unrecognised status is always a safe no-op (logged, never guessed as
// DELIVERED), and every Order.status/Shipping.status change this
// module makes only ever moves forward (see STAGE_RANK), so a wrong or
// out-of-order mapping can delay progress but can never falsely
// regress or falsely advance an order past where the evidence
// supports.
//
// This module NEVER touches: Payment/Order.paymentStatus (PayFast/
// manual payment confirmation own that entirely — see payfast.service.ts
// and adminPaymentConfirmation.service.ts), refunds,
// GuestDownloadToken/digital delivery, or Customer Collection orders
// (applyCourierStatusEvent() below rejects a Collection or
// digital-only order before any write).
import { FulfilmentStatus, OrderStatus, OrderStatusHistorySource, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { ALLOWED_TRANSITIONS } from "./adminOrderStatus.service.js";
import { isDigitalOnlyOrder } from "./courierGuy.service.js";
import { renderAdminDeliveryExceptionEmail, renderCourierCollectedEmail, renderDeliveredEmail, renderOutForDeliveryEmail } from "./email/emailTemplates.js";
import type { OrderEmailData } from "./email/email.types.js";
import { env } from "../config/env.js";
import * as notificationEngine from "./notificationEngine.service.js";
import { scheduleProductReviewRequestForDeliveredOrder } from "./productReviewRequest.service.js";
import { recordCourierEvent } from "./courierSettings.service.js";

// The seven stages this backend recognises a courier event as meaning.
// Deliberately coarser than ShipLogic's own vocabulary (see brief
// section 11 — "different depot/transit scans -> In Transit") and
// deliberately NOT a 1:1 mirror of any Prisma enum: PRE_TRANSIT/
// IN_TRANSIT collapse onto the existing FulfilmentStatus values
// (PACKING/SHIPPED), OUT_FOR_DELIVERY/DELIVERED map onto the existing
// OrderStatus values, and READY_FOR_PICKUP/EXCEPTION/RETURNED are
// side-branches that intentionally never move Order.status forward.
export type CourierSyncStage = "PRE_TRANSIT" | "IN_TRANSIT" | "OUT_FOR_DELIVERY" | "DELIVERED" | "READY_FOR_PICKUP" | "EXCEPTION" | "RETURNED";

// See this file's header comment. Every key is lowercase, hyphenated,
// exactly as the evidence source recorded it — the parser
// (courierWebhook.service.ts) lowercases/trims whatever raw status
// string it extracts before looking it up here.
export const KNOWN_STATUS_STAGE: Record<string, CourierSyncStage> = {
  submitted: "PRE_TRANSIT",
  "collection-assigned": "PRE_TRANSIT",
  "awaiting-dropoff": "PRE_TRANSIT",
  collected: "IN_TRANSIT",
  "at-hub": "IN_TRANSIT",
  manifested: "IN_TRANSIT",
  "ready-for-dispatch": "IN_TRANSIT",
  "in-transit": "IN_TRANSIT",
  "at-destination-hub": "IN_TRANSIT",
  "delivery-assigned": "IN_TRANSIT",
  "returned-to-hub": "IN_TRANSIT",
  "out-for-delivery": "OUT_FOR_DELIVERY",
  delivered: "DELIVERED",
  // Explicitly NEVER auto-mapped to DELIVERED — see brief section 15/
  // research: a locker being ready for the customer to collect is not
  // the same fact as the customer having actually collected it, and no
  // further "customer collected" event is known to exist to confirm
  // that. Stays admin-visible-only (lastCourierStatus) until a human
  // confirms delivery for Locker orders, same as today.
  "ready-for-pickup": "READY_FOR_PICKUP",
  cancelled: "EXCEPTION",
  undeliverable: "EXCEPTION",
  "returned-to-sender": "RETURNED",
};

// Only these four stages ever move Order.status/Shipping.status
// forward, and only forward (brief section 19 — out-of-order/delayed
// events must never regress an order). READY_FOR_PICKUP/EXCEPTION are
// intentionally absent (never touch status, ever). RETURNED is handled
// separately below (a terminal side-branch, not part of this ranked
// line).
const STAGE_RANK: Partial<Record<CourierSyncStage, number>> = {
  PRE_TRANSIT: 0,
  IN_TRANSIT: 1,
  OUT_FOR_DELIVERY: 2,
  DELIVERED: 3,
};

// Sanity cross-check (exercised by a unit test): every adjacent pair
// in this forward order must also be a genuinely allowed transition in
// adminOrderStatus.service.ts's own ALLOWED_TRANSITIONS table, so this
// module can never drift from the admin-approved workflow it's
// automating.
export const ORDER_STATUS_FORWARD_LINE: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.PROCESSING,
  OrderStatus.READY_FOR_DELIVERY,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.DELIVERED,
];

function orderStatusRank(status: OrderStatus): number {
  const index = ORDER_STATUS_FORWARD_LINE.indexOf(status);
  return index; // -1 for CANCELLED/REFUNDED — never on this line.
}

// A single OrderStatusHistory row can jump straight from the order's
// current status to a later status on ORDER_STATUS_FORWARD_LINE (e.g.
// PROCESSING -> DELIVERED in one event, if no separate "out for
// delivery" webhook was ever received for this shipment) — this is
// deliberate: each webhook event is handled as its own, independently
// genuine fact, never backfilled with synthetic intermediate history
// rows for stages nobody actually reported.
async function applySystemOrderStatusTransition(
  tx: Prisma.TransactionClient,
  order: { id: string; orderNumber: string; status: OrderStatus },
  targetStatus: OrderStatus
): Promise<boolean> {
  const currentRank = orderStatusRank(order.status);
  const targetRank = orderStatusRank(targetStatus);
  if (currentRank === -1 || targetRank <= currentRank) {
    return false; // terminal (CANCELLED/REFUNDED), already there, or would regress.
  }
  if (!ALLOWED_TRANSITIONS[order.status]?.length) {
    return false; // defence in depth — order.status has no forward transitions at all.
  }

  await tx.order.update({ where: { id: order.id }, data: { status: targetStatus } });
  await tx.orderStatusHistory.create({
    data: {
      orderId: order.id,
      orderNumberSnapshot: order.orderNumber,
      changedByAdminUserId: null,
      changedByAdminEmailSnapshot: null,
      changedByAdminNameSnapshot: "Courier Guy Automatic Sync (System)",
      oldStatus: order.status,
      newStatus: targetStatus,
      note: null,
      source: OrderStatusHistorySource.SYSTEM,
    },
  });
  return true;
}

export interface CourierStatusEventInput {
  // Candidate shipment identifiers extracted from the webhook payload
  // — courierWebhook.service.ts tries several plausible field names
  // and passes every string it found; this function matches against
  // Shipping.courierShipmentId/trackingNumber and never trusts
  // anything else as an identifier (brief section 5 — "never trust
  // arbitrary order numbers supplied without matching a genuine stored
  // shipment").
  candidateIdentifiers: string[];
  rawStatus: string | null;
  // A provider-reported event time, if the payload genuinely had one
  // and it parsed to a plausible date. Never required — see
  // resolveEventTimestamp() in courierWebhook.service.ts.
  providerEventAt: Date | null;
  // Milestone 206.11: every reference-like value found anywhere in the
  // payload (see courierWebhook.service.ts). Used only to tell which
  // parcels of a multi-parcel shipment an event names; never to find the
  // shipment itself (candidateIdentifiers does that).
  mentionedReferences?: string[];
}

export type CourierStatusEventOutcome =
  | { outcome: "unresolved_shipment" }
  | { outcome: "excluded"; reason: "collection" | "digital_only" | "order_terminal" }
  | { outcome: "unmapped_status"; rawStatus: string }
  | { outcome: "no_op"; stage: CourierSyncStage; reason: "duplicate_or_behind" }
  | { outcome: "informational"; stage: "READY_FOR_PICKUP" | "EXCEPTION"; orderNumber: string }
  | { outcome: "applied"; stage: CourierSyncStage; orderNumber: string; orderStatusChanged: boolean; shippingStatusChanged: boolean }
  // Milestone 206.11: some parcels of a multi-parcel shipment reported
  // delivered; the order waits for the rest.
  | { outcome: "parcel_delivered"; orderNumber: string; deliveredParcels: number; totalParcels: number }
  // Milestone 206.11: one shipment of an order sent as several moved on;
  // the order follows only when every shipment has reached that stage.
  | { outcome: "shipment_updated"; stage: CourierSyncStage; orderNumber: string; shipment: number; shipmentsAtStage: number; totalShipments: number };

const resolvedShippingSelect = {
  id: true,
  status: true,
  courierParcelReferences: true,
  courierParcelsDelivered: true,
  order: {
    select: {
      id: true,
      orderNumber: true,
      status: true,
      deliveryMethod: true,
      items: { select: { productType: true } },
    },
  },
} satisfies Prisma.ShippingSelect;

const resolvedPartSelect = {
  id: true,
  orderId: true,
  partIndex: true,
  trackingStage: true,
  parcelReferences: true,
  deliveredParcelReferences: true,
} satisfies Prisma.CourierShipmentPartSelect;

type ResolvedShipping = Prisma.ShippingGetPayload<{ select: typeof resolvedShippingSelect }>;
type ResolvedPart = Prisma.CourierShipmentPartGetPayload<{ select: typeof resolvedPartSelect }>;
type TrackingTarget = { kind: "shipping"; shipment: ResolvedShipping } | { kind: "part"; shipment: ResolvedShipping; part: ResolvedPart };

function jsonStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim()) : [];
}

// Matches a tracking message to a stored shipment. Only ever references
// Courier Guy gave this backend when booking (shipment id, tracking
// number, parcel references), never an order number from the message.
// Anything ambiguous is treated as unmatched rather than guessed.
async function resolveTrackingTarget(candidateIdentifiers: string[]): Promise<TrackingTarget | null> {
  const cleaned = [...new Set(candidateIdentifiers.map((id) => id.trim()).filter((id) => id.length > 0))];
  if (cleaned.length === 0) return null;

  // 1. An order sent as one shipment.
  const rows = await prisma.shipping.findMany({
    where: { OR: [{ courierShipmentId: { in: cleaned } }, { trackingNumber: { in: cleaned } }] },
    select: resolvedShippingSelect,
  });
  if (rows.length > 1) return null;
  if (rows.length === 1) return { kind: "shipping", shipment: rows[0]! };

  // 2. Milestone 206.11: one shipment of an order sent as several.
  const parts = await prisma.courierShipmentPart.findMany({
    where: { status: "BOOKED", OR: [{ courierShipmentId: { in: cleaned } }, { trackingNumber: { in: cleaned } }] },
    select: resolvedPartSelect,
  });
  if (parts.length > 1) return null;
  if (parts.length === 1) return partTarget(parts[0]!);

  // 3. Milestone 206.11: a message naming only a parcel reference.
  const parcelMatch = cleaned.map((ref) => ({ array_contains: [ref] }));
  const byParcel = await prisma.shipping.findMany({ where: { OR: parcelMatch.map((f) => ({ courierParcelReferences: f })) }, select: resolvedShippingSelect });
  if (byParcel.length > 1) return null;
  if (byParcel.length === 1) return { kind: "shipping", shipment: byParcel[0]! };
  const partsByParcel = await prisma.courierShipmentPart.findMany({ where: { status: "BOOKED", OR: parcelMatch.map((f) => ({ parcelReferences: f })) }, select: resolvedPartSelect });
  if (partsByParcel.length !== 1) return null;
  return partTarget(partsByParcel[0]!);
}

async function partTarget(part: ResolvedPart): Promise<TrackingTarget | null> {
  const shipment = await prisma.shipping.findUnique({ where: { orderId: part.orderId }, select: resolvedShippingSelect });
  return shipment ? { kind: "part", shipment, part } : null;
}

// Milestone 206.8: read-only. Which order a tracking message would match,
// without changing anything (used while tracking is in observe-only mode).
export async function findOrderNumberForTrackingReferences(candidateIdentifiers: string[]): Promise<string | null> {
  const target = await resolveTrackingTarget(candidateIdentifiers);
  return target?.shipment.order.orderNumber ?? null;
}

// Milestone 206.11: a shipment with several parcels counts as delivered
// only when the message is about the whole shipment (it names none of
// the parcels, or all of them) or once every parcel has been reported
// delivered. A message naming some parcels records those and waits.
export function parcelDeliveryState(parcelReferences: string[], alreadyDelivered: string[], mentioned: Set<string>): { complete: boolean; delivered: string[]; named: string[] } {
  if (parcelReferences.length < 2) return { complete: true, delivered: alreadyDelivered, named: [] };
  const named = parcelReferences.filter((ref) => mentioned.has(ref));
  if (named.length === 0 || named.length === parcelReferences.length) return { complete: true, delivered: named.length ? parcelReferences : alreadyDelivered, named };
  const delivered = [...new Set([...alreadyDelivered.filter((ref) => parcelReferences.includes(ref)), ...named])];
  return { complete: parcelReferences.every((ref) => delivered.includes(ref)), delivered, named };
}

// The one entry point courierWebhook.controller.ts calls per event.
// Runs in one transaction: resolve shipment, apply exclusion guards,
// map the status, apply effects (or safely no-op). Never throws for a
// business-rule non-match (unresolved shipment, excluded order,
// unmapped status, or an already-seen/behind event) — those are all
// legitimate, expected outcomes for a webhook receiver and are
// returned as a typed result instead, exactly so the controller can
// always respond 200 once the request has passed the secret-path
// gate (see courierWebhook.controller.ts's own comment on why retry
// storms are avoided this way).
// Version 7, Milestone 174B: minimal OrderEmailData mapper for the
// three customer-facing courier templates (courier-collected/out-for-
// delivery/delivered) — none of them read `items`, same reasoning as
// adminOrderStatus.service.ts's own toStatusChangeEmailData(). Always
// called strictly AFTER applyCourierStatusEventTransactional()'s
// transaction has committed (brief section 8/39) — a fresh, plain
// (non-tx) read of the now-genuinely-current order row.
function toCourierEmailData(order: {
  orderNumber: string;
  customerFirstName: string;
  customerLastName: string;
  customerEmail: string;
  customerPhone: string;
  total: Prisma.Decimal;
  paymentStatus: string;
  paymentMethod: string;
  deliveryMethod: string;
  deliveryFee: Prisma.Decimal;
  collectionCity: string | null;
  deliveryStreetAddress: string | null;
  deliverySuburb: string | null;
  deliveryCity: string | null;
  deliveryProvince: string | null;
  deliveryPostalCode: string | null;
  deliveryNotes: string | null;
}): OrderEmailData {
  return {
    orderNumber: order.orderNumber,
    customerFirstName: order.customerFirstName,
    customerLastName: order.customerLastName,
    customerEmail: order.customerEmail,
    customerPhone: order.customerPhone,
    total: order.total.toNumber(),
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    items: [],
    deliveryMethod: order.deliveryMethod,
    deliveryFee: order.deliveryFee.toNumber(),
    collectionCity: order.collectionCity,
    deliveryStreetAddress: order.deliveryStreetAddress,
    deliverySuburb: order.deliverySuburb,
    deliveryCity: order.deliveryCity,
    deliveryProvince: order.deliveryProvince,
    deliveryPostalCode: order.deliveryPostalCode,
    deliveryNotes: order.deliveryNotes,
  };
}

// Version 7, Milestone 174B: fires the one customer notification each
// meaningful stage transition deserves (brief section 22 — never one
// per repeated provider scan, which the rank-based idempotency this
// event already went through upstream naturally guarantees: this is
// only ever called once a genuine, non-duplicate "applied"/
// "informational" outcome has already been decided) plus the admin
// delivery-exception alert for a genuine EXCEPTION or RETURNED stage.
// Strictly AFTER the transaction has committed — see this file's own
// header comment on why courierStatusSync never enqueues from inside
// applyCourierStatusEventTransactional()'s $transaction callback.
async function notifyCourierStatusChange(outcome: CourierStatusEventOutcome, rawStatus: string | null): Promise<void> {
  if (outcome.outcome === "informational" && outcome.stage === "EXCEPTION") {
    await notificationEngine.enqueueAndSendNow({
      eventType: "ADMIN_DELIVERY_EXCEPTION",
      templateName: "admin-delivery-exception",
      recipientEmail: env.adminNotificationEmail,
      orderNumber: outcome.orderNumber,
      dedupeKey: `ADMIN_DELIVERY_EXCEPTION:${outcome.orderNumber}:${rawStatus ?? "unknown"}`,
      rendered: renderAdminDeliveryExceptionEmail({ orderNumber: outcome.orderNumber, rawCourierStatus: rawStatus ?? "unknown" }),
    });
    return;
  }

  if (outcome.outcome !== "applied") return;

  const order = await prisma.order.findUnique({
    where: { orderNumber: outcome.orderNumber },
    include: {
      shipping: { select: { trackingNumber: true, trackingUrl: true } },
      courierShipmentParts: { where: { status: "BOOKED" }, orderBy: { partIndex: "asc" }, select: { trackingNumber: true, trackingUrl: true } },
    },
  });
  if (!order) return;
  // Milestone 206.11: an order sent as separate shipments has no single
  // tracking number; its emails list every shipment's number instead.
  const partNumbers = (order.courierShipmentParts ?? []).map((p) => p.trackingNumber).filter((n): n is string => Boolean(n));
  const ownNumber = order.shipping?.trackingNumber ?? null;
  const emailData = {
    ...toCourierEmailData(order),
    trackingNumber: ownNumber ?? (partNumbers.length ? partNumbers.join(", ") : null),
    trackingUrl: ownNumber ? order.shipping?.trackingUrl ?? null : partNumbers.length === 1 ? order.courierShipmentParts![0]!.trackingUrl ?? null : null,
    trackingNumberCount: ownNumber ? 1 : partNumbers.length,
  };

  if (outcome.stage === "IN_TRANSIT" && outcome.shippingStatusChanged) {
    await notificationEngine.enqueueAndSendNow({
      eventType: "COURIER_COLLECTED",
      templateName: "courier-collected",
      recipientEmail: emailData.customerEmail,
      orderNumber: outcome.orderNumber,
      dedupeKey: `COURIER_COLLECTED:${outcome.orderNumber}`,
      rendered: renderCourierCollectedEmail(emailData),
    });
  } else if (outcome.stage === "OUT_FOR_DELIVERY" && outcome.orderStatusChanged) {
    await notificationEngine.enqueueAndSendNow({
      eventType: "OUT_FOR_DELIVERY",
      templateName: "out-for-delivery",
      recipientEmail: emailData.customerEmail,
      orderNumber: outcome.orderNumber,
      dedupeKey: `OUT_FOR_DELIVERY:${outcome.orderNumber}`,
      rendered: renderOutForDeliveryEmail(emailData),
    });
  } else if (outcome.stage === "DELIVERED" && outcome.orderStatusChanged) {
    await notificationEngine.enqueueAndSendNow({
      eventType: "DELIVERED",
      templateName: "delivered",
      recipientEmail: emailData.customerEmail,
      orderNumber: outcome.orderNumber,
      dedupeKey: `DELIVERED:${outcome.orderNumber}`,
      rendered: renderDeliveredEmail(emailData),
    });

    // Version 7, Milestone 174C, brief section 5: the authoritative
    // signal is this DELIVERED OrderStatusHistory row's own createdAt
    // — never Order.updatedAt — re-read fresh rather than assumed to
    // be "now", since this async notify step can genuinely run a
    // little after the transaction that created it actually committed.
    const deliveredHistoryRow = await prisma.orderStatusHistory.findFirst({
      where: { orderId: order.id, newStatus: OrderStatus.DELIVERED },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    void scheduleProductReviewRequestForDeliveredOrder(outcome.orderNumber, deliveredHistoryRow?.createdAt ?? new Date()).catch((error) => {
      console.warn(`[notifications] failed to schedule review request for order=${outcome.orderNumber}: ${error instanceof Error ? error.message : "Unknown error"}`);
    });
  } else if (outcome.stage === "RETURNED") {
    await notificationEngine.enqueueAndSendNow({
      eventType: "ADMIN_DELIVERY_EXCEPTION",
      templateName: "admin-delivery-exception",
      recipientEmail: env.adminNotificationEmail,
      orderNumber: outcome.orderNumber,
      dedupeKey: `ADMIN_DELIVERY_EXCEPTION:${outcome.orderNumber}:returned-to-sender`,
      rendered: renderAdminDeliveryExceptionEmail({ orderNumber: outcome.orderNumber, rawCourierStatus: rawStatus ?? "returned-to-sender" }),
    });
  }
}

function historyNote(outcome: CourierStatusEventOutcome): string {
  if (outcome.outcome === "applied") return "status updated";
  if (outcome.outcome === "parcel_delivered") return `${outcome.deliveredParcels} of ${outcome.totalParcels} parcels delivered, the order waits for the rest`;
  if (outcome.outcome === "shipment_updated") {
    return `shipment ${outcome.shipment}: ${outcome.shipmentsAtStage} of ${outcome.totalShipments} shipments at this stage${outcome.shipmentsAtStage < outcome.totalShipments ? ", the order waits for the rest" : ""}`;
  }
  return outcome.outcome.replace(/_/g, " ");
}

// Milestone 206: every courier update that matched an order is kept in
// that order's courier history, whether or not it changed a status.
async function recordCourierStatusHistory(outcome: CourierStatusEventOutcome, rawStatus: string | null): Promise<void> {
  if (!("orderNumber" in outcome) || !outcome.orderNumber) return;
  const order = await prisma.order.findUnique({ where: { orderNumber: outcome.orderNumber }, select: { id: true } });
  if (!order) return;
  const status = rawStatus?.trim() ? rawStatus.trim().toLowerCase() : "unknown";
  await recordCourierEvent({
    orderId: order.id,
    type: "COURIER_STATUS",
    source: "COURIER",
    message: `Courier update: ${status} (${historyNote(outcome)}).`,
  });
}

export async function applyCourierStatusEvent(input: CourierStatusEventInput): Promise<CourierStatusEventOutcome> {
  const outcome = await applyCourierStatusEventTransactional(input);

  void recordCourierStatusHistory(outcome, input.rawStatus).catch(() => {});

  void notifyCourierStatusChange(outcome, input.rawStatus).catch((error) => {
    console.warn(`[notifications] failed to notify courier status change: ${error instanceof Error ? error.message : "Unknown error"}`);
  });

  return outcome;
}

async function applyCourierStatusEventTransactional(input: CourierStatusEventInput): Promise<CourierStatusEventOutcome> {
  return prisma.$transaction(async (tx) => {
    const target = await resolveTrackingTarget(input.candidateIdentifiers);
    if (!target) {
      return { outcome: "unresolved_shipment" };
    }
    const shipment = target.shipment;

    // Brief section 7/8: Customer Collection and digital-only orders
    // must never enter courier tracking. In practice a Collection or
    // digital-only order never has a courierShipmentId/trackingNumber
    // in the first place (nothing in this codebase ever books a real
    // Courier Guy shipment for one), so resolveTrackingTarget()
    // already can't match one. These checks are deliberate defence in
    // depth, not the primary protection.
    if (shipment.order.deliveryMethod === "COLLECTION") {
      return { outcome: "excluded", reason: "collection" };
    }
    if (isDigitalOnlyOrder(shipment.order.items)) {
      return { outcome: "excluded", reason: "digital_only" };
    }
    // A CANCELLED/REFUNDED order must stay exactly as an admin left it
    // (Order.status and Shipping.status alike). A courier event can still
    // arrive after cancellation (cancelling an order does not cancel the
    // real shipment), so the raw status is still recorded for the admin.
    if (shipment.order.status === OrderStatus.CANCELLED || shipment.order.status === OrderStatus.REFUNDED) {
      if (input.rawStatus?.trim()) {
        const seen = { lastCourierStatus: input.rawStatus.trim().toLowerCase(), lastCourierStatusAt: new Date() };
        if (target.kind === "part") await tx.courierShipmentPart.update({ where: { id: target.part.id }, data: seen });
        else await tx.shipping.update({ where: { id: shipment.id }, data: seen });
      }
      return { outcome: "excluded", reason: "order_terminal" };
    }

    const rawStatus = input.rawStatus?.trim().toLowerCase() ?? null;
    const stage = rawStatus ? KNOWN_STATUS_STAGE[rawStatus] : undefined;
    const mentioned = new Set([...(input.mentionedReferences ?? []), ...input.candidateIdentifiers].map((ref) => ref.trim()).filter(Boolean));

    if (target.kind === "part") {
      return applyShipmentPartEvent(tx, target, input, rawStatus, stage, mentioned);
    }

    // Every code path below issues at most ONE tx.shipping.update():
    // lastCourierStatus/lastCourierStatusAt (admin visibility, always
    // safe, recorded for every rawStatus regardless of outcome) is
    // merged into the same write as any real status/deliveredAt change
    // this event also causes.
    const shippingUpdateData: ShippingUpdate = {};
    if (rawStatus) {
      shippingUpdateData.lastCourierStatus = rawStatus;
      shippingUpdateData.lastCourierStatusAt = new Date();
    }

    const shippingId = shipment.id;
    async function flushShippingUpdate(): Promise<void> {
      if (Object.keys(shippingUpdateData).length === 0) return;
      await tx.shipping.update({ where: { id: shippingId }, data: shippingUpdateData });
    }

    if (!rawStatus || !stage) {
      await flushShippingUpdate();
      return { outcome: "unmapped_status", rawStatus: rawStatus ?? "" };
    }

    if (stage === "READY_FOR_PICKUP" || stage === "EXCEPTION") {
      // Informational only. Brief section 16: admin visibility is the
      // "handling" for these, not a status change (never DELIVERED,
      // never CANCELLED automatically).
      await flushShippingUpdate();
      return { outcome: "informational", stage, orderNumber: shipment.order.orderNumber };
    }

    if (stage === "RETURNED") {
      // Brief section 17: preserve distinctly from delivered, never
      // auto-refund. Once genuinely delivered, a later "returned"
      // event for the same shipment is treated as suspect/stale rather
      // than reopening a completed order.
      if (shipment.status === FulfilmentStatus.DELIVERED || shipment.order.status === OrderStatus.DELIVERED || shipment.status === FulfilmentStatus.RETURNED) {
        await flushShippingUpdate();
        return { outcome: "no_op", stage, reason: "duplicate_or_behind" };
      }
      shippingUpdateData.status = FulfilmentStatus.RETURNED;
      await flushShippingUpdate();
      return { outcome: "applied", stage, orderNumber: shipment.order.orderNumber, orderStatusChanged: false, shippingStatusChanged: true };
    }

    // Forward-line stages: PRE_TRANSIT / IN_TRANSIT / OUT_FOR_DELIVERY / DELIVERED.
    const targetRank = STAGE_RANK[stage]!;
    const currentRank = currentStageRank(shipment.order.status, shipment.status);
    if (targetRank <= currentRank) {
      await flushShippingUpdate();
      return { outcome: "no_op", stage, reason: "duplicate_or_behind" };
    }

    // Milestone 206.11: several parcels in this one shipment, and the
    // message names only some of them as delivered.
    if (stage === "DELIVERED") {
      const parcels = parcelDeliveryState(jsonStrings(shipment.courierParcelReferences), jsonStrings(shipment.courierParcelsDelivered), mentioned);
      if (parcels.named.length) shippingUpdateData.courierParcelsDelivered = parcels.delivered;
      if (!parcels.complete) {
        await flushShippingUpdate();
        return { outcome: "parcel_delivered", orderNumber: shipment.order.orderNumber, deliveredParcels: parcels.delivered.length, totalParcels: jsonStrings(shipment.courierParcelReferences).length };
      }
    }

    const changes = await advanceOrder(tx, shipment, stage, targetRank, input.providerEventAt, shippingUpdateData);
    return { outcome: "applied", stage, orderNumber: shipment.order.orderNumber, ...changes };
  });
}

type ShippingUpdate = {
  lastCourierStatus?: string;
  lastCourierStatusAt?: Date;
  status?: FulfilmentStatus;
  deliveredAt?: Date;
  courierParcelsDelivered?: string[];
};

// Moves the order and its shipping record forward to one forward-line
// stage, in a single shipping write plus at most one audited order
// status change.
async function advanceOrder(
  tx: Prisma.TransactionClient,
  shipment: ResolvedShipping,
  stage: CourierSyncStage,
  targetRank: number,
  providerEventAt: Date | null,
  shippingUpdateData: ShippingUpdate
): Promise<{ orderStatusChanged: boolean; shippingStatusChanged: boolean }> {
  let shippingStatusChanged = false;
  let orderStatusChanged = false;

  // Shipping.status (FulfilmentStatus) reflects the highest stage ever
  // confirmed: a plain overwrite, safe to set directly to the furthest
  // point this event implies (e.g. straight to DELIVERED), unlike
  // Order.status below, which needs an audited history row.
  if (targetRank >= 3) {
    shippingUpdateData.status = FulfilmentStatus.DELIVERED;
    shippingUpdateData.deliveredAt = providerEventAt ?? new Date();
    shippingStatusChanged = true;
  } else if (targetRank >= 1 && shipment.status !== FulfilmentStatus.SHIPPED) {
    shippingUpdateData.status = FulfilmentStatus.SHIPPED;
    shippingStatusChanged = true;
  }
  if (Object.keys(shippingUpdateData).length > 0) {
    await tx.shipping.update({ where: { id: shipment.id }, data: shippingUpdateData });
  }

  // Order.status: exactly ONE audited transition per event, straight to
  // the stage this event represents (never a synthetic intermediate
  // OUT_FOR_DELIVERY row on the way to DELIVERED).
  if (stage === "OUT_FOR_DELIVERY") {
    orderStatusChanged = await applySystemOrderStatusTransition(tx, shipment.order, OrderStatus.OUT_FOR_DELIVERY);
  } else if (stage === "DELIVERED") {
    orderStatusChanged = await applySystemOrderStatusTransition(tx, shipment.order, OrderStatus.DELIVERED);
  }
  return { orderStatusChanged, shippingStatusChanged };
}

const FORWARD_STAGES: CourierSyncStage[] = ["PRE_TRANSIT", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED"];

// A shipment part's own stage as a rank: -1 when it has none yet or was
// returned (a returned shipment never counts towards the order moving on).
function partStageRank(trackingStage: string | null): number {
  const rank = trackingStage ? STAGE_RANK[trackingStage as CourierSyncStage] : undefined;
  return rank === undefined ? -1 : rank;
}

// Milestone 206.11: one shipment of an order that was sent as several
// (for example one locker shipment per parcel). The shipment records its
// own stage; the order follows the slowest shipment, and only once every
// shipment of the order is booked. So an order is marked delivered only
// when every one of its shipments has been delivered.
async function applyShipmentPartEvent(
  tx: Prisma.TransactionClient,
  target: Extract<TrackingTarget, { kind: "part" }>,
  input: CourierStatusEventInput,
  rawStatus: string | null,
  stage: CourierSyncStage | undefined,
  mentioned: Set<string>
): Promise<CourierStatusEventOutcome> {
  const { part, shipment } = target;
  const orderNumber = shipment.order.orderNumber;
  const partData: { lastCourierStatus?: string; lastCourierStatusAt?: Date; trackingStage?: string; deliveredAt?: Date; deliveredParcelReferences?: string[] } = {};
  if (rawStatus) {
    partData.lastCourierStatus = rawStatus;
    partData.lastCourierStatusAt = new Date();
  }
  async function flushPart(): Promise<void> {
    if (Object.keys(partData).length) await tx.courierShipmentPart.update({ where: { id: part.id }, data: partData });
  }

  if (!rawStatus || !stage) {
    await flushPart();
    return { outcome: "unmapped_status", rawStatus: rawStatus ?? "" };
  }
  if (stage === "READY_FOR_PICKUP" || stage === "EXCEPTION") {
    await flushPart();
    return { outcome: "informational", stage, orderNumber };
  }
  if (stage === "RETURNED") {
    if (part.trackingStage === "DELIVERED" || part.trackingStage === "RETURNED") {
      await flushPart();
      return { outcome: "no_op", stage, reason: "duplicate_or_behind" };
    }
    // The order is left as it is (its other shipments may be fine); the
    // owner is alerted (see notifyCourierStatusChange).
    partData.trackingStage = "RETURNED";
    await flushPart();
    return { outcome: "applied", stage, orderNumber, orderStatusChanged: false, shippingStatusChanged: false };
  }

  const targetRank = STAGE_RANK[stage]!;
  if (part.trackingStage === "RETURNED" || targetRank <= partStageRank(part.trackingStage)) {
    await flushPart();
    return { outcome: "no_op", stage, reason: "duplicate_or_behind" };
  }
  if (stage === "DELIVERED") {
    const parcelRefs = jsonStrings(part.parcelReferences);
    const parcels = parcelDeliveryState(parcelRefs, jsonStrings(part.deliveredParcelReferences), mentioned);
    if (parcels.named.length) partData.deliveredParcelReferences = parcels.delivered;
    if (!parcels.complete) {
      await flushPart();
      return { outcome: "parcel_delivered", orderNumber, deliveredParcels: parcels.delivered.length, totalParcels: parcelRefs.length };
    }
    partData.deliveredAt = input.providerEventAt ?? new Date();
  }
  partData.trackingStage = stage;
  await flushPart();

  const parts = await tx.courierShipmentPart.findMany({ where: { orderId: part.orderId }, select: { id: true, status: true, trackingStage: true } });
  const ranks = parts.map((p) => (p.status === "BOOKED" ? partStageRank(p.id === part.id ? stage : p.trackingStage) : -1));
  const shipmentsAtStage = ranks.filter((rank) => rank >= targetRank).length;
  const orderRank = ranks.length ? Math.min(...ranks) : -1;
  const progress = { outcome: "shipment_updated" as const, stage, orderNumber, shipment: part.partIndex, shipmentsAtStage, totalShipments: parts.length };
  if (orderRank < 0 || orderRank <= currentStageRank(shipment.order.status, shipment.status)) return progress;

  const orderStage = FORWARD_STAGES[orderRank]!;
  const changes = await advanceOrder(tx, shipment, orderStage, orderRank, input.providerEventAt, {});
  if (!changes.orderStatusChanged && !changes.shippingStatusChanged) return progress;
  return { outcome: "applied", stage: orderStage, orderNumber, ...changes };
}

function currentStageRank(orderStatus: OrderStatus, shippingStatus: FulfilmentStatus): number {
  // RETURNED is terminal (brief section 17/19): once set, no later
  // forward-line event (even a genuine "delivered") may move the
  // shipment again — reusing DELIVERED's own ceiling rank blocks every
  // forward-line comparison below (`targetRank <= currentRank`) the
  // same way an already-DELIVERED shipment blocks them.
  if (shippingStatus === FulfilmentStatus.RETURNED) return 3;
  if (shippingStatus === FulfilmentStatus.DELIVERED || orderStatus === OrderStatus.DELIVERED) return 3;
  if (orderStatus === OrderStatus.OUT_FOR_DELIVERY) return 2;
  if (shippingStatus === FulfilmentStatus.SHIPPED) return 1;
  return 0;
}
