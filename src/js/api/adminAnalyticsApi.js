// Milestone 208: business analytics (ADMIN role only).
import { adminRequest } from "./adminApiClient.js";

function periodQuery({ period, from, to } = {}) {
  const params = new URLSearchParams();
  if (period) params.set("period", period);
  if (period === "custom") {
    if (from) params.set("from", from);
    if (to) params.set("to", to);
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export const getAnalyticsReport = (tab, range) => adminRequest(`/admin/analytics/${encodeURIComponent(tab)}${periodQuery(range)}`, { method: "GET" });
export const getAnalyticsStatus = () => adminRequest("/admin/analytics/status", { method: "GET" });
export const getWeeklySummary = () => adminRequest("/admin/analytics/weekly", { method: "GET" });
export const createAdSpend = (entry) => adminRequest("/admin/analytics/ad-spend", { method: "POST", body: JSON.stringify(entry) });
export const deleteAdSpend = (id) => adminRequest(`/admin/analytics/ad-spend/${encodeURIComponent(id)}`, { method: "DELETE" });
