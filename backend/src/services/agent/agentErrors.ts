// Milestone 209: errors the ChatGPT API turns into a clear message for the
// plugin (and the owner) instead of a generic server error.
import { AdminProductError } from "../adminProduct.service.js";
import { AdminProductImageError } from "../adminProductImage.service.js";
import { CampaignBriefError } from "../campaignBrief.service.js";
import { CouponError } from "../coupon.service.js";
import { ProductMeasurementError } from "../productMeasurements.service.js";
import { ProfitabilityError } from "../profitability.service.js";
import { ReportRangeError } from "../analyticsPeriod.js";
import { ProductImageStorageError } from "../supabaseStorage.service.js";
import { AgentImageError } from "./agentImage.js";

export class AgentAccessError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "AgentAccessError";
    this.statusCode = statusCode;
  }
}

// Something changed in the store between ChatGPT's request and the owner's
// approval. Nothing is changed; ChatGPT has to ask again with fresh values.
export class AgentStaleError extends AgentAccessError {
  constructor(message: string) {
    super(`${message} Nothing was changed. Ask ChatGPT to make a new request with the current values.`, 409);
    this.name = "AgentStaleError";
  }
}

const KNOWN = [AgentAccessError, AdminProductError, AdminProductImageError, CampaignBriefError, CouponError, ProductMeasurementError, ProfitabilityError, ReportRangeError, AgentImageError];

// Returns a safe message for errors raised by our own validation, or null
// for anything unexpected (which must not leak internals).
export function toAgentError(error: unknown): AgentAccessError | null {
  if (error instanceof AgentAccessError) return error;
  if (error instanceof ProductImageStorageError) return new AgentAccessError("Product image storage is not available right now. Try again later.", 503);
  if (KNOWN.some((Kind) => error instanceof Kind)) {
    const status = Number((error as { statusCode?: number }).statusCode ?? 400);
    return new AgentAccessError((error as Error).message, status >= 400 && status < 500 ? status : 400);
  }
  return null;
}
