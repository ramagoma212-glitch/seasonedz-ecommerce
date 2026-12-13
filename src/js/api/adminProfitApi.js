// Milestone 206.7: internal product costs and profit (ADMIN role only).

import { adminRequest } from "./adminApiClient.js";

export const listProductCosts = () => adminRequest("/admin/profitability/costs", { method: "GET" });

export const updateProductCost = (kind, id, costPrice) =>
  adminRequest(`/admin/profitability/costs/${kind === "variant" ? "variants" : "products"}/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ costPrice }),
  });

export const getProfitReport = (period) => adminRequest(`/admin/profitability/report?period=${encodeURIComponent(period || "")}`, { method: "GET" });
