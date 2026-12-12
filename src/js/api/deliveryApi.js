// Milestone 205: public, read-only delivery fee/threshold settings —
// used by the cart (free-delivery progress bar) and product pages
// (per-product delivery line) to show the REAL, currently-configured
// fee amounts, never a hardcoded figure that could silently drift from
// what the admin actually set in Delivery Settings. Mirrors
// preorderApi.js's getPublicPreorderSettings() exactly.

import { apiGet } from "../apiClient.js";

export function getPublicDeliverySettings() {
  return apiGet("/delivery/settings");
}

// Milestone 206: checkout locker picker (only used when the server says
// it is switched on).
export function getLockerAvailability() {
  return apiGet("/delivery/lockers/availability");
}

export function searchLockers(query) {
  return apiGet(`/delivery/lockers?q=${encodeURIComponent(query)}`);
}
