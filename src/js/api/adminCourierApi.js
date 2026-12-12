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
export const searchLockersAdmin = (query) => adminRequest(`/admin/courier/lockers?q=${encodeURIComponent(query)}`, { method: "GET" });

export const getCourierSettings = () => adminRequest("/admin/courier/settings", { method: "GET" });
export const updateCourierSettings = (payload) => adminRequest("/admin/courier/settings", { method: "PUT", body: JSON.stringify(payload) });
export const listPackagingProfiles = () => adminRequest("/admin/courier/packaging-profiles", { method: "GET" });
export const createPackagingProfile = (payload) => post("/admin/courier/packaging-profiles", payload);
export const updatePackagingProfile = (id, payload) =>
  adminRequest(`/admin/courier/packaging-profiles/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(payload) });
export const getCourierCosts = (month) => adminRequest(`/admin/courier/costs${month ? `?month=${encodeURIComponent(month)}` : ""}`, { method: "GET" });

// The waybill may come back as a PDF or as a JSON link, so this one call
// can't use adminRequest's JSON-only parsing.
export async function openWaybill(orderNumber) {
  let response;
  try {
    response = await fetch(`${ADMIN_API_BASE_URL}${orderPath(orderNumber)}/courier/waybill`, { credentials: "include" });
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

export const listProductMeasurements = () => adminRequest("/admin/courier/product-measurements", { method: "GET" });
export const updateProductMeasurements = (kind, id, payload) =>
  adminRequest(`/admin/courier/product-measurements/${kind === "variant" ? "variants" : "products"}/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(payload) });
