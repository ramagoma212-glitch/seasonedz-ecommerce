// Milestone 208: read-only Google Analytics 4 reporting through the free
// GA4 Data API, using a service account with Viewer access to the
// property (setup: backend/ANALYTICS_M208.md). Nothing here ever writes to
// GA4 or changes what the website sends to it; consent controls on the
// website are untouched.
//
// Never throws to a caller: when GA4 is not configured or Google cannot
// answer, the snapshot says so and every database figure keeps working.
// The service account key and access tokens are never logged or returned.

import { createSign } from "node:crypto";
import { classifyChannel, type Channel } from "./attribution.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DATA_API = "https://analyticsdata.googleapis.com/v1beta";
const SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const TIMEOUT_MS = 10_000;
const CACHE_OK_MS = 60 * 60 * 1000;
const CACHE_FAIL_MS = 5 * 60 * 1000;

export const TRACKED_EVENTS = ["view_item", "add_to_cart", "begin_checkout", "purchase"] as const;
type TrackedEvent = (typeof TRACKED_EVENTS)[number];

export type Ga4Status = "not_configured" | "ok" | "unavailable";

export interface Ga4Totals {
  users: number;
  newUsers: number;
  sessions: number;
}

export interface Ga4Snapshot {
  status: Ga4Status;
  reason: string | null;
  fetchedAt: string | null;
  totals: Ga4Totals | null;
  previousTotals: Ga4Totals | null;
  // Visitors (GA4 total users) who did each event in the period.
  eventUsers: Record<TrackedEvent, number> | null;
  channels: { source: string; medium: string; campaign: string; channel: Channel; sessions: number; users: number }[];
  items: { itemId: string; itemName: string; views: number; addsToCart: number; purchases: number }[];
}

interface ServiceAccount {
  clientEmail: string;
  privateKey: string;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface Ga4Config {
  propertyId: string | null;
  account: ServiceAccount | null;
  problem: string | null;
}

export function readGa4Config(env: NodeJS.ProcessEnv = process.env): Ga4Config {
  const propertyId = (env.GA4_PROPERTY_ID ?? "").trim();
  const rawKey = (env.GA4_SERVICE_ACCOUNT_JSON ?? "").trim();
  if (!propertyId && !rawKey) return { propertyId: null, account: null, problem: null };
  if (!/^\d{5,15}$/.test(propertyId)) return { propertyId: null, account: null, problem: "GA4_PROPERTY_ID must be the numeric GA4 Property ID (not the G-... Measurement ID)." };
  if (!rawKey) return { propertyId, account: null, problem: "GA4_SERVICE_ACCOUNT_JSON is not set." };
  try {
    const text = rawKey.startsWith("{") ? rawKey : Buffer.from(rawKey, "base64").toString("utf8");
    const parsed = JSON.parse(text) as { client_email?: unknown; private_key?: unknown };
    if (typeof parsed.client_email !== "string" || typeof parsed.private_key !== "string" || !parsed.private_key.includes("PRIVATE KEY")) {
      return { propertyId, account: null, problem: "GA4_SERVICE_ACCOUNT_JSON is not a service account key file." };
    }
    return { propertyId, account: { clientEmail: parsed.client_email, privateKey: parsed.private_key.replace(/\\n/g, "\n") }, problem: null };
  } catch {
    return { propertyId, account: null, problem: "GA4_SERVICE_ACCOUNT_JSON could not be read. Paste the whole JSON key file." };
  }
}

const base64url = (input: Buffer | string) => Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

export function buildServiceAccountJwt(account: ServiceAccount, now: Date = new Date(), scope: typeof SCOPE | "https://www.googleapis.com/auth/webmasters.readonly" = SCOPE): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({ iss: account.clientEmail, scope, aud: TOKEN_URL, iat, exp: iat + 3600 }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${base64url(signer.sign(account.privateKey))}`;
}

let cachedToken: { token: string; expiresAt: number; email: string } | null = null;

async function accessToken(account: ServiceAccount, fetchImpl: FetchLike, now: Date): Promise<string> {
  if (cachedToken && cachedToken.email === account.clientEmail && cachedToken.expiresAt > now.getTime() + 60_000) return cachedToken.token;
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: buildServiceAccountJwt(account, now) }).toString();
  const response = await fetchImpl(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const data = (await response.json().catch(() => ({}))) as { access_token?: unknown; expires_in?: unknown };
  if (!response.ok || typeof data.access_token !== "string") throw new Ga4Error("Google did not accept the service account key. Create a new JSON key and paste it into GA4_SERVICE_ACCOUNT_JSON.");
  cachedToken = { token: data.access_token, expiresAt: now.getTime() + (Number(data.expires_in) || 3600) * 1000, email: account.clientEmail };
  return data.access_token;
}

class Ga4Error extends Error {}

function describeApiFailure(status: number, data: unknown): string {
  const message = (data as { error?: { message?: unknown } })?.error?.message;
  if (status === 403) return "Google refused access. In GA4, add the service account's email under Admin > Property access management with the Viewer role.";
  if (status === 404) return "Google could not find that GA4 property. Check GA4_PROPERTY_ID (GA4 Admin > Property details).";
  if (status === 429) return "Google's GA4 reporting limit was reached for now. It will work again later.";
  return typeof message === "string" && message.length < 300 ? `Google answered: ${message}` : `Google answered with HTTP ${status}.`;
}

interface ReportRow {
  dimensionValues?: { value?: string }[];
  metricValues?: { value?: string }[];
}

const metric = (row: ReportRow, i: number) => Number(row.metricValues?.[i]?.value ?? 0) || 0;
const dimension = (row: ReportRow, i: number) => row.dimensionValues?.[i]?.value ?? "";

export interface Ga4Range {
  from: string;
  to: string;
}

export function buildBatchRequest(current: Ga4Range, previous: Ga4Range) {
  const dateRanges = [{ startDate: current.from, endDate: current.to }];
  return {
    requests: [
      {
        dateRanges: [
          { startDate: current.from, endDate: current.to, name: "current" },
          { startDate: previous.from, endDate: previous.to, name: "previous" },
        ],
        metrics: [{ name: "totalUsers" }, { name: "newUsers" }, { name: "sessions" }],
      },
      {
        dateRanges,
        dimensions: [{ name: "eventName" }],
        metrics: [{ name: "totalUsers" }],
        dimensionFilter: { filter: { fieldName: "eventName", inListFilter: { values: [...TRACKED_EVENTS] } } },
      },
      {
        dateRanges,
        dimensions: [{ name: "sessionSource" }, { name: "sessionMedium" }, { name: "sessionCampaignName" }],
        metrics: [{ name: "sessions" }, { name: "totalUsers" }],
        limit: 250,
      },
      {
        dateRanges,
        dimensions: [{ name: "itemId" }, { name: "itemName" }],
        metrics: [{ name: "itemsViewed" }, { name: "itemsAddedToCart" }, { name: "itemsPurchased" }],
        limit: 500,
      },
    ],
  };
}

export function parseBatchResponse(data: unknown): Omit<Ga4Snapshot, "status" | "reason" | "fetchedAt"> {
  const reports = ((data as { reports?: { rows?: ReportRow[] }[] })?.reports ?? []).map((r) => r.rows ?? []);
  const [totalsRows = [], eventRows = [], channelRows = [], itemRows = []] = reports;

  // With two named date ranges, GA4 adds a "dateRange" dimension.
  const totalsFor = (name: string): Ga4Totals => {
    const row = totalsRows.find((r) => dimension(r, 0) === name);
    return row ? { users: metric(row, 0), newUsers: metric(row, 1), sessions: metric(row, 2) } : { users: 0, newUsers: 0, sessions: 0 };
  };
  const eventUsers = Object.fromEntries(TRACKED_EVENTS.map((e) => [e, 0])) as Record<TrackedEvent, number>;
  for (const row of eventRows) {
    const name = dimension(row, 0) as TrackedEvent;
    if (name in eventUsers) eventUsers[name] = metric(row, 0);
  }
  return {
    totals: totalsFor("current"),
    previousTotals: totalsFor("previous"),
    eventUsers,
    channels: channelRows.map((row) => {
      const source = dimension(row, 0);
      const medium = dimension(row, 1);
      const campaign = dimension(row, 2);
      return {
        source,
        medium,
        campaign: campaign === "(not set)" || campaign === "(direct)" || campaign === "(organic)" || campaign === "(referral)" ? "" : campaign.toLowerCase(),
        channel: classifyChannel({ source, medium }),
        sessions: metric(row, 0),
        users: metric(row, 1),
      };
    }),
    items: itemRows
      .filter((row) => dimension(row, 0) && dimension(row, 0) !== "(not set)")
      .map((row) => ({ itemId: dimension(row, 0), itemName: dimension(row, 1), views: metric(row, 0), addsToCart: metric(row, 1), purchases: metric(row, 2) })),
  };
}

const EMPTY: Omit<Ga4Snapshot, "status" | "reason"> = { fetchedAt: null, totals: null, previousTotals: null, eventUsers: null, channels: [], items: [] };
const cache = new Map<string, { expiresAt: number; snapshot: Ga4Snapshot }>();

export function clearGa4Cache(): void {
  cache.clear();
  cachedToken = null;
}

export async function getGa4Snapshot(
  current: Ga4Range,
  previous: Ga4Range,
  options: { fetchImpl?: FetchLike; env?: NodeJS.ProcessEnv; now?: Date } = {}
): Promise<Ga4Snapshot> {
  const config = readGa4Config(options.env);
  if (!config.propertyId && !config.account && !config.problem) return { status: "not_configured", reason: "Google Analytics is not connected yet.", ...EMPTY };
  if (config.problem || !config.account || !config.propertyId) return { status: "unavailable", reason: config.problem ?? "Google Analytics is not fully configured.", ...EMPTY };

  const now = options.now ?? new Date();
  const key = `${config.propertyId}|${current.from}|${current.to}|${previous.from}|${previous.to}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now.getTime()) return hit.snapshot;

  const fetchImpl = options.fetchImpl ?? (fetch as unknown as FetchLike);
  let snapshot: Ga4Snapshot;
  try {
    const token = await accessToken(config.account, fetchImpl, now);
    const response = await fetchImpl(`${DATA_API}/properties/${config.propertyId}:batchRunReports`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildBatchRequest(current, previous)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Ga4Error(describeApiFailure(response.status, data));
    snapshot = { status: "ok", reason: null, fetchedAt: now.toISOString(), ...parseBatchResponse(data) };
  } catch (error) {
    const reason = error instanceof Ga4Error ? error.message : "Google Analytics could not be reached just now.";
    snapshot = { status: "unavailable", reason, ...EMPTY };
  }
  cache.set(key, { expiresAt: now.getTime() + (snapshot.status === "ok" ? CACHE_OK_MS : CACHE_FAIL_MS), snapshot });
  return snapshot;
}

// For Admin: is GA4 connected? No secrets, only the account's email.
export function describeGa4Connection(env: NodeJS.ProcessEnv = process.env): { configured: boolean; propertyId: string | null; serviceAccountEmail: string | null; problem: string | null } {
  const config = readGa4Config(env);
  return {
    configured: Boolean(config.propertyId && config.account),
    propertyId: config.propertyId,
    serviceAccountEmail: config.account?.clientEmail ?? null,
    problem: config.problem,
  };
}
