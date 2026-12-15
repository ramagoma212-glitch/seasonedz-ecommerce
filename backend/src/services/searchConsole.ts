import { buildServiceAccountJwt, readGa4Config } from "./ga4.service.js";

const site = "sc-domain:seasonedzgroup.co.za";
const endpoint = "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site) + "/searchAnalytics/query";
const scope = "https://www.googleapis.com/auth/webmasters.readonly";
type Row = { clicks: number; impressions: number; ctr: number; position: number; keys?: string[] };
function metrics(row: Row) {
  const { clicks, impressions, ctr, position } = row;
  if (![clicks, impressions, ctr, position].every(Number.isFinite) || clicks < 0 || impressions < 0 || ctr < 0 || ctr > 1 || position < 0) throw Error();
  return { clicks, impressions, ctr, position };
}

// Only publish reviewed commercial phrases. No arbitrary search text reaches reports or agents.
const phrases = new Set([
  "seasonedz group", "bible colouring book", "bible colouring books", "christmas colouring book",
  "acrylic markers", "colouring books for adults", "adult colouring books", "alphabet tracing",
  "colouring books for kids", "mindfulness colouring book", "colouring book bundles"
]);

export async function readSearch(from: string, to: string, request: typeof fetch, jwt: string) {
  const signal = AbortSignal.timeout(5500);
  const token = await request("https://oauth2.googleapis.com/token", {
    method: "POST", redirect: "error", signal,
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt })
  });
  if (!token.ok) throw Error();
  const auth = await token.json() as { access_token?: string };
  if (!auth.access_token || typeof auth.access_token !== "string") throw Error();
  async function query(dimensions: string[]) {
    const response = await request(endpoint, {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: "Bearer " + auth.access_token, "Content-Type": "application/json" },
      body: JSON.stringify({ startDate: from, endDate: to, type: "web", dataState: "final", dimensions, rowLimit: dimensions.length ? 50 : 1 })
    });
    if (!response.ok) throw Error();
    const data = await response.json() as { rows?: Row[]; responseAggregationType?: string };
    if (!Array.isArray(data.rows) && !(data.rows === undefined && data.responseAggregationType)) throw Error();
    return data.rows ?? [];
  }
  // Google withholds some queries. Fetch independent totals and never sum the query table.
  const [totals, rows] = await Promise.all([query([]), query(["query"])]);
  const context = { site, from, to, fetchedAt: new Date().toISOString() };
  if (!totals[0]) return { ...context, status: "empty" };
  const queries = rows.flatMap(row => {
    const term = row.keys?.[0];
    if (typeof term !== "string" || !phrases.has(term)) return [];
    return [{ query: term, ...metrics(row) }];
  }).slice(0, 10);
  return { ...context, status: "ok", totals: metrics(totals[0]), queries };
}

const cache = new Map<string, { until: number; value: ReturnType<typeof readSearch> }>();
export async function getSearchConsole(from: string, to: string) {
  if (process.env.GSC_ENABLED !== "true") return { status: "disabled" };
  try {
    const { account } = readGa4Config();
    if (!account) return { status: "unavailable" };
    const key = JSON.stringify([account.clientEmail, from, to]);
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return await hit.value;
    const value = readSearch(from, to, fetch, buildServiceAccountJwt(account, new Date(), scope));
    if (cache.size >= 32) cache.clear();
    cache.set(key, { until: Date.now() + 3600000, value });
    try {
      return await value;
    } catch {
      if (cache.get(key)?.value === value) cache.delete(key);
      return { status: "unavailable" };
    }
  } catch {
    return { status: "unavailable" };
  }
}
