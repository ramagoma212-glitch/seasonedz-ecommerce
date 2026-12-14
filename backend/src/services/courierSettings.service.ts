// Milestone 206: admin-editable courier settings, packaging profiles and
// the courier/fulfilment audit trail. Connection details (API key,
// dispatch address, enable flags) stay in Render environment variables;
// only non-secret operational choices live in the database.

import { Prisma, type UserRole } from "@prisma/client";
import { prisma } from "../config/prisma.js";

export class CourierSettingsError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "CourierSettingsError";
    this.statusCode = statusCode;
  }
}

export const COURIER_SETTINGS_ID = "default";

// Milestone 206.3: a Courier Guy service may carry less per parcel than
// the packaging allows. Quotes mark such services unavailable and booking
// refuses them.
// Milestone 206.9: a limit can also carry the largest parcel the service
// takes (for a locker, the compartment's inside size). Both parts are
// optional, but at least one is set. Unknown limits stay unset: nothing
// is assumed about a service the owner has not measured or confirmed.
export interface ServiceParcelLimit {
  code: string;
  maxWeightKg: number | null;
  maxSizeCm: [number, number, number] | null;
}

export function normalizeServiceCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, " ");
}

function readSize(raw: unknown): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const dims = raw.map((v) => Number(v));
  return dims.every((d) => Number.isFinite(d) && d > 0) ? (dims as [number, number, number]) : null;
}

export interface CourierSettingsOutput {
  defaultPackagingProfileId: string | null;
  bookingCostLimit: number | null;
  trackingEmailsEnabled: boolean;
  staffMayApproveDispatch: boolean;
  // How many parcels one locker shipment may carry. 1 until Courier Guy
  // confirms more, so a several-parcel locker order becomes several
  // shipments, each with its own cost and tracking number.
  lockerParcelsPerShipment: number;
  serviceParcelLimits: ServiceParcelLimit[];
  // Milestone 206.8: tracking webhooks are only logged while this is true.
  trackingSyncObserveOnly: boolean;
  // Milestone 206.13: daily courier spending cap, and whether automatic
  // booking has been released after the pilot shipment.
  dailyCourierSpendLimit: number | null;
  autoBookingReleasedAt: Date | null;
  // Milestone 206.15: the automatic production pilot, pause and tracking
  // release (see courierAutomation.service.ts).
  autoPilotAuthorisedAt: Date | null;
  autoPilotOrderId: string | null;
  autoBookingPausedAt: Date | null;
  autoBookingPausedReason: string | null;
  trackingReleasedAt: Date | null;
  updatedAt: Date | null;
}

const DEFAULT_SETTINGS: CourierSettingsOutput = {
  defaultPackagingProfileId: null,
  bookingCostLimit: null,
  trackingEmailsEnabled: true,
  staffMayApproveDispatch: false,
  lockerParcelsPerShipment: 1,
  serviceParcelLimits: [],
  trackingSyncObserveOnly: true,
  dailyCourierSpendLimit: null,
  autoBookingReleasedAt: null,
  autoPilotAuthorisedAt: null,
  autoPilotOrderId: null,
  autoBookingPausedAt: null,
  autoBookingPausedReason: null,
  trackingReleasedAt: null,
  updatedAt: null,
};

// Reads the stored list defensively: anything malformed is dropped.
export function readServiceParcelLimits(raw: unknown): ServiceParcelLimit[] {
  if (!Array.isArray(raw)) return [];
  const out: ServiceParcelLimit[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const code = row.code;
    const max = row.maxWeightKg === null || row.maxWeightKg === undefined ? null : Number(row.maxWeightKg);
    const weight = max !== null && Number.isFinite(max) && max > 0 ? max : null;
    const size = readSize(row.maxSizeCm);
    if (typeof code !== "string" || !code.trim() || (weight === null && size === null)) continue;
    out.push({ code: normalizeServiceCode(code), maxWeightKg: weight, maxSizeCm: size });
  }
  return out;
}

// Reads never create a row: until an admin saves, the safe defaults above
// apply (no cost limit means every booking needs an explicit approval
// anyway, and automatic booking refuses to run without a limit).
export async function getCourierSettings(): Promise<CourierSettingsOutput> {
  const row = await prisma.courierSettings.findUnique({ where: { id: COURIER_SETTINGS_ID } });
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    defaultPackagingProfileId: row.defaultPackagingProfileId,
    bookingCostLimit: row.bookingCostLimit ? row.bookingCostLimit.toNumber() : null,
    trackingEmailsEnabled: row.trackingEmailsEnabled,
    staffMayApproveDispatch: row.staffMayApproveDispatch,
    lockerParcelsPerShipment: row.lockerParcelsPerShipment >= 1 ? row.lockerParcelsPerShipment : 1,
    serviceParcelLimits: readServiceParcelLimits(row.serviceParcelLimits),
    trackingSyncObserveOnly: row.trackingSyncObserveOnly,
    dailyCourierSpendLimit: row.dailyCourierSpendLimit ? row.dailyCourierSpendLimit.toNumber() : null,
    autoBookingReleasedAt: row.autoBookingReleasedAt ?? null,
    autoPilotAuthorisedAt: row.autoPilotAuthorisedAt ?? null,
    autoPilotOrderId: row.autoPilotOrderId ?? null,
    autoBookingPausedAt: row.autoBookingPausedAt ?? null,
    autoBookingPausedReason: row.autoBookingPausedReason ?? null,
    trackingReleasedAt: row.trackingReleasedAt ?? null,
    updatedAt: row.updatedAt,
  };
}

export interface CourierSettingsInput {
  defaultPackagingProfileId?: unknown;
  bookingCostLimit?: unknown;
  trackingEmailsEnabled?: unknown;
  staffMayApproveDispatch?: unknown;
  lockerParcelsPerShipment?: unknown;
  serviceParcelLimits?: unknown;
  dailyCourierSpendLimit?: unknown;
}

function parseLockerParcelsPerShipment(raw: unknown): { lockerParcelsPerShipment?: number } {
  if (raw === undefined) return {};
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 20) {
    throw new CourierSettingsError("Parcels per locker shipment must be a whole number from 1 to 20.");
  }
  return { lockerParcelsPerShipment: value };
}

// A list of { code, maxWeightKg?, maxSizeCm? }: one row per Courier Guy
// service code, with a weight limit, a size limit (length x width x height
// in cm), or both.
export function parseServiceParcelLimits(raw: unknown): { serviceParcelLimits?: Prisma.InputJsonValue } {
  if (raw === undefined) return {};
  if (raw === null || raw === "") return { serviceParcelLimits: [] };
  if (!Array.isArray(raw) || raw.length > 30) throw new CourierSettingsError("Service limits must be a list of at most 30 services.");
  const seen = new Set<string>();
  const out: ServiceParcelLimit[] = [];
  for (const entry of raw) {
    const row = (entry ?? {}) as Record<string, unknown>;
    const code = typeof row.code === "string" ? normalizeServiceCode(row.code) : "";
    if (!/^[A-Z0-9][A-Z0-9 _-]{0,39}$/.test(code)) throw new CourierSettingsError("Each service limit needs a Courier Guy service code (letters, numbers, spaces, - or _).");
    if (seen.has(code)) throw new CourierSettingsError(`Service ${code} is listed twice.`);
    const hasWeight = row.maxWeightKg !== undefined && row.maxWeightKg !== null && row.maxWeightKg !== "";
    let maxWeightKg: number | null = null;
    if (hasWeight) {
      const max = typeof row.maxWeightKg === "number" ? row.maxWeightKg : Number(row.maxWeightKg);
      if (!Number.isFinite(max) || max < 0.1 || max > PARCEL_LIMITS.maxWeightKg) {
        throw new CourierSettingsError(`The weight limit for ${code} must be between 0.1 and ${PARCEL_LIMITS.maxWeightKg} kg.`);
      }
      maxWeightKg = Math.round(max * 1000) / 1000;
    }
    let maxSizeCm: [number, number, number] | null = null;
    if (row.maxSizeCm !== undefined && row.maxSizeCm !== null) {
      const dims = Array.isArray(row.maxSizeCm) && row.maxSizeCm.length === 3 ? row.maxSizeCm.map((v) => (typeof v === "number" ? v : Number(v))) : [];
      if (dims.length !== 3 || !dims.every((d) => Number.isFinite(d) && d >= PARCEL_LIMITS.minDimensionCm && d <= PARCEL_LIMITS.maxDimensionCm)) {
        throw new CourierSettingsError(`The size limit for ${code} must be length x width x height, each between ${PARCEL_LIMITS.minDimensionCm} and ${PARCEL_LIMITS.maxDimensionCm} cm.`);
      }
      maxSizeCm = dims.map((d) => Math.round(d * 10) / 10) as [number, number, number];
    }
    if (maxWeightKg === null && maxSizeCm === null) throw new CourierSettingsError(`Give ${code} a weight limit, a size limit, or both.`);
    seen.add(code);
    out.push({ code, maxWeightKg, maxSizeCm });
  }
  return { serviceParcelLimits: out as unknown as Prisma.InputJsonValue };
}

function parseOptionalMoney(raw: unknown, label: string): Prisma.Decimal | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 10000) {
    throw new CourierSettingsError(`${label} must be a number above 0 and at most 10000, or left empty.`);
  }
  return new Prisma.Decimal(value.toFixed(2));
}

function parseBoolean(raw: unknown, label: string): boolean {
  if (typeof raw !== "boolean") throw new CourierSettingsError(`${label} must be true or false.`);
  return raw;
}

async function parseStoreDefault(raw: unknown): Promise<{ defaultPackagingProfileId?: string | null }> {
  if (raw === undefined) return {};
  if (raw === null || raw === "") return { defaultPackagingProfileId: null };
  if (typeof raw !== "string") throw new CourierSettingsError("Default packaging must be a packaging profile.");
  const exists = await prisma.packagingProfile.findUnique({ where: { id: raw }, select: { id: true } });
  if (!exists) throw new CourierSettingsError("That packaging profile does not exist.");
  return { defaultPackagingProfileId: raw };
}

export async function updateCourierSettings(input: CourierSettingsInput, adminUserId: string): Promise<CourierSettingsOutput> {
  const data = {
    bookingCostLimit: parseOptionalMoney(input.bookingCostLimit, "Booking cost limit"),
    ...(input.dailyCourierSpendLimit === undefined ? {} : { dailyCourierSpendLimit: parseOptionalMoney(input.dailyCourierSpendLimit, "Daily courier spending limit") }),
    trackingEmailsEnabled: parseBoolean(input.trackingEmailsEnabled, "Tracking emails"),
    staffMayApproveDispatch: parseBoolean(input.staffMayApproveDispatch, "Staff dispatch approval"),
    ...(await parseStoreDefault(input.defaultPackagingProfileId)),
    ...parseLockerParcelsPerShipment(input.lockerParcelsPerShipment),
    ...parseServiceParcelLimits(input.serviceParcelLimits),
    updatedByAdminUserId: adminUserId,
  };
  await prisma.courierSettings.upsert({
    where: { id: COURIER_SETTINGS_ID },
    create: { id: COURIER_SETTINGS_ID, ...data },
    update: data,
  });
  return getCourierSettings();
}

// Milestone 206.8: switch tracking webhooks between "only log them"
// (observe only, the default) and "apply them to orders". Applying can
// change order statuses and send customers tracking emails.
export async function setTrackingSyncObserveOnly(raw: unknown, adminUserId: string): Promise<CourierSettingsOutput> {
  if (typeof raw !== "boolean") throw new CourierSettingsError("Choose whether tracking messages are only logged or applied to orders.");
  await prisma.courierSettings.upsert({
    where: { id: COURIER_SETTINGS_ID },
    create: { id: COURIER_SETTINGS_ID, trackingSyncObserveOnly: raw, updatedByAdminUserId: adminUserId },
    update: { trackingSyncObserveOnly: raw, updatedByAdminUserId: adminUserId },
  });
  return getCourierSettings();
}

// Who may approve a chargeable booking: always ADMIN; STAFF only when an
// admin has switched that on. Pure so it can be tested directly.
export function canApproveDispatch(role: UserRole, settings: Pick<CourierSettingsOutput, "staffMayApproveDispatch">): boolean {
  if (role === "ADMIN") return true;
  return role === "STAFF" && settings.staffMayApproveDispatch;
}

// --- Packaging profiles -----------------------------------------------------

// A profile is a reusable box or envelope: the weight of the EMPTY
// packaging and its OUTSIDE size once packed.
export interface PackagingProfileOutput {
  id: string;
  name: string;
  packagingType: "RIGID" | "FLEXIBLE";
  packagingWeightKg: number | null;
  lengthCm: number;
  widthCm: number;
  heightCm: number | null;
  heightAllowanceCm: number | null;
  packagingCost: number | null;
  isActive: boolean;
  isVerified: boolean;
  innerLengthCm: number | null;
  innerWidthCm: number | null;
  innerHeightCm: number | null;
  maxContentsWeightKg: number | null;
  // Most one packed parcel (contents and packaging) may weigh.
  maxPackedWeightKg: number | null;
}

function toProfileOutput(row: {
  id: string;
  name: string;
  packagingType: string;
  packagingWeightKg: Prisma.Decimal | null;
  lengthCm: Prisma.Decimal;
  widthCm: Prisma.Decimal;
  heightCm: Prisma.Decimal | null;
  heightAllowanceCm: Prisma.Decimal | null;
  packagingCost: Prisma.Decimal | null;
  isActive: boolean;
  isVerified: boolean;
  innerLengthCm: Prisma.Decimal | null;
  innerWidthCm: Prisma.Decimal | null;
  innerHeightCm: Prisma.Decimal | null;
  maxContentsWeightKg: Prisma.Decimal | null;
  maxPackedWeightKg?: Prisma.Decimal | null;
}): PackagingProfileOutput {
  return {
    id: row.id,
    name: row.name,
    packagingType: row.packagingType === "FLEXIBLE" ? "FLEXIBLE" : "RIGID",
    packagingWeightKg: row.packagingWeightKg ? row.packagingWeightKg.toNumber() : null,
    lengthCm: row.lengthCm.toNumber(),
    widthCm: row.widthCm.toNumber(),
    heightCm: row.heightCm ? row.heightCm.toNumber() : null,
    heightAllowanceCm: row.heightAllowanceCm ? row.heightAllowanceCm.toNumber() : null,
    packagingCost: row.packagingCost ? row.packagingCost.toNumber() : null,
    isActive: row.isActive,
    isVerified: row.isVerified,
    innerLengthCm: row.innerLengthCm ? row.innerLengthCm.toNumber() : null,
    innerWidthCm: row.innerWidthCm ? row.innerWidthCm.toNumber() : null,
    innerHeightCm: row.innerHeightCm ? row.innerHeightCm.toNumber() : null,
    maxContentsWeightKg: row.maxContentsWeightKg ? row.maxContentsWeightKg.toNumber() : null,
    maxPackedWeightKg: row.maxPackedWeightKg ? row.maxPackedWeightKg.toNumber() : null,
  };
}

export async function listPackagingProfiles(options: { activeOnly?: boolean } = {}): Promise<PackagingProfileOutput[]> {
  const rows = await prisma.packagingProfile.findMany({
    where: options.activeOnly ? { isActive: true } : undefined,
    orderBy: { name: "asc" },
  });
  return rows.map(toProfileOutput);
}

export const PARCEL_LIMITS = {
  minWeightKg: 0.01,
  maxWeightKg: 50,
  minDimensionCm: 1,
  maxDimensionCm: 200,
} as const;

export interface ParcelMeasurements {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
}

// Every value is required: there is no default parcel anywhere.
export function parseParcelMeasurements(input: Record<string, unknown>, ErrorClass: new (message: string, statusCode?: number) => Error = CourierSettingsError): ParcelMeasurements {
  const fields: [keyof ParcelMeasurements, string, number, number][] = [
    ["weightKg", "Weight (kg)", PARCEL_LIMITS.minWeightKg, PARCEL_LIMITS.maxWeightKg],
    ["lengthCm", "Length (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm],
    ["widthCm", "Width (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm],
    ["heightCm", "Height (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm],
  ];
  const out = {} as ParcelMeasurements;
  for (const [key, label, min, max] of fields) {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === "") {
      throw new ErrorClass(`${label} is required. Measure the real parcel.`, 400);
    }
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new ErrorClass(`${label} must be between ${min} and ${max}.`, 400);
    }
    out[key] = value;
  }
  return out;
}

// Length and width are always required. A box (RIGID) also has a fixed
// outside height; a bag (FLEXIBLE) gets its height from the contents.
// Empty weight may be left unknown, but then the profile can't be verified.
export function parsePackagingProfileMeasurements(input: Record<string, unknown>) {
  const read = (key: string, label: string, min: number, max: number, required: boolean) => {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === "") {
      if (required) throw new CourierSettingsError(`${label} is required. Measure the real packaging.`);
      return null;
    }
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value) || value < min || value > max) throw new CourierSettingsError(`${label} must be between ${min} and ${max}.`);
    return value;
  };
  const packagingType = input.packagingType === "FLEXIBLE" ? "FLEXIBLE" : "RIGID";
  const out = {
    packagingType,
    packagingWeightKg: read("packagingWeightKg", "Empty packaging weight (kg)", 0.001, 10, false),
    lengthCm: read("lengthCm", "Outside length (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm, true)!,
    widthCm: read("widthCm", "Outside width (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm, true)!,
    heightCm: packagingType === "RIGID" ? read("heightCm", "Outside height (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm, true) : null,
    heightAllowanceCm: packagingType === "FLEXIBLE" ? read("heightAllowanceCm", "Height allowance (cm)", 0, 20, false) : null,
  };
  if (input.isVerified === true && out.packagingWeightKg === null) {
    throw new CourierSettingsError("Weigh the empty packaging before marking it verified.");
  }
  return out;
}

// Inside size and weight limit are optional (needed only for mixed or
// multiple-item orders) but come as a complete set.
// A flexible bag has no fixed inside box, so inside measurements are not
// stored for it; its usable flat size is its length and width.
function parseCapacity(input: Record<string, unknown>, packagingType: string = "RIGID") {
  const read = (key: string, label: string, min: number, max: number) => {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === "") return null;
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value) || value < min || value > max) throw new CourierSettingsError(`${label} must be between ${min} and ${max}.`);
    return new Prisma.Decimal(value);
  };
  const inner = [read("innerLengthCm", "Inside length (cm)", 1, 200), read("innerWidthCm", "Inside width (cm)", 1, 200), read("innerHeightCm", "Inside height (cm)", 0.1, 200)];
  const filled = inner.filter(Boolean).length;
  if (filled !== 0 && filled !== 3) throw new CourierSettingsError("Enter all three inside measurements, or none.");
  const flexible = packagingType === "FLEXIBLE";
  return {
    innerLengthCm: flexible ? null : inner[0],
    innerWidthCm: flexible ? null : inner[1],
    innerHeightCm: flexible ? null : inner[2],
    maxContentsWeightKg: read("maxContentsWeightKg", "Maximum contents weight (kg)", 0.01, 50),
    maxPackedWeightKg: read("maxPackedWeightKg", "Maximum packed weight (kg)", 0.05, 50),
    isVerified: input.isVerified === true,
  };
}

function parsePackagingCost(raw: unknown): Prisma.Decimal | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1000) {
    throw new CourierSettingsError("Packaging cost must be between 0 and 1000.");
  }
  return new Prisma.Decimal(value.toFixed(2));
}

function parseProfileName(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new CourierSettingsError("Profile name is required.");
  const name = raw.trim();
  if (name.length > 80) throw new CourierSettingsError("Profile name must be 80 characters or fewer.");
  return name;
}

export async function createPackagingProfile(input: Record<string, unknown>): Promise<PackagingProfileOutput> {
  const name = parseProfileName(input.name);
  const parcel = parsePackagingProfileMeasurements(input);
  try {
    const row = await prisma.packagingProfile.create({
      data: { name, ...parcel, ...parseCapacity(input, parcel.packagingType), packagingCost: parsePackagingCost(input.packagingCost), isActive: input.isActive !== false },
    });
    return toProfileOutput(row);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new CourierSettingsError("A packaging profile with this name already exists.", 409);
    }
    throw error;
  }
}

export async function updatePackagingProfile(id: string, input: Record<string, unknown>): Promise<PackagingProfileOutput> {
  const existing = await prisma.packagingProfile.findUnique({ where: { id } });
  if (!existing) throw new CourierSettingsError("Packaging profile not found.", 404);
  const name = parseProfileName(input.name);
  const parcel = parsePackagingProfileMeasurements(input);
  try {
    const row = await prisma.packagingProfile.update({
      where: { id },
      data: { name, ...parcel, ...parseCapacity(input, parcel.packagingType), packagingCost: parsePackagingCost(input.packagingCost), isActive: input.isActive !== false },
    });
    return toProfileOutput(row);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new CourierSettingsError("A packaging profile with this name already exists.", 409);
    }
    throw error;
  }
}

// --- Courier event history --------------------------------------------------

export type CourierEventType =
  | "PAYMENT_VERIFIED"
  | "PARCEL_RECORDED"
  | "PACKED"
  | "QUOTE_REQUESTED"
  | "QUOTE_SKIPPED"
  | "PACKAGING_ASSIGNED"
  | "PACKAGING_NEEDS_STAFF"
  | "PARCELS_ALLOCATED"
  | "BOOKING_PARTIAL"
  | "BOOKING_APPROVED"
  | "BOOKED"
  | "BOOKING_FAILED"
  | "BOOKING_UNCERTAIN"
  | "BOOKING_RECONCILED"
  | "COST_DIFFERENCE"
  | "COST_LIMIT_BLOCKED"
  | "AUTO_BOOKING_SKIPPED"
  // Milestone 206.13
  | "AUTO_BOOKING_HELD"
  | "DAILY_LIMIT_BLOCKED"
  | "WAYBILL_READY"
  | "WAYBILL_NOT_READY"
  | "TRACKING_LOOKUP_OK"
  | "TRACKING_LOOKUP_FAILED"
  | "COLLECTION_ARRANGED"
  | "AUTO_PILOT_STARTED"
  | "AUTO_BOOKING_RELEASED"
  | "AUTO_BOOKING_PAUSED"
  | "TRACKING_RELEASED"
  | "TRACKING_NOT_VERIFIED"
  | "WAYBILL_DOWNLOADED"
  | "COURIER_STATUS"
  | "LOCKER_SET"
  | "READY_FOR_COLLECTION"
  | "CUSTOMER_EMAIL_QUEUED";

export type CourierEventSource = "SYSTEM" | "ADMIN" | "COURIER";

export interface CourierEventActor {
  adminUserId: string;
  email: string;
  role: UserRole;
}

export interface RecordCourierEventInput {
  orderId: string;
  type: CourierEventType;
  source: CourierEventSource;
  message: string;
  actor?: CourierEventActor | null;
}

// Best-effort by design: an audit write failing must never undo or
// block the action it describes, so this never throws.
export async function recordCourierEvent(input: RecordCourierEventInput): Promise<void> {
  try {
    await prisma.courierEvent.create({
      data: {
        orderId: input.orderId,
        type: input.type,
        source: input.source,
        message: input.message.slice(0, 1000),
        actorAdminUserId: input.actor?.adminUserId ?? null,
        actorEmail: input.actor?.email ?? null,
      },
    });
  } catch (error) {
    console.warn(`[courier-events] could not record ${input.type}: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

export interface CourierEventOutput {
  id: string;
  type: string;
  source: string;
  message: string;
  actorEmail: string | null;
  createdAt: Date;
}

export async function listCourierEventsForOrder(orderId: string): Promise<CourierEventOutput[]> {
  return prisma.courierEvent.findMany({
    where: { orderId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, type: true, source: true, message: true, actorEmail: true, createdAt: true },
  });
}
