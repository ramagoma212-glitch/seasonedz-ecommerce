// Milestone 206.7: product costs and profit report. ADMIN role only:
// staff accounts can't see or change costs. Nothing here changes a
// customer price, delivery fee or free-delivery threshold.

import type { NextFunction, Request, Response } from "express";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import { ProfitabilityError, getProfitReport, listProductCosts, updateProductCost, updateVariantCost } from "../services/profitability.service.js";

function adminOnly(work: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.adminUser) {
        sendError(res, { message: "Authentication required.", statusCode: 401 });
        return;
      }
      if (req.adminUser.role !== "ADMIN") {
        sendError(res, { message: "Only an admin can see or change product costs and profit.", statusCode: 403 });
        return;
      }
      await work(req, res);
    } catch (error) {
      if (error instanceof ProfitabilityError) {
        sendError(res, { message: error.message, statusCode: error.statusCode });
        return;
      }
      next(error);
    }
  };
}

const body = (req: Request) => (req.body ?? {}) as Record<string, unknown>;

export const listProductCostsHandler = adminOnly(async (_req, res) => {
  sendSuccess(res, { message: "Product costs retrieved", data: await listProductCosts() });
});

export const updateProductCostHandler = adminOnly(async (req, res) => {
  const result = await updateProductCost(String(req.params.id ?? ""), body(req));
  sendSuccess(res, { message: "Cost saved. Customer prices are unchanged.", data: result });
});

export const updateVariantCostHandler = adminOnly(async (req, res) => {
  const result = await updateVariantCost(String(req.params.id ?? ""), body(req));
  sendSuccess(res, { message: "Cost saved. Customer prices are unchanged.", data: result });
});

export const profitReportHandler = adminOnly(async (req, res) => {
  sendSuccess(res, { message: "Profit report retrieved", data: await getProfitReport(req.query.period) });
});
