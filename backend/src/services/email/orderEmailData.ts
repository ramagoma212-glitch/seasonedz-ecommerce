// Milestone 207: moved out of order.controller.ts so the PayFast ITN
// handler can send the admin new-order alert at the moment a provisional
// order is confirmed, using exactly the same email data as checkout.
import type { OrderOutput } from "../order.service.js";
import type { OrderEmailData } from "./email.types.js";

export function toOrderEmailData(order: OrderOutput): OrderEmailData {
  return {
    orderNumber: order.orderNumber,
    customerFirstName: order.customer.firstName,
    customerLastName: order.customer.lastName,
    customerEmail: order.customer.email,
    customerPhone: order.customer.phone,
    total: order.total,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    items: order.items.map((item) => ({
      productName: item.productName,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
      isPreorder: item.isPreorder,
      preorderReleaseAt: item.preorderReleaseAt,
      preorderDiscountAmount: item.preorderDiscountAmount,
      variantLabel: item.variantLabel,
    })),
    deliveryMethod: order.deliveryMethod,
    deliveryFee: order.deliveryFee,
    collectionCity: order.collectionCity,
    deliveryStreetAddress: order.deliveryAddress?.streetAddress ?? null,
    deliverySuburb: order.deliveryAddress?.suburb ?? null,
    deliveryCity: order.deliveryAddress?.city ?? null,
    deliveryProvince: order.deliveryAddress?.province ?? null,
    deliveryPostalCode: order.deliveryAddress?.postalCode ?? null,
    deliveryNotes: order.deliveryAddress?.deliveryNotes ?? null,
    // Version 7, Milestone 152: known at order-creation time, safe on both
    // the order-created customer email and the admin new-order alert.
    hasDigitalItems: order.items.some((item) => item.productType === "DIGITAL"),
    containsPreorder: order.containsPreorder,
    latestPreorderReleaseAt: order.latestPreorderReleaseAt,
  };
}
