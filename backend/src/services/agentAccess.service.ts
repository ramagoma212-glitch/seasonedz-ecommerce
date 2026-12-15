// Milestone 209: ChatGPT connection.
//
// A ChatGPT plugin (hosted on ChatGPT Sites) calls /api/agent/v1 from its
// server code with an access key. The key:
//   - is created by an admin in Seasonedz Admin and shown once; only its
//     SHA-256 hash is stored;
//   - carries individual permissions (AGENT_SCOPES) and can be revoked at
//     any moment, taking effect on the next call;
//   - can only READ or REQUEST. A requested change does nothing until an
//     admin approves it in Seasonedz Admin after their own password and
//     one-time-code login. So even a leaked key, or a plugin endpoint
//     someone else could reach, cannot change the store on its own.
// Every call and every admin decision is written to AgentAuditLog.
//
// Phase 2 adds products, prices, stock, images, categories, bundles,
// coupon deactivation and campaign briefs as request types (see
// agent/agentActions.ts) and read access to orders without customer
// contact details, reports and campaigns (agent/agentReads.ts).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { AGENT_ACTIONS, type Change, type PreparedAction } from "./agent/agentActions.js";
import { AgentAccessError, toAgentError } from "./agent/agentErrors.js";
import { isAgentScope, type AgentScope } from "./agent/agentScopes.js";

export { AGENT_SCOPES, type AgentScope } from "./agent/agentScopes.js";
export { AgentAccessError } from "./agent/agentErrors.js";
export { COUPON_REQUEST_LIMITS, validateCouponRequest, type CouponRequestPayload } from "./agent/agentCoupons.js";

const KEY_PREFIX = "sz_agent_";
const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_EXPIRY_DAYS = 365;
export const MAX_PENDING_PER_KEY = 30;
const APPROVAL_PLACE = "Seasonedz Admin > ChatGPT";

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
  const scopes = Array.isArray(body.scopes) ? [...new Set(body.scopes.filter(isAgentScope))] : [];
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
    await deleteDecidedFiles();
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
  return { id: row.id, name: row.name, scopes: row.scopes.filter(isAgentScope) };
}

// --- Coupons (API, read) ----------------------------------------------------------------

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

// --- Requests ---------------------------------------------------------------------------

// Stored in AgentActionRequest.payload. Requests made before phase 2
// (coupons only) stored the coupon fields directly, without "v".
interface StoredPayload {
  v: 2;
  data: Record<string, unknown>;
  expect: Record<string, unknown> | null;
  changes: Change[];
  warnings: string[];
  dedupeKey: string | null;
}

function readPayload(type: string, raw: Prisma.JsonValue, summary: string): StoredPayload {
  const p = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  if (p.v === 2) return p as unknown as StoredPayload;
  return { v: 2, data: p, expect: null, changes: [{ label: type === "CREATE_COUPON" ? "Coupon" : type, from: null, to: summary }], warnings: [], dedupeKey: null };
}

type RequestRow = { id: string; type: string; summary: string; status: string; payload: Prisma.JsonValue; result: Prisma.JsonValue; failureReason: string | null; expiresAt: Date; decidedAt: Date | null; createdAt: Date };

function requestView(r: RequestRow) {
  const payload = readPayload(r.type, r.payload, r.summary);
  return { requestId: r.id, type: r.type, summary: r.summary, status: r.status, changes: payload.changes, warnings: payload.warnings, result: r.result ?? null, reason: r.failureReason, expiresAt: r.expiresAt, decidedAt: r.decidedAt, createdAt: r.createdAt };
}

async function deleteDecidedFiles() {
  await prisma.agentPendingFile.deleteMany({ where: { request: { status: { not: "PENDING" } } } }).catch(() => {});
}

async function expireStale(now = new Date()) {
  const expired = await prisma.agentActionRequest.updateMany({ where: { status: "PENDING", expiresAt: { lte: now } }, data: { status: "EXPIRED", failureReason: "Not approved within 24 hours." } });
  if (expired.count) await deleteDecidedFiles();
}

export async function createAgentRequest(key: AuthenticatedAgentKey, type: unknown, raw: unknown, now = new Date()) {
  const action = typeof type === "string" ? AGENT_ACTIONS[type] : undefined;
  if (!action) throw new AgentAccessError(`Unknown request type. Use one of: ${Object.keys(AGENT_ACTIONS).join(", ")}.`);
  if (!key.scopes.includes(action.scope)) throw new AgentAccessError(`This key does not have the "${action.scope}" permission needed for ${action.type}.`, 403);
  await expireStale(now);
  const pending = await prisma.agentActionRequest.count({ where: { keyId: key.id, status: "PENDING" } });
  if (pending >= MAX_PENDING_PER_KEY) throw new AgentAccessError(`${pending} requests are already waiting for the owner. Wait until some are approved or rejected.`, 429);

  let prepared: PreparedAction;
  try {
    prepared = await action.prepare(raw, now);
  } catch (error) {
    throw toAgentError(error) ?? error;
  }
  if (prepared.dedupeKey) {
    const same = await prisma.agentActionRequest.findFirst({ where: { status: "PENDING", type: action.type, payload: { path: ["dedupeKey"], equals: prepared.dedupeKey }, expiresAt: { gt: now } }, select: { id: true } });
    if (same) throw new AgentAccessError(`The same request is already waiting for approval (${same.id}).`, 409);
  }
  const payload: StoredPayload = { v: 2, data: prepared.data, expect: prepared.expect, changes: prepared.changes, warnings: prepared.warnings, dedupeKey: prepared.dedupeKey };
  const file = prepared.file;
  const row = await prisma.agentActionRequest.create({
    data: {
      keyId: key.id,
      type: action.type,
      payload: payload as unknown as Prisma.InputJsonValue,
      summary: prepared.summary.slice(0, 500),
      expiresAt: new Date(now.getTime() + REQUEST_TTL_MS),
      ...(file ? { file: { create: { mimeType: file.mimeType, sizeBytes: file.sizeBytes, width: file.width, height: file.height, sha256: file.sha256, data: file.buffer } } } : {}),
    },
  });
  return { ...requestView(row), status: "PENDING_OWNER_APPROVAL", message: `Requested. Nothing has changed yet: the owner must approve it in ${APPROVAL_PLACE} within 24 hours.` };
}

// Kept for the original coupon endpoint.
export function requestCoupon(key: AuthenticatedAgentKey, raw: unknown, now = new Date()) {
  return createAgentRequest(key, "CREATE_COUPON", raw, now);
}

export async function getRequestForAgent(key: AuthenticatedAgentKey, id: string) {
  await expireStale();
  const row = await prisma.agentActionRequest.findFirst({ where: { id, keyId: key.id } });
  if (!row) throw new AgentAccessError("Request not found.", 404);
  return requestView(row);
}

export async function listRequestsForAgent(key: AuthenticatedAgentKey, status?: unknown) {
  await expireStale();
  const where: Prisma.AgentActionRequestWhereInput = { keyId: key.id };
  if (typeof status === "string" && ["PENDING", "APPROVED", "REJECTED", "EXPIRED", "FAILED"].includes(status)) where.status = status;
  const rows = await prisma.agentActionRequest.findMany({ where, orderBy: { createdAt: "desc" }, take: 50 });
  return rows.map(requestView);
}

// --- Requests (Admin) -------------------------------------------------------------------

export async function listAgentRequests() {
  await expireStale();
  const rows = await prisma.agentActionRequest.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { key: { select: { name: true } }, file: { select: { mimeType: true, sizeBytes: true, width: true, height: true } } },
  });
  return rows.map((r) => ({ ...requestView(r), keyName: r.key.name, data: readPayload(r.type, r.payload, r.summary).data, file: r.file, decidedByAdminEmail: r.decidedByAdminEmail }));
}

// The held image of a pending request, for the owner to look at before
// approving. Admin only; never reachable with an access key.
export async function getAgentRequestFile(id: string): Promise<{ mimeType: string; data: Buffer }> {
  const file = await prisma.agentPendingFile.findUnique({ where: { requestId: id }, select: { mimeType: true, data: true } });
  if (!file) throw new AgentAccessError("No image is held for this request.", 404);
  return { mimeType: file.mimeType, data: Buffer.from(file.data) };
}

export async function approveAgentRequest(id: string, adminEmail: string, options: { now?: Date; adminUserId?: string | null } = {}) {
  const now = options.now ?? new Date();
  await expireStale(now);
  const request = await prisma.agentActionRequest.findUnique({ where: { id }, include: { key: true, file: true } });
  if (!request) throw new AgentAccessError("Request not found.", 404);
  if (request.status !== "PENDING") throw new AgentAccessError(`This request is already ${request.status.toLowerCase()}.`, 409);
  if (request.key.revokedAt) throw new AgentAccessError("The access key that made this request was revoked.", 409);
  const action = AGENT_ACTIONS[request.type];
  if (!action) throw new AgentAccessError(`Unknown request type ${request.type}.`, 409);
  // Claim it exactly once.
  const claimed = await prisma.agentActionRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: "APPROVED", decidedByAdminEmail: adminEmail, decidedAt: now } });
  if (!claimed.count) throw new AgentAccessError("This request was decided a moment ago.", 409);

  const payload = readPayload(request.type, request.payload, request.summary);
  try {
    const { result, message } = await action.execute({
      data: payload.data,
      expect: payload.expect,
      file: request.file ? { buffer: Buffer.from(request.file.data), mimeType: request.file.mimeType, sizeBytes: request.file.sizeBytes } : null,
      adminEmail,
      adminUserId: options.adminUserId ?? null,
      requestId: id,
    });
    await prisma.agentActionRequest.update({ where: { id }, data: { result: result as Prisma.InputJsonValue } });
    await deleteDecidedFiles();
    await recordAgentAudit({ keyId: request.keyId, actor: adminEmail, action: "request.approve", target: request.summary, outcome: "OK", detail: { requestId: id, type: request.type, result: result as Prisma.InputJsonValue } });
    return { status: "APPROVED", message, ...result } as { status: "APPROVED"; message: string; [field: string]: unknown };
  } catch (error) {
    const known = toAgentError(error);
    const reason = known?.message ?? "The change could not be made. Nothing was changed.";
    await prisma.agentActionRequest.update({ where: { id }, data: { status: "FAILED", failureReason: reason.slice(0, 500) } });
    await deleteDecidedFiles();
    await recordAgentAudit({ keyId: request.keyId, actor: adminEmail, action: "request.approve", target: request.summary, outcome: "ERROR", detail: { requestId: id, type: request.type, reason } });
    if (!known) console.error(`[agent] approving request ${id} (${request.type}) failed:`, error instanceof Error ? error.message : error);
    throw new AgentAccessError(reason, 409);
  }
}

export async function rejectAgentRequest(id: string, adminEmail: string, rawNote: unknown) {
  const note = typeof rawNote === "string" && rawNote.trim() ? rawNote.trim().slice(0, 300) : "Rejected by the owner.";
  const updated = await prisma.agentActionRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: "REJECTED", failureReason: note, decidedByAdminEmail: adminEmail, decidedAt: new Date() } });
  if (!updated.count) throw new AgentAccessError("Only a request that is still waiting can be rejected.", 409);
  await deleteDecidedFiles();
  const row = await prisma.agentActionRequest.findUnique({ where: { id } });
  await recordAgentAudit({ keyId: row?.keyId, actor: adminEmail, action: "request.reject", target: row?.summary ?? id, outcome: "OK", detail: { requestId: id, note } });
}

export async function listAgentAudit(limit = 100) {
  const rows = await prisma.agentAuditLog.findMany({ orderBy: { createdAt: "desc" }, take: Math.min(Math.max(limit, 1), 500) });
  return rows.map((r) => ({ id: r.id, at: r.createdAt, actor: r.actor, action: r.action, target: r.target, outcome: r.outcome, detail: r.detail, ipAddress: r.ipAddress }));
}

