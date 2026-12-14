// Milestone 207: read-only PayFast transaction lookup.
//
// Used for one purpose: to settle whether a payment attempt that never
// received an ITN was actually paid, before a customer is allowed to pay
// again or a reservation is released. It never marks anything as paid by
// itself; a payment found here without an ITN becomes a payment exception
// for a person to review.
//
// How it was verified: the request format follows PayFast's official PHP
// SDK (github.com/Payfast/payfast-php-sdk, lib/Request.php and Auth.php):
// base https://api.payfast.co.za, headers merchant-id / version (v1) /
// timestamp / signature, where the signature is the MD5 of every header
// and query value plus the passphrase, sorted by key and PHP-urlencoded.
// On 2026-12-14 this exact code was accepted by PayFast for the SDK's own
// public test merchant, and the real response layout was observed (see
// fetchPayfastHistory). It stays unused until an admin runs the
// verification check against the real account and it passes.
//
// Never logs credentials, the signature, or any transaction row.
import { createHash } from "node:crypto";
import { payfastConfig } from "../config/payfast.js";
import { payfastUrlEncode } from "../utils/payfastSignature.js";
import { PaymentAttemptStatus, PaymentMethod, PaymentStatus } from "@prisma/client";
import { prisma } from "../config/prisma.js";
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

// Observed against PayFast's public SDK test merchant (2026-12-14): the
// history comes back as CSV (Date, Type, ..., Gross, Fee, Net, Balance,
// "M Payment ID", "PF Payment ID", ...), one row per ledger entry, so only
// money actually received appears (Type FUNDS_RECEIVED); failed or
// cancelled payments never do. An empty range is HTTP 204, `to` is
// inclusive and may be in the future, and offset/limit page the result.
const PAGE_LIMIT = 1000;
const MAX_PAGES = 10;

async function safeText(response: { text: () => Promise<string> }): Promise<string> {
  try {
    return (await response.text()).slice(0, 2000);
  } catch {
    return "";
  }
}

// Turns a refusal into a message that is safe to show in Admin: PayFast's
// own short error text (it never contains credentials), or a description
// of an HTML error page. Never the request, the signature or a row.
export function describeRefusal(status: number, body: string): string {
  const trimmed = body.trim();
  if (trimmed.startsWith("{")) {
    try {
      const json = JSON.parse(trimmed) as { data?: { response?: unknown } };
      const text = typeof json.data?.response === "string" ? json.data.response.replace(/[^\x20-\x7E]/g, "").slice(0, 160) : "";
      if (text) return `PayFast answered with HTTP ${status}: ${text}`;
    } catch {
      // Fall through.
    }
  }
  if (status === 403 && trimmed.startsWith("<")) {
    return "PayFast answered with HTTP 403: its gateway refused the transaction history request before checking the merchant's credentials.";
  }
  return `PayFast answered with HTTP ${status}.`;
}

type PageResult = { ok: true; status: number; text: string } | { ok: false; reason: string };

async function fetchHistoryPage(from: Date, to: Date, offset: number, fetchImpl: FetchLike): Promise<PageResult> {
  const query: Record<string, string> = { from: formatDate(from), to: formatDate(to), offset: String(offset), limit: String(PAGE_LIMIT) };
  const headers: Record<string, string> = { "merchant-id": payfastConfig.merchantId ?? "", version: API_VERSION, timestamp: payfastApiTimestamp() };
  const signature = payfastApiSignature({ ...headers, ...query }, payfastConfig.passphrase);
  const sandbox = payfastConfig.mode === "sandbox" ? "&testing=true" : "";
  const url = `${API_BASE}/transactions/history?${new URLSearchParams(query).toString()}${sandbox}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { method: "GET", headers: { ...headers, signature }, signal: controller.signal });
    if (response.status === 204) return { ok: true, status: 204, text: "" };
    if (response.status !== 200) return { ok: false, reason: describeRefusal(response.status, await safeText(response)) };
    return { ok: true, status: 200, text: await response.text() };
  } catch (error) {
    return { ok: false, reason: error instanceof Error && error.name === "AbortError" ? "PayFast did not answer in time." : "Could not reach PayFast." };
  } finally {
    clearTimeout(timer);
  }
}

// Reads the whole history for a date range, page by page. A range PayFast
// reports as empty (HTTP 204) is a recognised, empty history. Anything that
// cannot be read completely is a failure, never a partial answer.
export async function fetchPayfastHistory(from: Date, to: Date, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<{ ok: true; parsed: ParsedHistory } | { ok: false; reason: string }> {
  if (!payfastConfig.enabled || !payfastConfig.merchantId) return { ok: false, reason: "PayFast is not configured on this server." };

  let columns: string[] = [];
  const rows: PayfastHistoryRow[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await fetchHistoryPage(from, to, page * PAGE_LIMIT, fetchImpl);
    if (!result.ok) return result;
    if (result.status === 204) return { ok: true, parsed: { recognised: true, columns, rows } };
    const parsed = parsePayfastHistory(result.text);
    if (!parsed.recognised) return { ok: true, parsed: { recognised: false, columns: parsed.columns, rows: [] } };
    if (columns.length === 0) columns = parsed.columns;
    rows.push(...parsed.rows);
    if (parsed.rows.length < PAGE_LIMIT) return { ok: true, parsed: { recognised: true, columns, rows } };
  }
  return { ok: false, reason: "PayFast returned more history than this check reads, so it could not be read completely." };
}

// Looks for one payment reference in the account's history. "not_found"
// is returned only when the whole history for the period was read and
// recognised; any doubt is "unavailable", which callers must treat as
// still uncertain. The period runs to tomorrow, because PayFast dates are
// South African time.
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

// --- Safe diagnostics ---------------------------------------------------------

export interface PayfastLookupDiagnostics {
  mode: "live" | "sandbox";
  apiHost: string;
  merchantIdEnding: string | null;
  passphraseConfigured: boolean;
  timestampFormat: string;
  // PayFast's signed /ping: proves the merchant id, passphrase and signing
  // are accepted on this mode, independently of the history endpoint.
  credentials: { httpStatus: number | null; result: "accepted" | "refused" | "unreachable"; detail: string };
  history: { httpStatus: number | null; result: "readable" | "refused" | "unreachable" | "not_run"; detail: string };
}

export async function pingPayfast(fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<PayfastLookupDiagnostics["credentials"]> {
  if (!payfastConfig.enabled || !payfastConfig.merchantId) return { httpStatus: null, result: "unreachable", detail: "PayFast is not configured on this server." };
  const headers: Record<string, string> = { "merchant-id": payfastConfig.merchantId, version: API_VERSION, timestamp: payfastApiTimestamp() };
  const signature = payfastApiSignature(headers, payfastConfig.passphrase);
  const url = `${API_BASE}/ping${payfastConfig.mode === "sandbox" ? "?testing=true" : ""}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { method: "GET", headers: { ...headers, signature }, signal: controller.signal });
    if (response.status === 200) return { httpStatus: 200, result: "accepted", detail: "PayFast accepted this server's merchant id, passphrase and signature." };
    return { httpStatus: response.status, result: "refused", detail: describeRefusal(response.status, await safeText(response)) };
  } catch (error) {
    return { httpStatus: null, result: "unreachable", detail: error instanceof Error && error.name === "AbortError" ? "PayFast did not answer in time." : "Could not reach PayFast." };
  } finally {
    clearTimeout(timer);
  }
}

function baseDiagnostics(credentials: PayfastLookupDiagnostics["credentials"]): PayfastLookupDiagnostics {
  const id = payfastConfig.merchantId ?? "";
  return {
    mode: payfastConfig.mode === "sandbox" ? "sandbox" : "live",
    apiHost: new URL(API_BASE).host,
    merchantIdEnding: id.length >= 3 ? `...${id.slice(-3)}` : null,
    passphraseConfigured: Boolean(payfastConfig.passphrase),
    timestampFormat: "UTC, YYYY-MM-DDTHH:MM:SS+0000",
    credentials,
    history: { httpStatus: null, result: "not_run", detail: "" },
  };
}

function statusFromReason(reason: string): number | null {
  const match = /HTTP (\d{3})/.exec(reason);
  return match ? Number(match[1]) : null;
}

// --- Verification against the store's own known payments -------------------

export interface LookupEvidence {
  orderNumber: string;
  // The m_payment_id PayFast received for this payment.
  reference: string;
  expected: "paid" | "not_paid";
  // For a paid one: PayFast's own payment id as recorded from its ITN.
  pfPaymentId: string | null;
  at: Date;
}

export interface LookupCheck {
  orderNumber: string;
  reference: string;
  expected: "paid" | "not_paid";
  outcome: "found" | "not_found" | "found_with_different_payment_id";
  passed: boolean;
}

export interface LookupVerificationResult {
  verified: boolean;
  message: string;
  // Column names only (never row data), so staff can see what PayFast sent.
  columns: string[];
  rowCount: number;
  checks: LookupCheck[];
  diagnostics?: PayfastLookupDiagnostics;
}

const EVIDENCE_PER_KIND = 5;
const NOT_PAID_MIN_AGE_MS = 24 * 60 * 60 * 1000;

// Payments this store already knows the answer to, from PayFast's own
// notifications: confirmed paid ones, and ones sent to PayFast that never
// paid (older than a day). The check passes only if PayFast's history
// agrees with every one of them.
export async function loadLookupEvidence(now: Date = new Date()): Promise<LookupEvidence[]> {
  const evidence: LookupEvidence[] = [];
  const paidLegacy = await prisma.order.findMany({
    where: { paymentMethod: PaymentMethod.PAYFAST, paymentStatus: PaymentStatus.PAID, checkoutState: null, payment: { providerReference: { not: null } } },
    select: { orderNumber: true, createdAt: true, payment: { select: { providerReference: true } } },
    orderBy: { createdAt: "desc" },
    take: EVIDENCE_PER_KIND,
  });
  for (const order of paidLegacy) {
    const pf = order.payment?.providerReference ?? null;
    evidence.push({ orderNumber: order.orderNumber, reference: order.orderNumber, expected: "paid", pfPaymentId: pf && /^\d+$/.test(pf) ? pf : null, at: order.createdAt });
  }
  const paidAttempts = await prisma.paymentAttempt.findMany({
    where: { status: PaymentAttemptStatus.COMPLETE, resolvedBy: "PAYFAST_ITN" },
    select: { reference: true, pfPaymentId: true, initiatedAt: true, order: { select: { orderNumber: true } } },
    orderBy: { initiatedAt: "desc" },
    take: EVIDENCE_PER_KIND,
  });
  for (const attempt of paidAttempts) {
    evidence.push({ orderNumber: attempt.order.orderNumber, reference: attempt.reference, expected: "paid", pfPaymentId: attempt.pfPaymentId, at: attempt.initiatedAt });
  }

  const cutoff = new Date(now.getTime() - NOT_PAID_MIN_AGE_MS);
  const unpaidLegacy = await prisma.order.findMany({
    where: { paymentMethod: PaymentMethod.PAYFAST, paymentStatus: { not: PaymentStatus.PAID }, checkoutState: null, createdAt: { lt: cutoff } },
    select: { orderNumber: true, createdAt: true, payment: { select: { providerReference: true } } },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  // Only orders that actually reached PayFast (initiation stores the order
  // number as the provider reference) say anything about the lookup.
  for (const order of unpaidLegacy.filter((o) => o.payment?.providerReference === o.orderNumber).slice(0, EVIDENCE_PER_KIND)) {
    evidence.push({ orderNumber: order.orderNumber, reference: order.orderNumber, expected: "not_paid", pfPaymentId: null, at: order.createdAt });
  }
  const unpaidAttempts = await prisma.paymentAttempt.findMany({
    where: { status: { in: [PaymentAttemptStatus.FAILED, PaymentAttemptStatus.CANCELLED] }, resolvedBy: "PAYFAST_ITN", initiatedAt: { lt: cutoff } },
    select: { reference: true, initiatedAt: true, order: { select: { orderNumber: true } } },
    orderBy: { initiatedAt: "desc" },
    take: EVIDENCE_PER_KIND,
  });
  for (const attempt of unpaidAttempts) {
    evidence.push({ orderNumber: attempt.order.orderNumber, reference: attempt.reference, expected: "not_paid", pfPaymentId: null, at: attempt.initiatedAt });
  }
  return evidence;
}

// The Admin "check PayFast lookup" action. Read-only against PayFast.
// Verified only when PayFast's history, read completely, finds every
// payment the store knows was paid (with the same PayFast payment id) and
// none of the ones it knows were not. That proves the signing, the
// response layout and that the lookup tells paid and unpaid apart, on the
// real account.
export async function verifyPayfastLookup(options: { fetchImpl?: FetchLike; evidence?: LookupEvidence[]; now?: Date } = {}): Promise<LookupVerificationResult> {
  const now = options.now ?? new Date();
  const diagnostics = baseDiagnostics(await pingPayfast(options.fetchImpl));
  const evidence = options.evidence ?? (await loadLookupEvidence(now));
  const paidCount = evidence.filter((e) => e.expected === "paid").length;
  if (paidCount === 0) {
    return { verified: false, message: "There is no PayFast payment confirmed by PayFast's own notification to check the lookup against yet.", columns: [], rowCount: 0, checks: [], diagnostics };
  }
  const earliest = Math.min(...evidence.map((e) => e.at.getTime()));
  const from = new Date(earliest - 24 * 60 * 60 * 1000);
  const to = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const result = await fetchPayfastHistory(from, to, options.fetchImpl);
  if (!result.ok) {
    const unreachable = !result.reason.startsWith("PayFast answered");
    diagnostics.history = { httpStatus: statusFromReason(result.reason), result: unreachable ? "unreachable" : "refused", detail: result.reason };
    const hint =
      diagnostics.credentials.result === "accepted" && diagnostics.history.httpStatus === 403
        ? " PayFast accepted this server's credentials, so the refusal is specific to the transaction history API on this account. Ask PayFast to enable transaction history API access for this merchant (see the runbook)."
        : "";
    return { verified: false, message: `${result.reason}${hint}`, columns: [], rowCount: 0, checks: [], diagnostics };
  }
  diagnostics.history = { httpStatus: 200, result: "readable", detail: `${result.parsed.rows.length} history row(s) read.` };
  const { parsed } = result;
  if (!parsed.recognised) {
    return { verified: false, message: "PayFast answered, but no payment reference column was found in the response.", columns: parsed.columns.slice(0, 40), rowCount: 0, checks: [], diagnostics };
  }

  const checks: LookupCheck[] = evidence.map((e) => {
    const row = parsed.rows.find((r) => r.mPaymentId === e.reference);
    let outcome: LookupCheck["outcome"] = row ? "found" : "not_found";
    if (row && e.pfPaymentId && row.pfPaymentId && row.pfPaymentId !== e.pfPaymentId) outcome = "found_with_different_payment_id";
    const passed = e.expected === "paid" ? outcome === "found" : outcome === "not_found";
    return { orderNumber: e.orderNumber, reference: e.reference, expected: e.expected, outcome, passed };
  });
  const failed = checks.filter((c) => !c.passed);
  const notPaidCount = checks.length - paidCount;
  const base = { columns: parsed.columns.slice(0, 40), rowCount: parsed.rows.length, checks, diagnostics };
  if (failed.length > 0) {
    const list = failed.map((c) => `${c.orderNumber} (expected ${c.expected === "paid" ? "paid" : "not paid"}, PayFast: ${c.outcome.replace(/_/g, " ")})`).join("; ");
    return { ...base, verified: false, message: `PayFast's history does not agree with the store's records for: ${list}. Do not switch on provisional checkout; check these in the PayFast dashboard.` };
  }
  return {
    ...base,
    verified: true,
    message: `PayFast lookup works: all ${paidCount} known paid payment(s) were found with matching PayFast ids, and ${notPaidCount === 0 ? "no known unpaid payment was available to check" : `none of the ${notPaidCount} known unpaid payment(s) were`}. ${parsed.rows.length} history row(s) read.`,
  };
}
