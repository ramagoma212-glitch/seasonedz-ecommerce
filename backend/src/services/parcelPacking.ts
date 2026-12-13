// Milestones 206.1 to 206.3: the pure packing rules (no database). Given
// what an order contains and the packaging profiles, decide how many
// parcels it needs, what goes in each, and each parcel's packed weight and
// size. Never invents a measurement: anything unknown stays unknown, and a
// parcel is only verified when every value it uses is verified.

import { PARCEL_LIMITS } from "./courierSettings.service.js";

export type Dims = [number, number, number];

export interface PackUnit {
  // Identifies this kind of unit within the order (order item, and the
  // bundle part when it is one), so staff can move units between parcels.
  key?: string;
  label: string;
  // The bundle this unit came in, if any (shown to staff).
  partOf?: string | null;
  // How many of this unit ONE line unit contains (1 for a single product,
  // the component quantity for a bundle part).
  quantity: number;
  weightGrams: number | null;
  weightVerified: boolean;
  // The scale read 0.00: below its reliable range, so the weight is unknown.
  weightBelowScaleResolution?: boolean;
  dims: Dims | null;
  // Length and width when the thickness is not known yet (A4 books).
  footprint?: [number, number] | null;
  dimsVerified: boolean;
}

export interface PackLine {
  label: string;
  quantity: number;
  defaultProfileId: string | null;
  units: PackUnit[];
}

export interface ProfileForSelection {
  id: string;
  name: string;
  isVerified: boolean;
  isActive: boolean;
  // RIGID: a box with a fixed outside size. FLEXIBLE: a plastic courier
  // bag; its length and width are the usable flat size and the packed
  // height comes from what is inside.
  packagingType?: "RIGID" | "FLEXIBLE";
  packagingWeightKg: number | null;
  packagingCost: number | null;
  outer: [number, number, number | null];
  heightAllowanceCm?: number | null;
  inner: Dims | null;
  maxContentsWeightKg: number | null;
  // Most one packed parcel (contents + packaging) may weigh.
  maxPackedWeightKg?: number | null;
}

export interface PackedParcel {
  weightKg: number | null;
  lengthCm: number;
  widthCm: number;
  heightCm: number | null;
}

export interface PlannedParcelItem {
  key: string;
  label: string;
  partOf?: string | null;
  quantity: number;
}

// One parcel of an order, as stored in Shipping.parcelPlan.
export interface PlannedParcel {
  index: number;
  profileId: string | null;
  profileName: string | null;
  packagingType: "RIGID" | "FLEXIBLE" | null;
  weightKg: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  contentsWeightGrams: number | null;
  packagingWeightKg: number | null;
  heightAllowanceCm: number | null;
  contents: PlannedParcelItem[];
  verified: boolean;
  issues: string[];
}

export interface ParcelPlan {
  version: 1;
  source: string;
  parcels: PlannedParcel[];
}

export type PackagingDecision =
  | {
      status: "AUTO_STANDARD" | "AUTO_CAPACITY";
      profile: ProfileForSelection;
      // Parcel 1's measurements (kept for single-parcel callers).
      parcel: PackedParcel;
      parcels: PlannedParcel[];
      contentsWeightGrams: number | null;
      // True only when every parcel is complete and every input verified.
      verified: boolean;
      // What is still unknown or unverified, in plain words.
      issues: string[];
      note: string;
    }
  | { status: "MANUAL"; reason: string; contentsWeightGrams: number | null; doesNotFit?: boolean };

const desc = (d: number[]) => [...d].sort((a, b) => b - a);
const roundUpTenth = (n: number) => Math.ceil(n * 10 - 1e-9) / 10;
const unique = (items: string[]) => [...new Set(items)];

// Conservative fit check for flat items stacked in one box: every item's
// two largest sides must fit the box's two largest inside sides, and the
// stacked thicknesses must fit the remaining inside side.
export function fitsStacked(inner: Dims, items: { dims: Dims; count: number }[]): boolean {
  const [A, B, C] = desc(inner) as Dims;
  let stack = 0;
  for (const item of items) {
    const [a, b, c] = desc(item.dims) as Dims;
    if (a > A || b > B) return false;
    stack += c * item.count;
  }
  return stack <= C;
}

export type Counted = { unit: PackUnit; count: number };

// Every unit the order needs packed, with how many of each.
export function countUnits(lines: PackLine[]): Counted[] {
  return lines.flatMap((line) => line.units.map((unit) => ({ unit, count: unit.quantity * line.quantity })));
}

function sizeOfUnit(unit: PackUnit): { footprint: [number, number] | null; thickness: number | null } {
  if (unit.dims) {
    const [a, b, c] = desc(unit.dims) as Dims;
    return { footprint: [a, b], thickness: c };
  }
  if (unit.footprint) {
    const [a, b] = desc(unit.footprint) as [number, number];
    return { footprint: [a, b], thickness: null };
  }
  return { footprint: null, thickness: null };
}

function weightIssue(unit: PackUnit): string | null {
  if (unit.weightGrams === null) {
    return unit.weightBelowScaleResolution
      ? `${unit.label}: too light for the scale (it read 0.00), weigh it on a more precise scale`
      : `${unit.label}: weight unknown`;
  }
  return unit.weightVerified ? null : `${unit.label}: weight not verified`;
}

function sizeIssue(unit: PackUnit): string | null {
  const size = sizeOfUnit(unit);
  if (!size.footprint) return `${unit.label}: size unknown`;
  if (size.thickness === null) return `${unit.label}: thickness unknown`;
  return unit.dimsVerified ? null : `${unit.label}: size not verified`;
}

function weightIssues(units: Counted[]): string[] {
  return units.map(({ unit }) => weightIssue(unit)).filter((x): x is string => x !== null);
}

function sizeIssues(units: Counted[]): string[] {
  return units.map(({ unit }) => sizeIssue(unit)).filter((x): x is string => x !== null);
}

function profileIssues(profile: ProfileForSelection): string[] {
  const issues: string[] = [];
  if (profile.packagingWeightKg === null) issues.push(`${profile.name}: empty weight unknown`);
  if (!profile.isVerified) issues.push(`${profile.name}: packaging not verified yet`);
  return issues;
}

function packedWeightKg(profile: ProfileForSelection, contentsGrams: number | null): number | null {
  if (contentsGrams === null || profile.packagingWeightKg === null) return null;
  return Math.round(contentsGrams + profile.packagingWeightKg * 1000) / 1000;
}

type Evaluation = { fits: true; parcel: PackedParcel; issues: string[] } | { fits: false; reason: string };

// A flexible courier bag stretches around its contents. Flat-bag rule:
// each item's length plus the total stack thickness must fit the bag's
// length, and its width plus the stack thickness must fit the bag's width.
// The packed height is the stack thickness plus the bag's allowance.
export function evaluateFlexibleBag(profile: ProfileForSelection, units: Counted[], contentsGrams: number | null): Evaluation {
  const [L, W] = desc([profile.outer[0], profile.outer[1]]) as [number, number];
  const sized = units.map((u) => ({ ...u, size: sizeOfUnit(u.unit) }));
  const knownStack = sized.reduce((sum, u) => sum + (u.size.thickness ?? 0) * u.count, 0);
  const stackKnown = sized.every((u) => u.size.thickness !== null);

  for (const { unit, size } of sized) {
    if (!size.footprint) continue;
    const [a, b] = size.footprint;
    if (a > L || b > W) {
      return { fits: false, reason: `${unit.label} (${a} x ${b} cm) is larger than one ${profile.name} (${L} x ${W} cm).` };
    }
    if (a + knownStack > L || b + knownStack > W) {
      return {
        fits: false,
        reason: `The items stack ${roundUpTenth(knownStack)} cm thick${stackKnown ? "" : " or more"}, which is too thick for one ${profile.name} (${L} x ${W} cm).`,
      };
    }
  }
  const limit = contentsLimitGrams(profile);
  if (contentsGrams !== null && limit !== null && contentsGrams > limit) {
    return { fits: false, reason: `The items weigh ${contentsGrams} g, more than one ${profile.name} may hold (${limit} g).` };
  }

  const heightCm = stackKnown ? Math.max(PARCEL_LIMITS.minDimensionCm, roundUpTenth(knownStack + (profile.heightAllowanceCm ?? 0))) : null;
  return {
    fits: true,
    parcel: { weightKg: packedWeightKg(profile, contentsGrams), lengthCm: profile.outer[0], widthCm: profile.outer[1], heightCm },
    issues: unique([...weightIssues(units), ...sizeIssues(units), ...profileIssues(profile)]),
  };
}

// The most the contents of one parcel may weigh: the contents limit, and
// the packed limit minus the empty packaging. An unknown packaging weight
// counts as nothing here, which can only make the limit looser, never
// stricter; such parcels are never verified anyway.
function contentsLimitGrams(profile: ProfileForSelection): number | null {
  const limits: number[] = [];
  if (profile.maxContentsWeightKg !== null && profile.maxContentsWeightKg !== undefined) limits.push(profile.maxContentsWeightKg * 1000);
  if (profile.maxPackedWeightKg !== null && profile.maxPackedWeightKg !== undefined) limits.push(profile.maxPackedWeightKg * 1000 - (profile.packagingWeightKg ?? 0) * 1000);
  return limits.length ? Math.round(Math.min(...limits)) : null;
}

// A box keeps its outside size whatever is inside. As in Milestone 206.1 a
// box is only assumed to fit for its own product (one line, quantity 1);
// anything else goes through the inside-size check below.
function evaluateRigidStandard(profile: ProfileForSelection, units: Counted[], contentsGrams: number | null): Evaluation {
  const limit = contentsLimitGrams(profile);
  if (contentsGrams !== null && limit !== null && contentsGrams > limit) {
    return { fits: false, reason: `The contents are heavier than ${profile.name} allows.` };
  }
  return {
    fits: true,
    parcel: { weightKg: packedWeightKg(profile, contentsGrams), lengthCm: profile.outer[0], widthCm: profile.outer[1], heightCm: profile.outer[2] },
    issues: unique([...weightIssues(units), ...profileIssues(profile)]),
  };
}

function contentsOf(units: Counted[]): PlannedParcelItem[] {
  const byKey = new Map<string, PlannedParcelItem>();
  for (const { unit, count } of units) {
    const key = unit.key ?? unit.label;
    const existing = byKey.get(key);
    if (existing) existing.quantity += count;
    else byKey.set(key, { key, label: unit.label, ...(unit.partOf ? { partOf: unit.partOf } : {}), quantity: count });
  }
  return [...byKey.values()];
}

function toPlanned(index: number, profile: ProfileForSelection, parcel: PackedParcel, units: Counted[], contentsGrams: number | null, issues: string[]): PlannedParcel {
  const complete = parcel.weightKg !== null && parcel.heightCm !== null;
  return {
    index,
    profileId: profile.id,
    profileName: profile.name,
    packagingType: profile.packagingType ?? "RIGID",
    weightKg: parcel.weightKg,
    lengthCm: parcel.lengthCm,
    widthCm: parcel.widthCm,
    heightCm: parcel.heightCm,
    contentsWeightGrams: contentsGrams,
    packagingWeightKg: profile.packagingWeightKg,
    heightAllowanceCm: profile.packagingType === "FLEXIBLE" ? profile.heightAllowanceCm ?? null : null,
    contents: contentsOf(units),
    verified: complete && issues.length === 0,
    issues,
  };
}

function sumContents(units: Counted[]): number | null {
  return units.some(({ unit }) => unit.weightGrams === null) ? null : units.reduce((sum, { unit, count }) => sum + unit.weightGrams! * count, 0);
}

function decisionFrom(
  status: "AUTO_STANDARD" | "AUTO_CAPACITY",
  profile: ProfileForSelection,
  parcels: PlannedParcel[],
  contents: number | null,
  note: string,
  extraIssues: string[] = []
): PackagingDecision {
  const issues = unique([...parcels.flatMap((p) => p.issues), ...extraIssues]);
  const first = parcels[0]!;
  return {
    status,
    profile,
    parcel: { weightKg: first.weightKg, lengthCm: first.lengthCm!, widthCm: first.widthCm!, heightCm: first.heightCm },
    parcels,
    contentsWeightGrams: contents,
    verified: parcels.every((p) => p.verified) && extraIssues.length === 0,
    issues,
    note,
  };
}

// --- Several flyer bags ---------------------------------------------------------------

interface Piece {
  unit: PackUnit;
  footprint: [number, number] | null;
  thickness: number | null;
}

interface Bag {
  pieces: Piece[];
  stack: number;
  maxA: number;
  maxB: number;
  knownGrams: number;
}

function piecesOf(units: Counted[]): Piece[] {
  const pieces: Piece[] = [];
  for (const { unit, count } of units) {
    const size = sizeOfUnit(unit);
    for (let i = 0; i < count; i += 1) pieces.push({ unit, footprint: size.footprint, thickness: size.thickness });
  }
  return pieces;
}

function bagAccepts(bag: Bag, piece: Piece, L: number, W: number, limitGrams: number | null): boolean {
  const stack = bag.stack + (piece.thickness ?? 0);
  const a = Math.max(bag.maxA, piece.footprint?.[0] ?? 0);
  const b = Math.max(bag.maxB, piece.footprint?.[1] ?? 0);
  if (a + stack > L || b + stack > W) return false;
  if (limitGrams !== null && bag.knownGrams + (piece.unit.weightGrams ?? 0) > limitGrams) return false;
  return true;
}

function addToBag(bag: Bag, piece: Piece) {
  bag.pieces.push(piece);
  bag.stack += piece.thickness ?? 0;
  bag.maxA = Math.max(bag.maxA, piece.footprint?.[0] ?? 0);
  bag.maxB = Math.max(bag.maxB, piece.footprint?.[1] ?? 0);
  bag.knownGrams += piece.unit.weightGrams ?? 0;
}

function countedFromPieces(pieces: Piece[]): Counted[] {
  const byUnit = new Map<PackUnit, number>();
  for (const piece of pieces) byUnit.set(piece.unit, (byUnit.get(piece.unit) ?? 0) + 1);
  return [...byUnit.entries()].map(([unit, count]) => ({ unit, count }));
}

// Why one item can't go in any single bag, or null when it can.
function aloneProblem(piece: Piece, profile: ProfileForSelection, L: number, W: number, limitGrams: number | null): string | null {
  const t = piece.thickness ?? 0;
  if (piece.footprint) {
    const [a, b] = piece.footprint;
    if (a > L || b > W) return `${piece.unit.label} (${a} x ${b} cm) is larger than one ${profile.name} (${L} x ${W} cm).`;
    if (a + t > L || b + t > W) return `${piece.unit.label} is too thick (${t} cm) for one ${profile.name}.`;
  }
  if (limitGrams !== null && piece.unit.weightGrams !== null && piece.unit.weightGrams > limitGrams) {
    return `${piece.unit.label} weighs ${piece.unit.weightGrams} g, more than one ${profile.name} may carry (${limitGrams} g of contents).`;
  }
  return null;
}

export type BagPacking = { ok: true; parcels: PlannedParcel[]; extraIssues: string[] } | { ok: false; reason: string };

// Packs everything into as few bags as the rules allow (first fit,
// thickest and heaviest first). No fixed number of items per bag: only the
// bag's usable size, the items' sizes and thickness, and the weight limit
// decide. Unknown thickness or weight count as nothing while allocating,
// so the count is a minimum and the plan is flagged as such.
export function packIntoBags(profile: ProfileForSelection, units: Counted[]): BagPacking {
  const [L, W] = desc([profile.outer[0], profile.outer[1]]) as [number, number];
  const limitGrams = contentsLimitGrams(profile);
  const pieces = piecesOf(units);
  for (const piece of pieces) {
    const problem = aloneProblem(piece, profile, L, W, limitGrams);
    if (problem) return { ok: false, reason: problem };
  }
  const sorted = [...pieces].sort(
    (x, y) => (y.thickness ?? 0) - (x.thickness ?? 0) || (y.unit.weightGrams ?? 0) - (x.unit.weightGrams ?? 0) || x.unit.label.localeCompare(y.unit.label)
  );
  const bags: Bag[] = [];
  for (const piece of sorted) {
    const bag = bags.find((b) => bagAccepts(b, piece, L, W, limitGrams));
    if (bag) addToBag(bag, piece);
    else {
      const fresh: Bag = { pieces: [], stack: 0, maxA: 0, maxB: 0, knownGrams: 0 };
      addToBag(fresh, piece);
      bags.push(fresh);
    }
  }
  const parcels = bags.map((bag, i) => measureBag(profile, countedFromPieces(bag.pieces), i + 1).parcel);
  const uncertain = pieces.length > 1 && pieces.some((p) => p.thickness === null || p.unit.weightGrams === null);
  return {
    ok: true,
    parcels,
    extraIssues: uncertain ? ["The number of parcels is a minimum until every item's weight and thickness are measured"] : [],
  };
}

// Measures one bag of the given contents. Also says whether the contents
// really fit (used when staff choose the allocation themselves).
export function measureBag(profile: ProfileForSelection, units: Counted[], index: number): { parcel: PlannedParcel; fitProblem: string | null } {
  const contents = sumContents(units);
  const evaluation = evaluateFlexibleBag(profile, units, contents);
  if (evaluation.fits) {
    return { parcel: toPlanned(index, profile, evaluation.parcel, units, contents, evaluation.issues), fitProblem: null };
  }
  // Doesn't fit: still describe it, but never as verified.
  const stackKnown = units.every(({ unit }) => sizeOfUnit(unit).thickness !== null);
  const stack = units.reduce((sum, { unit, count }) => sum + (sizeOfUnit(unit).thickness ?? 0) * count, 0);
  const parcel: PackedParcel = {
    weightKg: packedWeightKg(profile, contents),
    lengthCm: profile.outer[0],
    widthCm: profile.outer[1],
    heightCm: stackKnown ? Math.max(PARCEL_LIMITS.minDimensionCm, roundUpTenth(stack + (profile.heightAllowanceCm ?? 0))) : null,
  };
  const issues = unique([`Parcel ${index} is too full: ${evaluation.reason}`, ...weightIssues(units), ...sizeIssues(units), ...profileIssues(profile)]);
  return { parcel: { ...toPlanned(index, profile, parcel, units, contents, issues), verified: false }, fitProblem: evaluation.reason };
}

// --- Choosing --------------------------------------------------------------------------

const parcelVolume = (p: PackedParcel) => p.lengthCm * p.widthCm * (p.heightCm ?? 0);

export function choosePackaging(lines: PackLine[], profiles: ProfileForSelection[], storeDefaultProfileId: string | null = null): PackagingDecision {
  const units = countUnits(lines);
  if (units.length === 0) return { status: "MANUAL", reason: "This order has no physical items to pack.", contentsWeightGrams: null };

  const contents = sumContents(units);
  const active = profiles.filter((p) => p.isActive);
  const itemCount = units.reduce((n, u) => n + u.count, 0);

  // 1. The order's default packaging: each line's product default, or the
  //    store-wide default when the product has none.
  const defaultIds = [...new Set(lines.map((l) => l.defaultProfileId ?? storeDefaultProfileId))];
  const defaultProfile = defaultIds.length === 1 && defaultIds[0] ? active.find((p) => p.id === defaultIds[0]) : undefined;

  // Flexible bags (the A4 flyer): as many bags as the order needs.
  if (defaultProfile?.packagingType === "FLEXIBLE") {
    const packing = packIntoBags(defaultProfile, units);
    if (!packing.ok) {
      return {
        status: "MANUAL",
        reason: `Does not fit one ${defaultProfile.name}. ${packing.reason} Pack it in suitable packaging and enter the measured parcel.`,
        contentsWeightGrams: contents,
        doesNotFit: true,
      };
    }
    const count = packing.parcels.length;
    const note =
      count === 1
        ? `Standard packaging for all ${itemCount} item(s).`
        : `Standard packaging: ${count} x ${defaultProfile.name} for ${itemCount} item(s).`;
    return decisionFrom("AUTO_STANDARD", defaultProfile, packing.parcels, contents, note, packing.extraIssues);
  }

  const singleUnitOrder = lines.length === 1 && lines[0]!.quantity === 1;
  const defaultEval: Evaluation | null = defaultProfile && singleUnitOrder ? evaluateRigidStandard(defaultProfile, units, contents) : null;
  const defaultNote = defaultProfile && singleUnitOrder ? `Standard packaging for ${lines[0]!.label}.` : "";
  if (defaultProfile && defaultEval?.fits && defaultProfile.isVerified) {
    return decisionFrom("AUTO_STANDARD", defaultProfile, [toPlanned(1, defaultProfile, defaultEval.parcel, units, contents, defaultEval.issues)], contents, defaultNote);
  }

  // 2. Mixed carts and multiple quantities in boxes: the smallest verified
  //    packaging whose inside size (or flat-bag size) and weight limit
  //    really fit everything. Needs verified weights and sizes.
  const weightsReady = contents !== null && units.every(({ unit }) => unit.weightVerified);
  const unsized = units.find(({ unit }) => !unit.dims || !unit.dimsVerified);
  if (weightsReady && !unsized) {
    const items = units.map(({ unit, count }) => ({ dims: unit.dims!, count }));
    const fitting = active
      .filter((p) => p.isVerified && p.packagingWeightKg !== null && p.maxContentsWeightKg !== null && contents <= p.maxContentsWeightKg * 1000)
      .map((p) => {
        if (p.packagingType === "FLEXIBLE") {
          const evaluation = evaluateFlexibleBag(p, units, contents);
          return evaluation.fits ? { profile: p, evaluation } : null;
        }
        if (!p.inner || p.outer[2] === null || !fitsStacked(p.inner, items)) return null;
        return { profile: p, evaluation: { parcel: { weightKg: packedWeightKg(p, contents), lengthCm: p.outer[0], widthCm: p.outer[1], heightCm: p.outer[2] }, issues: [] as string[] } };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => parcelVolume(a.evaluation.parcel) - parcelVolume(b.evaluation.parcel) || a.profile.packagingWeightKg! - b.profile.packagingWeightKg!);
    const chosen = fitting[0];
    if (chosen) {
      return decisionFrom(
        "AUTO_CAPACITY",
        chosen.profile,
        [toPlanned(1, chosen.profile, chosen.evaluation.parcel, units, contents, chosen.evaluation.issues)],
        contents,
        `Smallest verified packaging that fits all ${itemCount} item(s).`
      );
    }
  }

  // 3. A default box that is not verified yet: keep it as an estimate.
  if (defaultProfile && defaultEval?.fits) {
    return decisionFrom("AUTO_STANDARD", defaultProfile, [toPlanned(1, defaultProfile, defaultEval.parcel, units, contents, defaultEval.issues)], contents, defaultNote);
  }

  // 4. Needs a person.
  if (defaultEval && !defaultEval.fits) {
    return {
      status: "MANUAL",
      reason: `Does not fit one ${defaultProfile!.name}. ${defaultEval.reason} Pack it in suitable packaging and enter the measured parcel.`,
      contentsWeightGrams: contents,
      doesNotFit: true,
    };
  }
  const unweighed = units.find(({ unit }) => unit.weightGrams === null || !unit.weightVerified);
  if (unweighed) {
    return {
      status: "MANUAL",
      reason: `${unweighed.unit.label} has no verified weight, so the parcel must be weighed and entered by hand.`,
      contentsWeightGrams: contents,
    };
  }
  if (unsized) {
    return {
      status: "MANUAL",
      reason: `${unsized.unit.label} has no verified size, so suitable packaging can't be chosen automatically.`,
      contentsWeightGrams: contents,
    };
  }
  return {
    status: "MANUAL",
    reason: "No verified packaging with a known inside size and weight limit fits these items.",
    contentsWeightGrams: contents,
    doesNotFit: true,
  };
}

// --- Staff allocation -------------------------------------------------------------------

export interface AllocationEntry {
  key: string;
  parcel: number;
  quantity: number;
}

export class AllocationError extends Error {}

// Staff choose which parcel each unit goes in. Every unit must be placed
// exactly once; each bag is then measured with the same rules as the
// automatic plan. A bag that can't hold its contents is refused.
export function planFromAllocation(profile: ProfileForSelection, units: Counted[], allocation: AllocationEntry[]): PlannedParcel[] {
  if (profile.packagingType !== "FLEXIBLE") throw new AllocationError("Choosing parcels by hand works with bag packaging. For boxes, enter the measured parcels.");
  const byKey = new Map<string, Counted>();
  for (const counted of units) {
    const key = counted.unit.key ?? counted.unit.label;
    const existing = byKey.get(key);
    if (existing) existing.count += counted.count;
    else byKey.set(key, { unit: counted.unit, count: counted.count });
  }
  const placed = new Map<string, number>();
  const parcelNumbers = new Set<number>();
  for (const entry of allocation) {
    if (!byKey.has(entry.key)) throw new AllocationError("The allocation names an item that is not in this order.");
    if (!Number.isInteger(entry.parcel) || entry.parcel < 1 || entry.parcel > 100) throw new AllocationError("Parcel numbers must be whole numbers from 1.");
    if (!Number.isInteger(entry.quantity) || entry.quantity < 0) throw new AllocationError("Quantities must be whole numbers.");
    if (entry.quantity === 0) continue;
    placed.set(entry.key, (placed.get(entry.key) ?? 0) + entry.quantity);
    parcelNumbers.add(entry.parcel);
  }
  for (const [key, counted] of byKey) {
    const got = placed.get(key) ?? 0;
    if (got !== counted.count) {
      throw new AllocationError(`${counted.unit.label}: ${counted.count} must be packed, but ${got} ${got === 1 ? "is" : "are"} placed. Place every item exactly once.`);
    }
  }
  // Parcels are renumbered 1, 2, 3... in the order staff used them.
  const ordered = [...parcelNumbers].sort((a, b) => a - b);
  const parcels: PlannedParcel[] = [];
  ordered.forEach((number, i) => {
    const contents: Counted[] = allocation
      .filter((e) => e.parcel === number && e.quantity > 0)
      .map((e) => ({ unit: byKey.get(e.key)!.unit, count: e.quantity }));
    const merged = countedMerge(contents);
    const measured = measureBag(profile, merged, i + 1);
    if (measured.fitProblem) throw new AllocationError(`Parcel ${i + 1} is too full: ${measured.fitProblem}`);
    parcels.push(measured.parcel);
  });
  return parcels;
}

function countedMerge(units: Counted[]): Counted[] {
  const byUnit = new Map<PackUnit, number>();
  for (const { unit, count } of units) byUnit.set(unit, (byUnit.get(unit) ?? 0) + count);
  return [...byUnit.entries()].map(([unit, count]) => ({ unit, count }));
}

// Re-measures parcels that are already allocated (chosen by staff, or
// already packed) with the latest measurements, keeping what is in each
// parcel. A parcel that no longer fits is kept but flagged, never
// verified. Returns null when the stored contents no longer match the
// order, so the caller can work the plan out again.
export function remeasurePlan(profile: ProfileForSelection, units: Counted[], plan: ParcelPlan): PlannedParcel[] | null {
  if (profile.packagingType !== "FLEXIBLE") return null;
  if (!allocationMatchesOrder(units, plan.parcels)) return null;
  const byKey = new Map<string, PackUnit>();
  for (const { unit } of units) byKey.set(unit.key ?? unit.label, unit);
  return plan.parcels.map((stored, i) =>
    measureBag(
      profile,
      countedMerge(stored.contents.filter((c) => c.quantity > 0).map((c) => ({ unit: byKey.get(c.key)!, count: c.quantity }))),
      i + 1
    ).parcel
  );
}

// Every unit of the order appears in exactly one parcel: nothing left
// out, nothing counted twice. Used by tests and as a guard before saving.
export function allocationMatchesOrder(units: Counted[], parcels: PlannedParcel[]): boolean {
  const need = new Map<string, number>();
  for (const { unit, count } of units) need.set(unit.key ?? unit.label, (need.get(unit.key ?? unit.label) ?? 0) + count);
  const got = new Map<string, number>();
  for (const parcel of parcels) for (const item of parcel.contents) got.set(item.key, (got.get(item.key) ?? 0) + item.quantity);
  if (need.size !== got.size) return false;
  for (const [key, count] of need) if (got.get(key) !== count) return false;
  return true;
}

// --- Reading a stored plan ---------------------------------------------------------------

export function isParcelComplete(p: Pick<PlannedParcel, "weightKg" | "lengthCm" | "widthCm" | "heightCm">): boolean {
  return p.weightKg !== null && p.lengthCm !== null && p.widthCm !== null && p.heightCm !== null;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

// Reads Shipping.parcelPlan, or (for parcels saved before Milestone 206.3)
// builds a one-parcel plan from the single parcel columns.
export function readParcelPlan(shipping: {
  parcelPlan?: unknown;
  parcelSource?: string | null;
  parcelMeasurementsVerified?: boolean;
  parcelWeightKg?: unknown;
  parcelLengthCm?: unknown;
  parcelWidthCm?: unknown;
  parcelHeightCm?: unknown;
  packagingProfileId?: string | null;
  packagingProfileName?: string | null;
}): ParcelPlan | null {
  const raw = shipping.parcelPlan as ParcelPlan | null | undefined;
  if (raw && typeof raw === "object" && Array.isArray(raw.parcels) && raw.parcels.length > 0) {
    return {
      version: 1,
      source: typeof raw.source === "string" ? raw.source : shipping.parcelSource ?? "MANUAL",
      parcels: raw.parcels.map((p, i) => ({
        index: i + 1,
        profileId: p.profileId ?? null,
        profileName: p.profileName ?? null,
        packagingType: p.packagingType ?? null,
        weightKg: num(p.weightKg),
        lengthCm: num(p.lengthCm),
        widthCm: num(p.widthCm),
        heightCm: num(p.heightCm),
        contentsWeightGrams: num(p.contentsWeightGrams),
        packagingWeightKg: num(p.packagingWeightKg),
        heightAllowanceCm: num(p.heightAllowanceCm),
        contents: Array.isArray(p.contents)
          ? p.contents
              .filter((c) => c && typeof c.key === "string")
              .map((c) => ({ key: c.key, label: String(c.label ?? c.key), ...(c.partOf ? { partOf: String(c.partOf) } : {}), quantity: Number(c.quantity) || 0 }))
          : [],
        verified: p.verified === true,
        issues: Array.isArray(p.issues) ? p.issues.map(String) : [],
      })),
    };
  }
  const weightKg = num(shipping.parcelWeightKg);
  const lengthCm = num(shipping.parcelLengthCm);
  const widthCm = num(shipping.parcelWidthCm);
  const heightCm = num(shipping.parcelHeightCm);
  if (weightKg === null && lengthCm === null && widthCm === null && heightCm === null) return null;
  return {
    version: 1,
    source: shipping.parcelSource ?? "MANUAL",
    parcels: [
      {
        index: 1,
        profileId: shipping.packagingProfileId ?? null,
        profileName: shipping.packagingProfileName ?? null,
        packagingType: null,
        weightKg,
        lengthCm,
        widthCm,
        heightCm,
        contentsWeightGrams: null,
        packagingWeightKg: null,
        heightAllowanceCm: null,
        contents: [],
        verified: shipping.parcelMeasurementsVerified === true,
        issues: [],
      },
    ],
  };
}

// --- Courier shipments ------------------------------------------------------------------

// Door delivery: one shipment carrying every parcel. Locker delivery: no
// more parcels per shipment than Courier Guy allows (1 until confirmed),
// so a several-parcel locker order becomes several shipments, each with
// its own cost and tracking number.
export function planShipments(parcelCount: number, isLocker: boolean, lockerParcelsPerShipment: number): number[][] {
  const all = Array.from({ length: parcelCount }, (_, i) => i + 1);
  if (!isLocker) return [all];
  const size = Math.max(1, Math.floor(lockerParcelsPerShipment) || 1);
  const groups: number[][] = [];
  for (let i = 0; i < all.length; i += size) groups.push(all.slice(i, i + size));
  return groups;
}
