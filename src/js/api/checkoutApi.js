// Milestone 207: provisional checkout status and "try again". The checkout
// token is sent in the request body (never in a URL).
import { apiPost } from "../apiClient.js";

export function getCheckoutStatus(orderNumber, checkoutToken, returned = null) {
  return apiPost(`/checkout/${encodeURIComponent(orderNumber)}/status`, { checkoutToken, ...(returned ? { returned } : {}) });
}

export function releaseCheckout(orderNumber, checkoutToken) {
  return apiPost(`/checkout/${encodeURIComponent(orderNumber)}/release`, { checkoutToken });
}
