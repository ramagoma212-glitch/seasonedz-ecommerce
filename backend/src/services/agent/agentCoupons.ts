// Milestone 209: coupon requests from ChatGPT (moved here unchanged from
// agentAccess.service.ts in phase 2, which still re-exports them).
import { normalizeCouponCode } from "../coupon.service.js";
import { AgentAccessError } from "./agentErrors.js";

// Business safety limits for coupons requested through ChatGPT. Anything
// outside them must be created in Seasonedz Admin directly.
export const COUPON_REQUEST_LIMITS = {
  maxPercentage: 50,
  maxFixedAmount: 200,
  maxValidityDays: 90,
  maxTotalUses: 500,
  maxUsesPerCustomer: 5,
} as const;

export interface CouponRequestPayload {
  code: string;
  description: string | null;
  discountType: "PERCENTAGE" | "FIXED_AMOUNT";
  discountValue: number;
  expiresAt: string;
  maxTotalUses: number;
  maxUsesPerCustomer: number;
  minimumOrderSubtotal: number | null;
  freeDelivery: boolean;
}

const L = COUPON_REQUEST_LIMITS;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Pure: shape, business safety limits and a readable summary.
export function validateCouponRequest(raw: unknown, now = new Date()): { payload: CouponRequestPayload; summary: string } {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const code = typeof b.code === "string" ? normalizeCouponCode(b.code) : "";
  if (!/^[A-Z0-9_-]{3,32}$/.test(code)) throw new AgentAccessError("Coupon code must be 3 to 32 letters, numbers, hyphens or underscores.");
  const description = typeof b.description === "string" && b.description.trim() ? b.description.trim().slice(0, 200) : null;
  const discountType = b.discountType;
  if (discountType !== "PERCENTAGE" && discountType !== "FIXED_AMOUNT") throw new AgentAccessError("discountType must be PERCENTAGE or FIXED_AMOUNT.");
  const discountValue = Number(b.discountValue);
  if (!Number.isFinite(discountValue) || discountValue <= 0) throw new AgentAccessError("discountValue must be a number above 0.");
  if (Math.abs(discountValue * 100 - Math.round(discountValue * 100)) > 1e-6) throw new AgentAccessError("discountValue can have at most two decimals.");
  if (discountType === "PERCENTAGE" && discountValue > L.maxPercentage) throw new AgentAccessError(`Through ChatGPT a coupon can give at most ${L.maxPercentage}% off. Create larger discounts in Seasonedz Admin.`);
  if (discountType === "FIXED_AMOUNT" && discountValue > L.maxFixedAmount) throw new AgentAccessError(`Through ChatGPT a coupon can give at most R${L.maxFixedAmount} off. Create larger discounts in Seasonedz Admin.`);
  const expires = typeof b.expiresAt === "string" && DATE_RE.test(b.expiresAt) ? b.expiresAt : "";
  const expiryInstant = expires ? new Date(`${expires}T21:59:59.000Z`) : null; // end of that day, South African time
  if (!expiryInstant || Number.isNaN(expiryInstant.getTime()) || expiryInstant.toISOString().slice(0, 10) !== expires) throw new AgentAccessError("expiresAt is required, as YYYY-MM-DD.");
  if (expiryInstant <= now) throw new AgentAccessError("expiresAt must be in the future.");
  if (expiryInstant.getTime() - now.getTime() > L.maxValidityDays * 24 * 60 * 60 * 1000) throw new AgentAccessError(`Through ChatGPT a coupon can run for at most ${L.maxValidityDays} days.`);
  const maxTotalUses = Number(b.maxTotalUses);
  if (!Number.isInteger(maxTotalUses) || maxTotalUses < 1 || maxTotalUses > L.maxTotalUses) throw new AgentAccessError(`maxTotalUses is required, between 1 and ${L.maxTotalUses}.`);
  const maxUsesPerCustomer = b.maxUsesPerCustomer === undefined ? 1 : Number(b.maxUsesPerCustomer);
  if (!Number.isInteger(maxUsesPerCustomer) || maxUsesPerCustomer < 1 || maxUsesPerCustomer > L.maxUsesPerCustomer) throw new AgentAccessError(`maxUsesPerCustomer must be between 1 and ${L.maxUsesPerCustomer}.`);
  const minimumOrderSubtotal = b.minimumOrderSubtotal === undefined || b.minimumOrderSubtotal === null ? null : Number(b.minimumOrderSubtotal);
  if (minimumOrderSubtotal !== null && (!Number.isFinite(minimumOrderSubtotal) || minimumOrderSubtotal < 0 || minimumOrderSubtotal > 100000)) throw new AgentAccessError("minimumOrderSubtotal must be a number of rand, 0 or more.");
  const freeDelivery = b.freeDelivery === true;

  const payload: CouponRequestPayload = { code, description, discountType, discountValue, expiresAt: expires, maxTotalUses, maxUsesPerCustomer, minimumOrderSubtotal, freeDelivery };
  const value = discountType === "PERCENTAGE" ? `${discountValue}% off` : `R${discountValue.toFixed(2)} off`;
  const summary = [
    `Coupon ${code}: ${value}${freeDelivery ? " plus free delivery" : ""}`,
    minimumOrderSubtotal ? `on orders of R${minimumOrderSubtotal.toFixed(2)} or more` : null,
    `valid until ${expires}`,
    `${maxTotalUses} uses in total, ${maxUsesPerCustomer} per customer`,
  ]
    .filter(Boolean)
    .join(", ");
  return { payload, summary: `${summary}.` };
}
