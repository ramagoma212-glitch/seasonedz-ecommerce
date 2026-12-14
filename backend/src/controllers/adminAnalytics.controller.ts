// Milestone 208: business analytics. ADMIN role only (like Profit): staff
// accounts cannot see revenue, costs or margins. Every report is read-only
// except the manual advertising spend entries.

import type { NextFunction, Request, Response } from "express";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import { ReportRangeError } from "../services/analyticsPeriod.js";
import { MarketingSpendError, createMarketingSpend, deleteMarketingSpend, listMarketingSpend, updateMarketingSpend } from "../services/marketingSpend.service.js";
import { getAnalyticsStatus, getCheckout, getDelivery, getMarketing, getOverview, getProducts, getSales, getWeeklySummary, rangeFromQuery } from "../services/analytics.service.js";

function adminOnly(work: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.adminUser) {
        sendError(res, { message: "Authentication required.", statusCode: 401 });
        return;
      }
      if (req.adminUser.role !== "ADMIN") {
        sendError(res, { message: "Only an admin can see business analytics.", statusCode: 403 });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      await work(req, res);
    } catch (error) {
      if (error instanceof ReportRangeError || error instanceof MarketingSpendError) {
        sendError(res, { message: error.message, statusCode: error.statusCode });
        return;
      }
      next(error);
    }
  };
}

const query = (req: Request) => req.query as Record<string, unknown>;
const body = (req: Request) => (req.body ?? {}) as Record<string, unknown>;

const report = (name: string, build: (req: Request) => Promise<unknown>) =>
  adminOnly(async (req, res) => {
    sendSuccess(res, { message: `${name} retrieved`, data: await build(req) });
  });

export const analyticsStatusHandler = report("Analytics status", () => getAnalyticsStatus());
export const analyticsOverviewHandler = report("Overview", (req) => getOverview(rangeFromQuery(query(req))));
export const analyticsSalesHandler = report("Sales", (req) => getSales(rangeFromQuery(query(req))));
export const analyticsProductsHandler = report("Products", (req) => getProducts(rangeFromQuery(query(req))));
export const analyticsMarketingHandler = report("Marketing", (req) => getMarketing(rangeFromQuery(query(req))));
export const analyticsCheckoutHandler = report("Checkout", (req) => getCheckout(rangeFromQuery(query(req))));
export const analyticsDeliveryHandler = report("Delivery and profit", (req) => getDelivery(rangeFromQuery(query(req))));
export const analyticsWeeklyHandler = report("Weekly summary", () => getWeeklySummary());
export const listAdSpendHandler = report("Advertising spend", (req) => listMarketingSpend(rangeFromQuery(query(req))));

export const createAdSpendHandler = adminOnly(async (req, res) => {
  const entry = await createMarketingSpend(body(req), req.adminUser!.email);
  sendSuccess(res, { message: "Advertising spend saved.", data: entry, statusCode: 201 });
});

export const updateAdSpendHandler = adminOnly(async (req, res) => {
  const entry = await updateMarketingSpend(String(req.params.id ?? ""), body(req));
  sendSuccess(res, { message: "Advertising spend updated.", data: entry });
});

export const deleteAdSpendHandler = adminOnly(async (req, res) => {
  await deleteMarketingSpend(String(req.params.id ?? ""));
  sendSuccess(res, { message: "Advertising spend deleted.", data: null });
});
