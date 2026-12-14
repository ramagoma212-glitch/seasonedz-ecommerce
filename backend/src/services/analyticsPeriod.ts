// Milestone 208: report periods in South African time (SAST, UTC+2 all
// year, no daylight saving). Every report boundary is midnight in
// Johannesburg, never midnight UTC. Pure functions only.

const SAST_OFFSET_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_CUSTOM_DAYS = 366;

export const PERIOD_KEYS = ["today", "yesterday", "last_7_days", "last_30_days", "this_month", "previous_month", "custom"] as const;
export type PeriodKey = (typeof PERIOD_KEYS)[number];

const PERIOD_LABELS: Record<PeriodKey, string> = {
  today: "Today",
  yesterday: "Yesterday",
  last_7_days: "Last 7 days",
  last_30_days: "Last 30 days",
  this_month: "This month",
  previous_month: "Previous month",
  custom: "Custom",
};

export interface DateSpan {
  // Inclusive South African calendar dates.
  from: string;
  to: string;
  // UTC instants: start inclusive, end exclusive.
  start: Date;
  end: Date;
  days: number;
}

export interface ReportRange extends DateSpan {
  key: PeriodKey;
  label: string;
  previous: DateSpan;
}

export class ReportRangeError extends Error {
  statusCode = 400;
}

// "2026-12-14" in South Africa for this instant.
export function sastDate(instant: Date): string {
  return new Date(instant.getTime() + SAST_OFFSET_MS).toISOString().slice(0, 10);
}

// The UTC instant of midnight at the start of a South African date.
export function sastMidnight(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - SAST_OFFSET_MS);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function isRealDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  return new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}

export function span(from: string, to: string): DateSpan {
  const start = sastMidnight(from);
  const end = sastMidnight(addDays(to, 1));
  return { from, to, start, end, days: Math.round((end.getTime() - start.getTime()) / DAY_MS) };
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// The same number of days immediately before.
function precedingSpan(current: DateSpan): DateSpan {
  return span(addDays(current.from, -current.days), addDays(current.from, -1));
}

export function resolveReportRange(query: { period?: unknown; from?: unknown; to?: unknown }, now: Date = new Date()): ReportRange {
  const today = sastDate(now);
  const key: PeriodKey = PERIOD_KEYS.includes(query.period as PeriodKey) ? (query.period as PeriodKey) : "last_30_days";
  let current: DateSpan;
  let previous: DateSpan;

  switch (key) {
    case "today":
      current = span(today, today);
      previous = precedingSpan(current);
      break;
    case "yesterday": {
      const y = addDays(today, -1);
      current = span(y, y);
      previous = precedingSpan(current);
      break;
    }
    case "last_7_days":
      current = span(addDays(today, -6), today);
      previous = precedingSpan(current);
      break;
    case "this_month": {
      current = span(monthStart(today), today);
      // Same days of the previous month (1st to the same day, or its last day).
      const prevMonth = shiftMonth(today.slice(0, 7), -1);
      const [py, pm] = prevMonth.split("-").map(Number);
      const day = Math.min(Number(today.slice(8, 10)), lastDayOfMonth(py!, pm!));
      previous = span(`${prevMonth}-01`, `${prevMonth}-${String(day).padStart(2, "0")}`);
      break;
    }
    case "previous_month": {
      current = monthSpan(shiftMonth(today.slice(0, 7), -1));
      previous = monthSpan(shiftMonth(today.slice(0, 7), -2));
      break;
    }
    case "custom": {
      if (!isRealDate(query.from) || !isRealDate(query.to)) throw new ReportRangeError("Choose a start and end date (YYYY-MM-DD).");
      if (query.from > query.to) throw new ReportRangeError("The start date must be on or before the end date.");
      current = span(query.from, query.to);
      if (current.days > MAX_CUSTOM_DAYS) throw new ReportRangeError(`A custom period can be at most ${MAX_CUSTOM_DAYS} days.`);
      previous = precedingSpan(current);
      break;
    }
    default:
      current = span(addDays(today, -29), today);
      previous = precedingSpan(current);
  }
  return { key, label: PERIOD_LABELS[key], ...current, previous };
}

// A whole calendar month ("2026-12") in South African time.
export function monthSpan(month: string): DateSpan {
  const [y, m] = month.split("-").map(Number);
  return span(`${month}-01`, `${month}-${String(lastDayOfMonth(y!, m!)).padStart(2, "0")}`);
}

// "YYYY-MM" from user input, else the current South African month.
export function parseMonth(raw: unknown, now: Date = new Date()): string {
  return typeof raw === "string" && MONTH_RE.test(raw) ? raw : sastDate(now).slice(0, 7);
}

// The last complete Monday to Sunday week before `now`, in South African time.
export function lastCompleteWeek(now: Date = new Date()): DateSpan {
  const today = sastDate(now);
  const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay(); // 0 Sunday
  const daysSinceMonday = (weekday + 6) % 7;
  const thisMonday = addDays(today, -daysSinceMonday);
  return span(addDays(thisMonday, -7), addDays(thisMonday, -1));
}

export function weekBefore(week: DateSpan): DateSpan {
  return span(addDays(week.from, -7), addDays(week.from, -1));
}

// Each South African date in a span, oldest first.
export function datesIn(range: DateSpan): string[] {
  const out: string[] = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) out.push(d);
  return out;
}
