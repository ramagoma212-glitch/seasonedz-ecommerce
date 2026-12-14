// Milestone 209: ChatGPT connection (proof of concept).
//
// A ChatGPT plugin (hosted on ChatGPT Sites) calls /api/agent/v1 from its
// server code with an access key. The key:
//   - is created by an admin in Seasonedz Admin and shown once; only its
//     SHA-256 hash is stored;
//   - carries individual permissions (AGENT_SCOPES) and can be revoked at
//     any moment, taking effect on the next call;
//   - can only READ or REQUEST. A requested change (here: a new coupon)
//     does nothing until an admin approves it in Seasonedz Admin after
//     their own password and one-time-code login. So even a leaked key,
//     or a plugin endpoint someone else could reach, cannot change the
//     store on its own.
// Every call and every admin decision is written to AgentAuditLog.
// No customer data is exposed by this proof of concept.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { CouponError, createCoupon, normalizeCouponCode } from "./coupon.service.js";

export const AGENT_SCOPES = {
  "coupons:read": "View coupons",
  "coupons:request": "Request new coupons (each needs your approval in Admin)",
} as const;
export type AgentScope = keyof typeof AGENT_SCOPES;

const KEY_PREFIX = "sz_agent_";
const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_EXPIRY_DAYS = 365;

// Business safety limits for coupons requested through ChatGPT. Anything
// outside them must be created in Seasonedz Admin directly.
export const COUPON_REQUEST_LIMITS = {
  maxPercentage: 50,
  maxFixedAmount: 200,
  maxValidityDays: 90,
  maxTotalUses: 500,
  maxUsesPerCustomer: 5,
} as const;

export class AgentAccessError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "AgentAccessError";
    this.statusCode = statusCode;
  }
}

export const hashAgentKey = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");

export interface AuthenticatedAgentKey {
  id: string;
  name: string;
  scopes: AgentScope[];
}

// --- Audit ------------------------------------------------------------------------------

export async function recordAgentAudit(entry: { keyId?: string | null; actor: string; action: string; target?: string | null; outcome: "OK" | "DENIED" | "ERROR"; detail?: Prisma.InputJsonValue; ipAddress?: string | null }): Promise<void> {
  try {
    await prisma.agentAuditLog.create({
      data: { keyId: entry.keyId ?? null, actor: entry.actor.slice(0, 200), action: entry.action.slice(0, 100), target: entry.target?.slice(0, 200) ?? null, outcome: entry.outcome, detail: entry.detail ?? Prisma.JsonNull, ipAddress: entry.ipAddress?.slice(0, 64) ?? null },
    });
  } catch {
    // An audit write failure must never break the request it describes.
  }
}

// --- Keys (Admin) -----------------------------------------------------------------------

export interface AgentKeyView {
  id: string;
  name: string;
  keyEnding: string;
  scopes: string[];
  createdByAdminEmail: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  status: "ACTIVE" | "REVOKED" | "EXPIRED";
}

function keyView(k: { id: string; name: string; keyLast4: string; scopes: string[]; createdByAdminEmail: string; createdAt: Date; expiresAt: Date | null; lastUsedAt: Date | null; revokedAt: Date | null }, now = new Date()): AgentKeyView {
  return {
    id: k.id,
    name: k.name,
    keyEnding: k.keyLast4,
    scopes: k.scopes,
    createdByAdminEmail: k.createdByAdminEmail,
    createdAt: k.createdAt,
    expiresAt: k.expiresAt,
    lastUsedAt: k.lastUsedAt,
    revokedAt: k.revokedAt,
    status: k.revokedAt ? "REVOKED" : k.expiresAt && k.expiresAt <= now ? "EXPIRED" : "ACTIVE",
  };
}

export async function listAgentKeys(): Promise<AgentKeyView[]> {
  const keys = await prisma.agentAccessKey.findMany({ orderBy: { createdAt: "desc" } });
  return keys.map((k) => keyView(k));
}

export function validateNewKey(raw: unknown): { name: string; scopes: AgentScope[]; expiresInDays: number } {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 3 || name.length > 60) throw new AgentAccessError("Give the key a name of 3 to 60 characters, for example \"ChatGPT Sites plugin\".");
  const scopes = Array.isArray(body.scopes) ? [...new Set(body.scopes.filter((s): s is AgentScope => typeof s === "string" && s in AGENT_SCOPES))] : [];
  if (!scopes.length) throw new AgentAccessError("Choose at least one permission.");
  const days = Number(body.expiresInDays ?? 90);
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) throw new AgentAccessError(`The key must expire within 1 to ${MAX_EXPIRY_DAYS} days.`);
  return { name, scopes, expiresInDays: days };
}

// Returns the key itself once. It is never stored or shown again.
export async function createAgentKey(raw: unknown, adminEmail: string, now = new Date()): Promise<{ key: string; view: AgentKeyView }> {
  const input = validateNewKey(raw);
  const key = `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  const row = await prisma.agentAccessKey.create({
    data: {
      name: input.name,
      keyHash: hashAgentKey(key),
      keyLast4: key.slice(-4),
      scopes: input.scopes,
      createdByAdminEmail: adminEmail,
      expiresAt: new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000),
    },
  });
  await recordAgentAudit({ keyId: row.id, actor: adminEmail, action: "key.create", target: row.name, outcome: "OK", detail: { scopes: input.scopes, expiresInDays: input.expiresInDays } });
  return { key, view: keyView(row, now) };
}

export async function revokeAgentKey(id: string, adminEmail: string): Promise<AgentKeyView> {
  const updated = await prisma.agentAccessKey.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date(), revokedByAdminEmail: adminEmail } });
  const row = await prisma.agentAccessKey.findUnique({ where: { id } });
  if (!row) throw new AgentAccessError("That key no longer exists.", 404);
  if (updated.count) {
    // Pending requests from a revoked key can no longer be approved.
    await prisma.agentActionRequest.updateMany({ where: { keyId: id, status: "PENDING" }, data: { status: "REJECTED", failureReason: "The access key was revoked.", decidedAt: new Date(), decidedByAdminEmail: adminEmail } });
    await recordAgentAudit({ keyId: id, actor: adminEmail, action: "key.revoke", target: row.name, outcome: "OK" });
  }
  return keyView(row);
}

// --- Key authentication (API) -----------------------------------------------------------

export async function authenticateAgentKey(rawHeader: unknown, now = new Date()): Promise<AuthenticatedAgentKey | null> {
  if (typeof rawHeader !== "string") return null;
  const match = /^Bearer\s+(sz_agent_[A-Za-z0-9_-]{20,100})$/.exec(rawHeader.trim());
  if (!match) return null;
  const hash = hashAgentKey(match[1]!);
  const row = await prisma.agentAccessKey.findUnique({ where: { keyHash: hash } });
  if (!row || !timingSafeEqual(Buffer.from(row.keyHash, "hex"), Buffer.from(hash, "hex"))) return null;
  if (row.revokedAt || (row.expiresAt && row.expiresAt <= now)) return null;
  // Throttled: at most one write a minute per key.
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000) {
    await prisma.agentAccessKey.update({ where: { id: row.id }, data: { lastUsedAt: now } }).catch(() => {});
  }
  return { id: row.id, name: row.name, scopes: row.scopes.filter((s): s is AgentScope => s in AGENT_SCOPES) };
}

// --- Coupons (API) ----------------------------------------------------------------------

export async function listCouponsForAgent() {
  const coupons = await prisma.coupon.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { code: true, description: true, isActive: true, discountType: true, discountValue: true, freeDelivery: true, minimumOrderSubtotal: true, startsAt: true, expiresAt: true, maxTotalUses: true, maxUsesPerCustomer: true, timesRedeemed: true },
  });
  return coupons.map((c) => ({
    code: c.code,
    description: c.description,
    active: c.isActive,
    discountType: c.discountType,
    discountValue: c.discountValue.toNumber(),
    freeDelivery: c.freeDelivery,
    minimumOrderSubtotal: c.minimumOrderSubtotal?.toNumber() ?? null,
    startsAt: c.startsAt,
    expiresAt: c.expiresAt,
    maxTotalUses: c.maxTotalUses,
    maxUsesPerCustomer: c.maxUsesPerCustomer,
    timesRedeemed: c.timesRedeemed,
  }));
}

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

const APPROVAL_PLACE = "Seasonedz Admin > ChatGPT";

function requestView(r: { id: string; type: string; summary: string; status: string; result: Prisma.JsonValue; failureReason: string | null; expiresAt: Date; decidedAt: Date | null; createdAt: Date }) {
  return { requestId: r.id, type: r.type, summary: r.summary, status: r.status, result: r.result ?? null, reason: r.failureReason, expiresAt: r.expiresAt, decidedAt: r.decidedAt, createdAt: r.createdAt };
}

export async function requestCoupon(key: AuthenticatedAgentKey, raw: unknown, now = new Date()) {
  const { payload, summary } = validateCouponRequest(raw, now);
  const existing = await prisma.coupon.findUnique({ where: { code: payload.code }, select: { id: true } });
  if (existing) throw new AgentAccessError(`A coupon called ${payload.code} already exists. Choose another code.`, 409);
  const pendingSame = await prisma.agentActionRequest.findFirst({ where: { status: "PENDING", type: "CREATE_COUPON", payload: { path: ["code"], equals: payload.code }, expiresAt: { gt: now } }, select: { id: true } });
  if (pendingSame) throw new AgentAccessError(`A request for ${payload.code} is already waiting for approval (${pendingSame.id}).`, 409);
  const row = await prisma.agentActionRequest.create({
    data: { keyId: key.id, type: "CREATE_COUPON", payload: payload as unknown as Prisma.InputJsonValue, summary, expiresAt: new Date(now.getTime() + REQUEST_TTL_MS) },
  });
  return { ...requestView(row), status: "PENDING_OWNER_APPROVAL", message: `Requested. The coupon is NOT live yet: the owner must approve it in ${APPROVAL_PLACE} within 24 hours.` };
}

async function expireStale(now = new Date()) {
  await prisma.agentActionRequest.updateMany({ where: { status: "PENDING", expiresAt: { lte: now } }, data: { status: "EXPIRED", failureReason: "Not approved within 24 hours." } });
}

export async function getRequestForAgent(key: AuthenticatedAgentKey, id: string) {
  await expireStale();
  const row = await prisma.agentActionRequest.findFirst({ where: { id, keyId: key.id } });
  if (!row) throw new AgentAccessError("Request not found.", 404);
  return requestView(row);
}

// --- Requests (Admin) -------------------------------------------------------------------

export async function listAgentRequests() {
  await expireStale();
  const rows = await prisma.agentActionRequest.findMany({ orderBy: { createdAt: "desc" }, take: 100, include: { key: { select: { name: true } } } });
  return rows.map((r) => ({ ...requestView(r), keyName: r.key.name, payload: r.payload, decidedByAdminEmail: r.decidedByAdminEmail }));
}

export async function approveAgentRequest(id: string, adminEmail: string, now = new Date()) {
  await expireStale(now);
  const request = await prisma.agentActionRequest.findUnique({ where: { id }, include: { key: true } });
  if (!request) throw new AgentAccessError("Request not found.", 404);
  if (request.status !== "PENDING") throw new AgentAccessError(`This request is already ${request.status.toLowerCase()}.`, 409);
  if (request.key.revokedAt) throw new AgentAccessError("The access key that made this request was revoked.", 409);
  // Claim it exactly once.
  const claimed = await prisma.agentActionRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: "APPROVED", decidedByAdminEmail: adminEmail, decidedAt: now } });
  if (!claimed.count) throw new AgentAccessError("This request was decided a moment ago.", 409);

  const p = request.payload as unknown as CouponRequestPayload;
  try {
    // The same function, validation and checks as creating a coupon in Admin.
    const coupon = await createCoupon({
      code: p.code,
      description: p.description ?? `Requested through ChatGPT, approved by ${adminEmail}`,
      isActive: true,
      discountType: p.discountType,
      discountValue: p.discountValue,
      minimumOrderSubtotal: p.minimumOrderSubtotal,
      expiresAt: new Date(`${p.expiresAt}T21:59:59.000Z`).toISOString(),
      maxTotalUses: p.maxTotalUses,
      maxUsesPerCustomer: p.maxUsesPerCustomer,
      customerEligibility: "ALL",
      freeDelivery: p.freeDelivery,
    });
    const result = { couponId: coupon.id, code: coupon.code };
    await prisma.agentActionRequest.update({ where: { id }, data: { result } });
    await recordAgentAudit({ keyId: request.keyId, actor: adminEmail, action: "request.approve", target: `coupon ${coupon.code}`, outcome: "OK", detail: { requestId: id, summary: request.summary } });
    return { status: "APPROVED", ...result };
  } catch (error) {
    const reason = error instanceof CouponError ? error.message : "The coupon could not be created.";
    await prisma.agentActionRequest.update({ where: { id }, data: { status: "FAILED", failureReason: reason } });
    await recordAgentAudit({ keyId: request.keyId, actor: adminEmail, action: "request.approve", target: `coupon ${p.code}`, outcome: "ERROR", detail: { requestId: id, reason } });
    throw new AgentAccessError(reason, 409);
  }
}

export async function rejectAgentRequest(id: string, adminEmail: string, rawNote: unknown) {
  const note = typeof rawNote === "string" && rawNote.trim() ? rawNote.trim().slice(0, 300) : "Rejected by the owner.";
  const updated = await prisma.agentActionRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: "REJECTED", failureReason: note, decidedByAdminEmail: adminEmail, decidedAt: new Date() } });
  if (!updated.count) throw new AgentAccessError("Only a request that is still waiting can be rejected.", 409);
  const row = await prisma.agentActionRequest.findUnique({ where: { id } });
  await recordAgentAudit({ keyId: row?.keyId, actor: adminEmail, action: "request.reject", target: row?.summary ?? id, outcome: "OK", detail: { requestId: id, note } });
}

export async function listAgentAudit(limit = 100) {
  const rows = await prisma.agentAuditLog.findMany({ orderBy: { createdAt: "desc" }, take: Math.min(Math.max(limit, 1), 500) });
  return rows.map((r) => ({ id: r.id, at: r.createdAt, actor: r.actor, action: r.action, target: r.target, outcome: r.outcome, detail: r.detail, ipAddress: r.ipAddress }));
}
