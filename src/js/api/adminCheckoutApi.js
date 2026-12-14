// Milestone 207: Admin checkout lifecycle API (settings, payment exceptions,
// abandoned checkouts, per-order checkout detail, test orders).
import { adminRequest } from "./adminApiClient.js";

const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });

export function getCheckoutSettings() {
  return adminRequest("/admin/checkout/settings", { method: "GET" });
}

export function updateCheckoutSettings(changes) {
  return adminRequest("/admin/checkout/settings", json("PATCH", changes));
}

export function verifyPayfastLookup() {
  return adminRequest("/admin/checkout/payfast-lookup/verify", json("POST", {}));
}

export function getPaymentExceptions(status = "OPEN") {
  return adminRequest(`/admin/checkout/exceptions?status=${encodeURIComponent(status)}`, { method: "GET" });
}

export function acceptPaymentException(id, note) {
  return adminRequest(`/admin/checkout/exceptions/${encodeURIComponent(id)}/accept`, json("POST", { note }));
}

export function resolvePaymentException(id, note) {
  return adminRequest(`/admin/checkout/exceptions/${encodeURIComponent(id)}/resolve`, json("POST", { note }));
}

export function confirmAttemptNotPaid(reference, note) {
  return adminRequest(`/admin/checkout/attempts/${encodeURIComponent(reference)}/not-paid`, json("POST", { note }));
}

export function getAbandonedCheckouts() {
  return adminRequest("/admin/checkout/abandoned", { method: "GET" });
}

export function getOrderCheckoutDetail(orderNumber) {
  return adminRequest(`/admin/checkout/orders/${encodeURIComponent(orderNumber)}`, { method: "GET" });
}

export function setTestOrder(orderNumber, isTest, note) {
  return adminRequest(`/admin/checkout/orders/${encodeURIComponent(orderNumber)}/test-order`, json("POST", { isTest, note }));
}
