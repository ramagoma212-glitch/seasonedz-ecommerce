// Milestone 207: what happens once a payment is verified and an order
// becomes a genuine, confirmed order. Shared by the PayFast ITN handler
// and the Admin "accept this late payment" action so both behave the
// same way. Each step is idempotent (dedupe keys, the fulfilment
// preparation's own "already prepared" check), never throws, and is only
// ever reached after the confirmation itself has committed.
import { ProductType } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { env } from "../config/env.js";
import { preferredFrontendBaseUrl } from "../utils/frontendUrl.js";
import * as notificationEngine from "./notificationEngine.service.js";
import { getOrderByNumber } from "./order.service.js";
import { toOrderEmailData } from "./email/orderEmailData.js";
import { renderAdminNewOrderEmail, renderPaymentConfirmedEmail } from "./email/emailTemplates.js";
import { createGuestDownloadToken } from "./digitalDownload.service.js";
import { scheduleProductReviewRequestForDigitalOrder } from "./productReviewRequest.service.js";
import { prepareFulfilmentForPaidOrder } from "./packaging.service.js";
import { markCheckoutIntentRecovered } from "./checkoutIntent.service.js";

export interface ConfirmationOptions {
  // The PayFast ITN handler sends its own payment-received email (with the
  // guest download link) for every order, so it skips that step here.
  skipPaymentReceivedEmail?: boolean;
}

export async function afterProvisionalOrderConfirmed(orderNumber: string, options: ConfirmationOptions = {}): Promise<void> {
  try {
    const order = await getOrderByNumber(orderNumber);
    if (!order || order.paymentStatus !== "PAID") return;
    const emailData = toOrderEmailData(order);

    if (!options.skipPaymentReceivedEmail) {
      const row = await prisma.order.findUnique({ where: { orderNumber }, select: { id: true, customerId: true, items: { select: { productType: true } } } });
      const hasDigitalItems = Boolean(row?.items.some((item) => item.productType === ProductType.DIGITAL));
      let guestDownloadUrl: string | undefined;
      if (row && hasDigitalItems && !row.customerId) {
        try {
          guestDownloadUrl = `${preferredFrontendBaseUrl()}/download/${await createGuestDownloadToken(row.id)}`;
        } catch {
          // A missing link is safer than failing the confirmation.
        }
      }
      void notificationEngine
        .enqueueAndSendNow({
          eventType: "PAYMENT_RECEIVED",
          templateName: "payment-confirmed",
          recipientEmail: emailData.customerEmail,
          orderNumber,
          dedupeKey: `PAYMENT_RECEIVED:${orderNumber}`,
          rendered: renderPaymentConfirmedEmail({ ...emailData, hasDigitalItems, guestDownloadUrl }),
        })
        .catch(() => {});
      void scheduleProductReviewRequestForDigitalOrder(orderNumber, new Date()).catch(() => {});
      void prepareFulfilmentForPaidOrder(orderNumber).catch(() => {});
    }

    // A provisional order told nobody at creation. The store hears about
    // it now, once, with the full item list.
    void notificationEngine
      .enqueueAndSendNow({
        eventType: "ADMIN_NEW_ORDER",
        templateName: "admin-new-order",
        recipientEmail: env.adminNotificationEmail,
        orderNumber,
        dedupeKey: `ADMIN_NEW_ORDER:${orderNumber}`,
        rendered: renderAdminNewOrderEmail(emailData),
      })
      .catch(() => {});
    void markCheckoutIntentRecovered(emailData.customerEmail).catch(() => {});
  } catch (error) {
    console.warn(`[checkout] post-confirmation steps failed for order=${orderNumber}: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}
