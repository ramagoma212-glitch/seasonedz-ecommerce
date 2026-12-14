// Milestone 206: admin courier and fulfilment API calls.

import { adminRequest, ADMIN_API_BASE_URL } from "./adminApiClient.js";
import { ApiError, ApiUnavailableError } from "../apiClient.js";

const orderPath = (orderNumber) => `/admin/orders/${encodeURIComponent(orderNumber)}`;
const post = (path, payload = {}) => adminRequest(path, { method: "POST", body: JSON.stringify(payload) });

export const recordParcel = (orderNumber, payload) => post(`${orderPath(orderNumber)}/fulfilment/parcel`, payload);
export const recalculatePackaging = (orderNumber) => post(`${orderPath(orderNumber)}/fulfilment/auto-packaging`);
export const markReadyForCollection = (orderNumber) => post(`${orderPath(orderNumber)}/fulfilment/ready-for-collection`);
export const reconcileBooking = (orderNumber, payload) => post(`${orderPath(orderNumber)}/courier/reconcile`, payload);
export const setOrderLocker = (orderNumber, payload) => post(`${orderPath(orderNumber)}/courier/locker`, payload);
export const getCourierQuote = (orderNumber) => post(`${orderPath(orderNumber)}/courier/quote`);
export const bookCourier = (orderNumber, payload) => post(`${orderPath(orderNumber)}/courier/book`, payload);
// Milestone 206.3: staff choose which items go in which flyer, or go back
// to the automatic plan.
export const saveParcelAllocation = (orderNumber, allocation) => post(`${orderPath(orderNumber)}/fulfilment/parcel-allocation`, { allocation });
export const resetParcelAllocation = (orderNumber) => post(`${orderPath(orderNumber)}/fulfilment/parcel-allocation`, { reset: true });
export const searchLockersAdmin = (query) => adminRequest(`/admin/courier/lockers?q=${encodeURIComponent(query)}`, { method: "GET" });

export const getCourierSettings = () => adminRequest("/admin/courier/settings", { method: "GET" });
export const updateCourierSettings = (payload) => adminRequest("/admin/courier/settings", { method: "PUT", body: JSON.stringify(payload) });
export const listPackagingProfiles = () => adminRequest("/admin/courier/packaging-profiles", { method: "GET" });
export const createPackagingProfile = (payload) => post("/admin/courier/packaging-profiles", payload);
export const updatePackagingProfile = (id, payload) =>
  adminRequest(`/admin/courier/packaging-profiles/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(payload) });
// Milestone 206.5: owner test quote (prices only, nothing booked or saved).
export const courierTestQuote = (payload) => post("/admin/courier/test-quote", payload);
export const getCourierCosts = (month) => adminRequest(`/admin/courier/costs${month ? `?month=${encodeURIComponent(month)}` : ""}`, { method: "GET" });

// The waybill may come back as a PDF or as a JSON link, so this one call
// can't use adminRequest's JSON-only parsing. A split locker order has one
// waybill per shipment, chosen with part (1, 2, ...).
export async function openWaybill(orderNumber, part) {
  let response;
  const query = part ? `?part=${encodeURIComponent(part)}` : "";
  try {
    response = await fetch(`${ADMIN_API_BASE_URL}${orderPath(orderNumber)}/courier/waybill${query}`, { credentials: "include" });
  } catch {
    throw new ApiUnavailableError();
  }
  const contentType = response.headers.get("content-type") || "";
  if (response.ok && contentType.includes("application/pdf")) {
    const blob = await response.blob();
    return { url: URL.createObjectURL(blob), isBlob: true };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) throw new ApiError(body?.message || "Could not open the waybill.", { status: response.status, errors: body?.errors });
  return { url: body?.data?.url, isBlob: false };
}

// Milestone 206.8: owner courier checks (read-only, ADMIN only).
export const getCourierChecks = () => adminRequest("/admin/courier/checks", { method: "GET" });
export const checkPickupPoints = (search, type) =>
  adminRequest(`/admin/courier/checks/pickup-points?search=${encodeURIComponent(search)}&type=${encodeURIComponent(type || "locker")}`, { method: "GET" });
export const checkTracking = (reference) => adminRequest(`/admin/courier/checks/tracking?reference=${encodeURIComponent(reference)}`, { method: "GET" });
// Milestone 206.9: checkout's own locker search and the saved locker
// fields, previewed by the owner while the checkout picker is off.
export const previewCheckoutLockers = (q) => adminRequest(`/admin/courier/checks/checkout-lockers?q=${encodeURIComponent(q)}`, { method: "GET" });
export const previewLockerSelection = (lockerPickupPoint) => post("/admin/courier/checks/locker-selection", { lockerPickupPoint });
export const setTrackingMode = (observeOnly) => adminRequest("/admin/courier/checks/tracking-mode", { method: "PUT", body: JSON.stringify({ observeOnly }) });
// Milestone 206.13: release automatic booking after the pilot shipment, or pause it.
// Milestone 206.15: the emergency Pause button, and Resume.
export const setAutomaticBookingPaused = (paused) => adminRequest("/admin/courier/automation", { method: "PUT", body: JSON.stringify({ paused }) });

// Same PDF-or-link handling as openWaybill, for a shipment booked in the
// Courier Guy portal (looked up by its shipment number).
export async function openCheckWaybill(shipmentId) {
  let response;
  try {
    response = await fetch(`${ADMIN_API_BASE_URL}/admin/courier/checks/waybill?shipmentId=${encodeURIComponent(shipmentId)}`, { credentials: "include" });
  } catch {
    throw new ApiUnavailableError();
  }
  const contentType = response.headers.get("content-type") || "";
  if (response.ok && contentType.includes("application/pdf")) {
    const blob = await response.blob();
    return { url: URL.createObjectURL(blob), isBlob: true, status: response.status };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) throw new ApiError(body?.message || "Could not open the waybill.", { status: response.status, errors: body?.errors });
  return { url: body?.data?.url, isBlob: false, status: response.status };
}

export const listProductMeasurements = () => adminRequest("/admin/courier/product-measurements", { method: "GET" });
export const updateProductMeasurements = (kind, id, payload) =>
  adminRequest(`/admin/courier/product-measurements/${kind === "variant" ? "variants" : "products"}/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(payload) });
