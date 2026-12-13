// Milestone 206.8: owner courier checks. Read-only tools that confirm the
// unverified parts of the Courier Guy integration against the live
// account, without creating a shipment or spending anything:
//
//   - locker search:  GET /pickup-points (lockers only, or every pickup point)
//   - waybill:        GET /shipments/label?id=  for a shipment already booked
//                     in the Courier Guy portal
//   - tracking:       GET /tracking/shipments   for a waybill already booked
//   - tracking webhook: a log of every authenticated tracking message
//                     (CourierWebhookReceipt), and the observe-only switch.
//
// Milestone 206.9 adds a preview of the checkout locker picker (checkout's
// own search, validation and saved fields, with no order created).
//
// Locker prices go through the Test quote (POST /rates only). No POST to
// /shipments exists anywhere in this file. Every response shown to the
// admin has the API key removed and is size-capped. ADMIN role only.

import { prisma } from "../config/prisma.js";
import { lockerColumnsFor, validateLockerPickupPoint } from "../validators/order.validator.js";
import { assertLockerChoice } from "./order.service.js";
import { checkLockerChoice } from "../utils/lockerChoiceToken.js";
import { courierGuyConfig } from "../config/courierGuy.js";
import {
  CourierLockerError,
  REQUEST_TIMEOUT_MS,
  fetchCheckoutLockers,
  findArray,
  flattenProviderValues,
  mapLockerResponse,
  parseWaybillResponse,
  pickFirst,
  providerErrorMessage,
  type LockerOption,
  type WaybillResult,
} from "./courierGuy.service.js";

export class CourierCheckError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "CourierCheckError";
    this.statusCode = statusCode;
  }
}

type FlatValues = Record<string, string | number | boolean>;

function requireConnection(): void {
  if (!courierGuyConfig.enabled) throw new CourierCheckError("Courier Guy is switched off. COURIER_GUY_ENABLED must be true in Render.", 503);
  if (!courierGuyConfig.apiKey) throw new CourierCheckError("The Courier Guy API key is not set in Render.", 503);
}

interface GetResult {
  status: number | null;
  contentType: string;
  body: Buffer;
}

// One GET to Courier Guy. Never throws for an HTTP error; status null
// means Courier Guy could not be reached.
async function courierGet(pathAndQuery: string): Promise<GetResult> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${courierGuyConfig.baseUrl}${pathAndQuery}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${courierGuyConfig.apiKey}` },
      signal: controller.signal,
    });
    return { status: response.status, contentType: response.headers.get("content-type") ?? "", body: Buffer.from(await response.arrayBuffer()) };
  } catch {
    return { status: null, contentType: "", body: Buffer.alloc(0) };
  } finally {
    clearTimeout(timeoutId);
  }
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return undefined;
  }
}

function flatten(value: unknown): FlatValues {
  const out: FlatValues = {};
  flattenProviderValues(value, "", out, 0);
  return out;
}

function failureText(result: GetResult): string {
  if (result.status === null) return "Courier Guy could not be reached (no answer within 10 seconds).";
  const said = providerErrorMessage(result.body.toString("utf8"));
  return `Courier Guy answered HTTP ${result.status}.${said ? ` It said: "${said}"` : ""}`;
}

// --- Locker search ---------------------------------------------------------------------

export const LOCKER_CHECK_SHOWN = 20;

export interface PickupPointCheck {
  sent: { path: string; search: string; type: "locker" | "all" };
  status: number | null;
  ok: boolean;
  message: string | null;
  returnedCount: number;
  // Points this site could read (id and name). Only the first
  // LOCKER_CHECK_SHOWN are listed, so this can be larger than lockers.length.
  readableCount: number;
  lockers: LockerOption[];
  topLevelFields: string[];
  firstEntryValues: FlatValues;
}

export function parsePickupPointQuery(input: Record<string, unknown>): { search: string; type: "locker" | "all" } {
  const search = typeof input.search === "string" ? input.search.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (search.length < 2 || search.length > 60) throw new CourierCheckError("Type 2 to 60 characters of a suburb, town, postal code or locker name.");
  return { search, type: input.type === "all" ? "all" : "locker" };
}

export async function checkPickupPoints(input: Record<string, unknown>): Promise<PickupPointCheck> {
  requireConnection();
  const { search, type } = parsePickupPointQuery(input);
  const query = new URLSearchParams({ search });
  if (type === "locker") query.set("type", "locker");
  const result = await courierGet(`/pickup-points?${query.toString()}`);
  const ok = result.status !== null && result.status >= 200 && result.status < 300;
  const json = ok ? parseJson(result.body) : undefined;
  const entries = json === undefined ? [] : (findArray(json, ["pickup_points", "data", "results"]) ?? []);
  const readable = json === undefined ? [] : mapLockerResponse(json, Number.POSITIVE_INFINITY);
  return {
    sent: { path: "/pickup-points", search, type },
    status: result.status,
    ok: ok && json !== undefined,
    message: ok ? (json === undefined ? "Courier Guy answered, but not with JSON." : null) : failureText(result),
    returnedCount: entries.length,
    readableCount: readable.length,
    lockers: readable.slice(0, LOCKER_CHECK_SHOWN),
    topLevelFields: json && typeof json === "object" && !Array.isArray(json) ? Object.keys(json as object).slice(0, 30) : [],
    firstEntryValues: entries.length ? flatten(entries[0]) : {},
  };
}

// --- Waybill for a shipment booked in the portal ----------------------------------------

export function parseShipmentId(raw: unknown): string {
  const id = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new CourierCheckError("Enter the shipment number from the Courier Guy portal (letters, numbers and dashes only).");
  return id;
}

export type WaybillCheck = { ok: true; waybill: WaybillResult; status: number } | { ok: false; status: number | null; message: string; contentType: string };

export async function checkWaybill(rawShipmentId: unknown): Promise<WaybillCheck> {
  requireConnection();
  const id = parseShipmentId(rawShipmentId);
  const result = await courierGet(`/shipments/label?id=${encodeURIComponent(id)}`);
  if (result.status === null || result.status < 200 || result.status >= 300) {
    return { ok: false, status: result.status, message: failureText(result), contentType: result.contentType.slice(0, 80) };
  }
  const waybill = parseWaybillResponse(result.contentType, result.body);
  if (!waybill) {
    return { ok: false, status: result.status, message: "Courier Guy answered, but not with a PDF or a waybill link this site recognises.", contentType: result.contentType.slice(0, 80) };
  }
  return { ok: true, waybill, status: result.status };
}

// --- Tracking for a waybill booked in the portal ------------------------------------------

export interface TrackingCheck {
  attempts: { query: string; status: number | null }[];
  ok: boolean;
  message: string | null;
  status: string | null;
  events: { date: string | null; status: string | null; location: string | null; message: string | null }[];
  values: FlatValues;
}

export function parseTrackingReference(raw: unknown): string {
  const ref = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (!/^[A-Z0-9_-]{3,40}$/.test(ref)) throw new CourierCheckError("Enter the waybill or tracking number from the Courier Guy portal (letters and numbers only).");
  return ref;
}

const text = (value: unknown, max = 120): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : typeof value === "number" ? String(value) : null);

export function readTrackingResponse(json: unknown): { status: string | null; events: TrackingCheck["events"] } {
  const root = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const shipments = findArray(json, ["shipments", "data", "results"]);
  const shipment = (shipments && shipments[0] && typeof shipments[0] === "object" ? shipments[0] : root) as Record<string, unknown>;
  const rawEvents = findArray(shipment, ["tracking_events", "events", "history"]) ?? findArray(root, ["tracking_events", "events"]) ?? [];
  return {
    status: text(pickFirst(shipment, ["status", "tracking_status", "shipment_status"])),
    events: rawEvents.slice(0, 20).map((entry) => {
      const e = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      return {
        date: text(pickFirst(e, ["date", "event_time", "timestamp", "created_at"]), 40),
        status: text(pickFirst(e, ["status", "event", "type"]), 60),
        location: text(pickFirst(e, ["location", "hub", "branch"]), 80),
        message: text(pickFirst(e, ["message", "description", "note"])),
      };
    }),
  };
}

export async function checkTracking(rawReference: unknown): Promise<TrackingCheck> {
  requireConnection();
  const ref = parseTrackingReference(rawReference);
  const attempts: TrackingCheck["attempts"] = [];
  let last: GetResult | null = null;
  // The query parameter name is unconfirmed: try the documented ShipLogic
  // name first, then the older one. Both are read-only lookups.
  for (const param of ["tracking_reference", "waybill"]) {
    const query = `/tracking/shipments?${param}=${encodeURIComponent(ref)}`;
    const result = await courierGet(query);
    attempts.push({ query, status: result.status });
    last = result;
    if (result.status !== null && result.status >= 200 && result.status < 300) {
      const json = parseJson(result.body);
      if (json === undefined) return { attempts, ok: false, message: "Courier Guy answered, but not with JSON.", status: null, events: [], values: {} };
      const read = readTrackingResponse(json);
      return { attempts, ok: true, message: null, ...read, values: flatten(json) };
    }
    if (result.status === null || result.status === 401 || result.status === 403 || result.status >= 500) break;
  }
  return { attempts, ok: false, message: last ? failureText(last) : null, status: null, events: [], values: {} };
}

// --- Tracking webhook receipts ---------------------------------------------------------

export type WebhookReceiptOutcome = "OBSERVED" | "APPLIED" | "UNRESOLVED" | "UNMAPPED" | "INFORMATIONAL" | "NOT_APPLIED";

// Never throws: a logging failure must never fail the webhook itself.
export async function recordWebhookReceipt(input: {
  outcome: WebhookReceiptOutcome;
  observeOnly: boolean;
  rawStatus: string | null;
  references: string[];
  orderNumber: string | null;
  payloadShape: string;
}): Promise<void> {
  try {
    const refs = [...new Set(input.references.map((r) => r.trim()).filter(Boolean))]
      .map((r) => r.replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 40))
      .filter(Boolean)
      .slice(0, 5);
    await prisma.courierWebhookReceipt.create({
      data: {
        outcome: input.outcome,
        observeOnly: input.observeOnly,
        rawStatus: input.rawStatus ? input.rawStatus.trim().slice(0, 60) : null,
        references: refs.length ? refs.join(", ") : null,
        orderNumber: input.orderNumber,
        payloadShape: input.payloadShape.slice(0, 300),
      },
    });
  } catch (error) {
    console.warn(`[courier-status-sync] could not log webhook receipt: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

export async function listWebhookReceipts(limit = 20) {
  return prisma.courierWebhookReceipt.findMany({ orderBy: { receivedAt: "desc" }, take: limit });
}

// --- Checkout locker picker preview (Milestone 206.9) ------------------------------------
//
// Lets the owner run checkout's own locker search and choice while the
// checkout picker is still off for customers. The search is checkout's
// exact function; the choice goes through order creation's own locker check
// and the same Order column mapping. No order is created and nothing is saved.

export async function previewCheckoutLockers(rawQuery: unknown): Promise<{ lockers: LockerOption[] }> {
  try {
    return { lockers: await fetchCheckoutLockers(rawQuery) };
  } catch (error) {
    if (error instanceof CourierLockerError) throw new CourierCheckError(error.message, error.statusCode === 401 ? 502 : error.statusCode);
    throw error;
  }
}

export interface LockerSelectionPreview {
  valid: boolean;
  errors: string[];
  // The same signature check order creation runs.
  choiceCheck: "ok" | "missing" | "invalid" | "expired" | null;
  // Exactly what an order would store in its locker columns.
  wouldSave: ReturnType<typeof lockerColumnsFor> | null;
}

export function previewLockerSelection(raw: unknown): LockerSelectionPreview {
  const { point, errors } = validateLockerPickupPoint(raw);
  const messages = errors.map((e) => e.message);
  let choiceCheck: LockerSelectionPreview["choiceCheck"] = null;
  if (point) {
    try {
      assertLockerChoice({ deliveryMethod: "COURIER_LOCKER", lockerPickupPoint: point }, true);
      choiceCheck = "ok";
    } catch (error) {
      choiceCheck = checkLockerChoice(point, point.token);
      messages.push(error instanceof Error ? error.message : "Locker refused.");
    }
  }
  const valid = Boolean(point) && messages.length === 0;
  return { valid, errors: messages, choiceCheck, wouldSave: valid && point ? lockerColumnsFor(point) : null };
}
