// Milestone 208: advertising spend entered by an admin from each
// platform's own billing (no advertising platform is connected). Used only
// to show advertising return next to revenue the website could attribute.

import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import type { DateSpan } from "./analyticsPeriod.js";

export const AD_PLATFORMS = ["GOOGLE_ADS", "FACEBOOK", "INSTAGRAM", "TIKTOK", "OTHER"] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];
export const AD_PLATFORM_LABELS: Record<AdPlatform, string> = {
  GOOGLE_ADS: "Google Ads",
  FACEBOOK: "Facebook",
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  OTHER: "Other",
};

const AMOUNT_MAX = 1_000_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class MarketingSpendError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "MarketingSpendError";
    this.statusCode = statusCode;
  }
}

export interface MarketingSpendInput {
  spendDate: Date;
  platform: AdPlatform;
  campaign: string | null;
  amount: Prisma.Decimal;
  notes: string | null;
}

function text(value: unknown, max: number, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new MarketingSpendError(`${label} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new MarketingSpendError(`${label} can be at most ${max} characters.`);
  return trimmed ? trimmed : null;
}

export function validateMarketingSpend(raw: unknown, now: Date = new Date()): MarketingSpendInput {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const date = typeof body.spendDate === "string" ? body.spendDate.trim() : "";
  const parsed = DATE_RE.test(date) ? new Date(`${date}T00:00:00.000Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new MarketingSpendError("Choose the date the money was spent.");
  if (parsed.getTime() > now.getTime() + 2 * 24 * 60 * 60 * 1000) throw new MarketingSpendError("The date cannot be in the future.");
  if (date < "2020-01-01") throw new MarketingSpendError("The date is too far in the past.");

  if (!AD_PLATFORMS.includes(body.platform as AdPlatform)) throw new MarketingSpendError("Choose the advertising platform.");

  const amountValue = typeof body.amount === "number" ? body.amount : typeof body.amount === "string" ? Number(body.amount.trim().replace(",", ".")) : NaN;
  if (!Number.isFinite(amountValue) || amountValue <= 0 || amountValue > AMOUNT_MAX) throw new MarketingSpendError(`Enter the amount spent, between R0.01 and R${AMOUNT_MAX.toLocaleString("en-ZA")}.`);
  if (Math.abs(amountValue * 100 - Math.round(amountValue * 100)) > 1e-6) throw new MarketingSpendError("The amount can have at most two decimals (cents).");

  return {
    spendDate: parsed,
    platform: body.platform as AdPlatform,
    campaign: text(body.campaign, 150, "Campaign")?.toLowerCase() ?? null,
    amount: new Prisma.Decimal(amountValue.toFixed(2)),
    notes: text(body.notes, 500, "Notes"),
  };
}

export interface MarketingSpendView {
  id: string;
  spendDate: string;
  platform: AdPlatform;
  platformLabel: string;
  campaign: string | null;
  amount: number;
  notes: string | null;
  createdByAdminEmail: string;
}

function toView(row: { id: string; spendDate: Date; platform: string; campaign: string | null; amount: Prisma.Decimal; notes: string | null; createdByAdminEmail: string }): MarketingSpendView {
  const platform = (AD_PLATFORMS.includes(row.platform as AdPlatform) ? row.platform : "OTHER") as AdPlatform;
  return {
    id: row.id,
    spendDate: row.spendDate.toISOString().slice(0, 10),
    platform,
    platformLabel: AD_PLATFORM_LABELS[platform],
    campaign: row.campaign,
    amount: row.amount.toNumber(),
    notes: row.notes,
    createdByAdminEmail: row.createdByAdminEmail,
  };
}

// spendDate is a calendar date (stored as UTC midnight of that date).
const dateWhere = (range: Pick<DateSpan, "from" | "to">) => ({ spendDate: { gte: new Date(`${range.from}T00:00:00.000Z`), lte: new Date(`${range.to}T00:00:00.000Z`) } });

export async function listMarketingSpend(range: Pick<DateSpan, "from" | "to">): Promise<MarketingSpendView[]> {
  const rows = await prisma.marketingSpend.findMany({ where: dateWhere(range), orderBy: [{ spendDate: "desc" }, { createdAt: "desc" }] });
  return rows.map(toView);
}

export async function createMarketingSpend(raw: unknown, adminEmail: string): Promise<MarketingSpendView> {
  const input = validateMarketingSpend(raw);
  return toView(await prisma.marketingSpend.create({ data: { ...input, createdByAdminEmail: adminEmail } }));
}

export async function updateMarketingSpend(id: string, raw: unknown): Promise<MarketingSpendView> {
  const input = validateMarketingSpend(raw);
  const existing = await prisma.marketingSpend.findUnique({ where: { id } });
  if (!existing) throw new MarketingSpendError("That spend entry no longer exists.", 404);
  return toView(await prisma.marketingSpend.update({ where: { id }, data: input }));
}

export async function deleteMarketingSpend(id: string): Promise<void> {
  const result = await prisma.marketingSpend.deleteMany({ where: { id } });
  if (result.count === 0) throw new MarketingSpendError("That spend entry no longer exists.", 404);
}
