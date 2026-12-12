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

export interface CourierSettingsOutput {
  bookingCostLimit: number | null;
  trackingEmailsEnabled: boolean;
  staffMayApproveDispatch: boolean;
  updatedAt: Date | null;
}

const DEFAULT_SETTINGS: CourierSettingsOutput = {
  bookingCostLimit: null,
  trackingEmailsEnabled: true,
  staffMayApproveDispatch: false,
  updatedAt: null,
};

// Reads never create a row: until an admin saves, the safe defaults above
// apply (no cost limit means every booking needs an explicit approval
// anyway, and automatic booking refuses to run without a limit).
export async function getCourierSettings(): Promise<CourierSettingsOutput> {
  const row = await prisma.courierSettings.findUnique({ where: { id: COURIER_SETTINGS_ID } });
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    bookingCostLimit: row.bookingCostLimit ? row.bookingCostLimit.toNumber() : null,
    trackingEmailsEnabled: row.trackingEmailsEnabled,
    staffMayApproveDispatch: row.staffMayApproveDispatch,
    updatedAt: row.updatedAt,
  };
}

export interface CourierSettingsInput {
  bookingCostLimit?: unknown;
  trackingEmailsEnabled?: unknown;
  staffMayApproveDispatch?: unknown;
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

export async function updateCourierSettings(input: CourierSettingsInput, adminUserId: string): Promise<CourierSettingsOutput> {
  const data = {
    bookingCostLimit: parseOptionalMoney(input.bookingCostLimit, "Booking cost limit"),
    trackingEmailsEnabled: parseBoolean(input.trackingEmailsEnabled, "Tracking emails"),
    staffMayApproveDispatch: parseBoolean(input.staffMayApproveDispatch, "Staff dispatch approval"),
    updatedByAdminUserId: adminUserId,
  };
  await prisma.courierSettings.upsert({
    where: { id: COURIER_SETTINGS_ID },
    create: { id: COURIER_SETTINGS_ID, ...data },
    update: data,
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
  packagingWeightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  packagingCost: number;
  isActive: boolean;
  isVerified: boolean;
  innerLengthCm: number | null;
  innerWidthCm: number | null;
  innerHeightCm: number | null;
  maxContentsWeightKg: number | null;
}

function toProfileOutput(row: {
  id: string;
  name: string;
  packagingWeightKg: Prisma.Decimal;
  lengthCm: Prisma.Decimal;
  widthCm: Prisma.Decimal;
  heightCm: Prisma.Decimal;
  packagingCost: Prisma.Decimal;
  isActive: boolean;
  isVerified: boolean;
  innerLengthCm: Prisma.Decimal | null;
  innerWidthCm: Prisma.Decimal | null;
  innerHeightCm: Prisma.Decimal | null;
  maxContentsWeightKg: Prisma.Decimal | null;
}): PackagingProfileOutput {
  return {
    id: row.id,
    name: row.name,
    packagingWeightKg: row.packagingWeightKg.toNumber(),
    lengthCm: row.lengthCm.toNumber(),
    widthCm: row.widthCm.toNumber(),
    heightCm: row.heightCm.toNumber(),
    packagingCost: row.packagingCost.toNumber(),
    isActive: row.isActive,
    isVerified: row.isVerified,
    innerLengthCm: row.innerLengthCm ? row.innerLengthCm.toNumber() : null,
    innerWidthCm: row.innerWidthCm ? row.innerWidthCm.toNumber() : null,
    innerHeightCm: row.innerHeightCm ? row.innerHeightCm.toNumber() : null,
    maxContentsWeightKg: row.maxContentsWeightKg ? row.maxContentsWeightKg.toNumber() : null,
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

function parsePackagingProfileMeasurements(input: Record<string, unknown>) {
  const fields: [string, string, number, number][] = [
    ["packagingWeightKg", "Empty packaging weight (kg)", 0.001, 10],
    ["lengthCm", "Outside length (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm],
    ["widthCm", "Outside width (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm],
    ["heightCm", "Outside height (cm)", PARCEL_LIMITS.minDimensionCm, PARCEL_LIMITS.maxDimensionCm],
  ];
  const out: Record<string, number> = {};
  for (const [key, label, min, max] of fields) {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === "") throw new CourierSettingsError(`${label} is required. Measure the real packaging.`);
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value) || value < min || value > max) throw new CourierSettingsError(`${label} must be between ${min} and ${max}.`);
    out[key] = value;
  }
  return out as { packagingWeightKg: number; lengthCm: number; widthCm: number; heightCm: number };
}

// Inside size and weight limit are optional (needed only for mixed or
// multiple-item orders) but come as a complete set.
function parseCapacity(input: Record<string, unknown>) {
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
  return {
    innerLengthCm: inner[0],
    innerWidthCm: inner[1],
    innerHeightCm: inner[2],
    maxContentsWeightKg: read("maxContentsWeightKg", "Maximum contents weight (kg)", 0.01, 50),
    isVerified: input.isVerified === true,
  };
}

function parsePackagingCost(raw: unknown): Prisma.Decimal {
  if (raw === undefined || raw === null || raw === "") return new Prisma.Decimal(0);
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
      data: { name, ...parcel, ...parseCapacity(input), packagingCost: parsePackagingCost(input.packagingCost), isActive: input.isActive !== false },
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
      data: { name, ...parcel, ...parseCapacity(input), packagingCost: parsePackagingCost(input.packagingCost), isActive: input.isActive !== false },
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
  | "BOOKING_APPROVED"
  | "BOOKED"
  | "BOOKING_FAILED"
  | "BOOKING_UNCERTAIN"
  | "BOOKING_RECONCILED"
  | "COST_DIFFERENCE"
  | "COST_LIMIT_BLOCKED"
  | "AUTO_BOOKING_SKIPPED"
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
