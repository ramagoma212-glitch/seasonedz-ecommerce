// Milestone 207: read-only PayFast transaction lookup.
//
// Used for one purpose: to settle whether a payment attempt that never
// received an ITN was actually paid, before a customer is allowed to pay
// again or a reservation is released. It never marks anything as paid by
// itself; a payment found here without an ITN becomes a payment exception
// for a person to review.
//
// What is and is not verified (see the Milestone 207 readiness report):
// the request format follows PayFast's official PHP SDK
// (github.com/Payfast/payfast-php-sdk): base https://api.payfast.co.za,
// headers merchant-id / version (v1) / timestamp / signature, where the
// signature is the MD5 of every header and query value plus the
// passphrase, sorted by key and PHP-urlencoded. The public sandbox
// merchant was refused (401) during development, so the exact response
// layout of transactions/history could not be observed. This module
// therefore parses tolerantly (JSON or CSV, any column whose name looks
// like m_payment_id / pf_payment_id), and stays unused until an admin runs
// the verification check against the real account and it succeeds.
//
// Never logs credentials, the signature, or any transaction row.
import { createHash } from "node:crypto";
import { payfastConfig } from "../config/payfast.js";
import { payfastUrlEncode } from "../utils/payfastSignature.js";
import { isProductionRuntime } from "../config/runtime.js";

const API_BASE = "https://api.payfast.co.za";
const API_VERSION = "v1";
const REQUEST_TIMEOUT_MS = 10_000;

export type PayfastLookupOutcome =
  | { kind: "found"; pfPaymentId: string | null; amountGross: string | null; status: string | null }
  | { kind: "not_found" }
  | { kind: "unavailable"; reason: string };

export interface PayfastHistoryRow {
  mPaymentId: string | null;
  pfPaymentId: string | null;
  amountGross: string | null;
  status: string | null;
}

export interface ParsedHistory {
  recognised: boolean;
  columns: string[];
  rows: PayfastHistoryRow[];
}

// PayFast's documented timestamp format is PHP date("Y-m-d\TH:i:sO"),
// e.g. 2026-12-14T10:00:00+0000. Always sent in UTC.
export function payfastApiTimestamp(now: Date = new Date()): string {
  return `${now.toISOString().slice(0, 19)}+0000`;
}

export function payfastApiSignature(values: Record<string, string>, passphrase: string | undefined): string {
  const withPassphrase: Record<string, string> = { ...values };
  if (passphrase) withPassphrase.passphrase = passphrase;
  const query = Object.keys(withPassphrase)
    .sort()
    .map((key) => `${key}=${payfastUrlEncode(withPassphrase[key] ?? "")}`)
    .join("&");
  return createHash("md5").update(query).digest("hex");
}

function normaliseColumn(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findColumn(columns: string[], candidates: string[]): number {
  const normalised = columns.map(normaliseColumn);
  for (const candidate of candidates) {
    const index = normalised.indexOf(candidate);
    if (index >= 0) return index;
  }
  return -1;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out.map((value) => value.trim());
}

const M_PAYMENT_COLUMNS = ["mpaymentid", "merchantpaymentid", "mpayment"];
const PF_PAYMENT_COLUMNS = ["pfpaymentid", "paymentid", "pfid"];
const GROSS_COLUMNS = ["gross", "amountgross", "amount"];
const STATUS_COLUMNS = ["status", "paymentstatus", "type"];

function rowsFromTable(columns: string[], table: string[][]): ParsedHistory {
  const mIndex = findColumn(columns, M_PAYMENT_COLUMNS);
  if (mIndex < 0) return { recognised: false, columns, rows: [] };
  const pfIndex = findColumn(columns, PF_PAYMENT_COLUMNS);
  const grossIndex = findColumn(columns, GROSS_COLUMNS);
  const statusIndex = findColumn(columns, STATUS_COLUMNS);
  const pick = (row: string[], index: number) => (index >= 0 && row[index] ? row[index]! : null);
  return {
    recognised: true,
    columns,
    rows: table.map((row) => ({ mPaymentId: pick(row, mIndex), pfPaymentId: pick(row, pfIndex), amountGross: pick(row, grossIndex), status: pick(row, statusIndex) })),
  };
}

// Accepts whatever the history endpoint returns: a JSON array of objects,
// a JSON object wrapping one ({ data: [...] } / { response: ... }), or CSV
// text (possibly itself wrapped in JSON as a string).
export function parsePayfastHistory(body: string): ParsedHistory {
  const trimmed = body.trim();
  if (!trimmed) return { recognised: false, columns: [], rows: [] };

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const json = JSON.parse(trimmed) as unknown;
      const unwrap = (value: unknown): unknown => {
        if (value && typeof value === "object" && !Array.isArray(value)) {
          const record = value as Record<string, unknown>;
          for (const key of ["data", "response", "transactions", "history"]) {
            if (key in record) return unwrap(record[key]);
          }
        }
        return value;
      };
      const inner = unwrap(json);
      if (typeof inner === "string") return parsePayfastHistory(inner);
      if (Array.isArray(inner)) {
        const objects = inner.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object");
        const columns = [...new Set(objects.flatMap((entry) => Object.keys(entry)))];
        const table = objects.map((entry) => columns.map((column) => (entry[column] === null || entry[column] === undefined ? "" : String(entry[column]))));
        return rowsFromTable(columns, table);
      }
      return { recognised: false, columns: [], rows: [] };
    } catch {
      // Not JSON after all: fall through to CSV.
    }
  }

  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { recognised: false, columns: [], rows: [] };
  const columns = parseCsvLine(lines[0]!);
  return rowsFromTable(columns, lines.slice(1).map(parseCsvLine));
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; text: () => Promise<string> }>;

// The single network call. `fetchImpl` is injectable for the tests.
export async function fetchPayfastHistory(from: Date, to: Date, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<{ ok: true; parsed: ParsedHistory } | { ok: false; reason: string }> {
  if (!payfastConfig.enabled || !payfastConfig.merchantId) return { ok: false, reason: "PayFast is not configured on this server." };

  const query: Record<string, string> = { from: formatDate(from), to: formatDate(to), offset: "0", limit: "1000" };
  const headers: Record<string, string> = { "merchant-id": payfastConfig.merchantId, version: API_VERSION, timestamp: payfastApiTimestamp() };
  const signature = payfastApiSignature({ ...headers, ...query }, payfastConfig.passphrase);
  const sandbox = payfastConfig.mode === "sandbox" ? "&testing=true" : "";
  const url = `${API_BASE}/transactions/history?${new URLSearchParams(query).toString()}${sandbox}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { method: "GET", headers: { ...headers, signature, accept: "application/json" }, signal: controller.signal });
    if (response.status !== 200) return { ok: false, reason: `PayFast answered with HTTP ${response.status}.` };
    const parsed = parsePayfastHistory(await response.text());
    return { ok: true, parsed };
  } catch (error) {
    return { ok: false, reason: error instanceof Error && error.name === "AbortError" ? "PayFast did not answer in time." : "Could not reach PayFast." };
  } finally {
    clearTimeout(timer);
  }
}

// Looks for one payment reference in the account's history. "not_found"
// is returned only when the history was fetched AND recognised; any doubt
// is "unavailable", which callers must treat as still uncertain.
export async function lookupPaymentByReference(reference: string, initiatedAt: Date, fetchImpl?: FetchLike): Promise<PayfastLookupOutcome> {
  if (!isProductionRuntime()) return { kind: "unavailable", reason: "PayFast lookups only run on the production server." };
  const from = new Date(initiatedAt.getTime() - 24 * 60 * 60 * 1000);
  const to = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const result = await fetchPayfastHistory(from, to, fetchImpl);
  if (!result.ok) return { kind: "unavailable", reason: result.reason };
  if (!result.parsed.recognised) return { kind: "unavailable", reason: "The PayFast history format was not recognised." };
  const match = result.parsed.rows.find((row) => row.mPaymentId === reference);
  if (!match) return { kind: "not_found" };
  return { kind: "found", pfPaymentId: match.pfPaymentId, amountGross: match.amountGross, status: match.status };
}

export interface LookupVerificationResult {
  verified: boolean;
  message: string;
  // Column names only (never row data), so staff can see what PayFast sent.
  columns: string[];
  rowCount: number;
}

// The Admin "verify PayFast lookup" check. Read-only against PayFast.
// Verified only when the history call succeeds and at least one recent
// transaction row is recognised, which proves both the signing and the
// response layout against the real account.
export async function verifyPayfastLookup(days = 60, fetchImpl?: FetchLike): Promise<LookupVerificationResult> {
  const to = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const result = await fetchPayfastHistory(from, to, fetchImpl);
  if (!result.ok) return { verified: false, message: result.reason, columns: [], rowCount: 0 };
  const { parsed } = result;
  if (!parsed.recognised) {
    return { verified: false, message: "PayFast answered, but no payment reference column was found in the response.", columns: parsed.columns.slice(0, 40), rowCount: 0 };
  }
  const withReference = parsed.rows.filter((row) => row.mPaymentId).length;
  if (withReference === 0) {
    return { verified: false, message: `PayFast answered, but there were no transactions with a payment reference in the last ${days} days to confirm the layout. Try again after the next real payment.`, columns: parsed.columns.slice(0, 40), rowCount: parsed.rows.length };
  }
  return { verified: true, message: `PayFast lookup works: ${withReference} recent transaction(s) with a payment reference were read.`, columns: parsed.columns.slice(0, 40), rowCount: parsed.rows.length };
}
