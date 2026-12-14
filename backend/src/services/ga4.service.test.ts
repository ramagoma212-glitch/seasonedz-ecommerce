import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { buildServiceAccountJwt, clearGa4Cache, describeGa4Connection, getGa4Snapshot, parseBatchResponse, readGa4Config } from "./ga4.service.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const keyJson = JSON.stringify({ type: "service_account", client_email: "reporting@test-project.iam.gserviceaccount.com", private_key: privateKey });
const env = { GA4_PROPERTY_ID: "123456789", GA4_SERVICE_ACCOUNT_JSON: keyJson } as NodeJS.ProcessEnv;
const current = { from: "2026-12-01", to: "2026-12-14" };
const previous = { from: "2026-11-17", to: "2026-11-30" };

beforeEach(() => clearGa4Cache());

const batch = {
  reports: [
    { rows: [
      { dimensionValues: [{ value: "current" }], metricValues: [{ value: "120" }, { value: "90" }, { value: "150" }] },
      { dimensionValues: [{ value: "previous" }], metricValues: [{ value: "100" }, { value: "80" }, { value: "130" }] },
    ] },
    { rows: [{ dimensionValues: [{ value: "view_item" }], metricValues: [{ value: "60" }] }, { dimensionValues: [{ value: "add_to_cart" }], metricValues: [{ value: "12" }] }] },
    { rows: [
      { dimensionValues: [{ value: "l.instagram.com" }, { value: "referral" }, { value: "(referral)" }], metricValues: [{ value: "40" }, { value: "35" }] },
      { dimensionValues: [{ value: "facebook" }, { value: "social" }, { value: "Holiday_Books" }], metricValues: [{ value: "20" }, { value: "18" }] },
      { dimensionValues: [{ value: "(direct)" }, { value: "(none)" }, { value: "(direct)" }], metricValues: [{ value: "50" }, { value: "45" }] },
    ] },
    { rows: [{ dimensionValues: [{ value: "abc-colouring-book" }, { value: "ABC Colouring Book" }], metricValues: [{ value: "30" }, { value: "6" }, { value: "2" }] }, { dimensionValues: [{ value: "(not set)" }, { value: "(not set)" }], metricValues: [{ value: "5" }, { value: "0" }, { value: "0" }] }] },
  ],
};

test("configuration: not connected, half connected and bad keys are reported plainly", () => {
  assert.equal(readGa4Config({} as NodeJS.ProcessEnv).problem, null);
  assert.match(readGa4Config({ GA4_PROPERTY_ID: "G-ABC123" } as NodeJS.ProcessEnv).problem ?? "", /numeric/);
  assert.match(readGa4Config({ GA4_PROPERTY_ID: "123456" } as NodeJS.ProcessEnv).problem ?? "", /not set/);
  assert.match(readGa4Config({ GA4_PROPERTY_ID: "123456", GA4_SERVICE_ACCOUNT_JSON: "{not json" } as NodeJS.ProcessEnv).problem ?? "", /could not be read/);
  assert.equal(readGa4Config({ GA4_PROPERTY_ID: "123456", GA4_SERVICE_ACCOUNT_JSON: Buffer.from(keyJson).toString("base64") } as NodeJS.ProcessEnv).account?.clientEmail, "reporting@test-project.iam.gserviceaccount.com");
  const view = describeGa4Connection(env);
  assert.equal(view.configured, true);
  assert.ok(!JSON.stringify(view).includes("PRIVATE KEY"), "the key is never returned");
});

test("the service account token request is a correctly signed RS256 JWT", () => {
  const jwt = buildServiceAccountJwt({ clientEmail: "a@b.iam.gserviceaccount.com", privateKey }, new Date("2026-12-14T10:00:00.000Z"));
  const [h, c, sig] = jwt.split(".");
  const claims = JSON.parse(Buffer.from(c!, "base64url").toString());
  assert.equal(claims.scope, "https://www.googleapis.com/auth/analytics.readonly");
  assert.equal(claims.exp - claims.iat, 3600);
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${h}.${c}`);
  assert.ok(verifier.verify(publicKey, Buffer.from(sig!, "base64url")));
});

test("not configured: no network call at all", async () => {
  let calls = 0;
  const snap = await getGa4Snapshot(current, previous, { env: {} as NodeJS.ProcessEnv, fetchImpl: async () => { calls += 1; throw new Error("no"); } });
  assert.equal(snap.status, "not_configured");
  assert.equal(calls, 0);
});

test("a successful batch report is parsed, cached and classified", async () => {
  const seen: { url: string; body: string; auth?: string }[] = [];
  const fetchImpl = async (url: string, init: { body: string; headers: Record<string, string> }) => {
    seen.push({ url, body: init.body, auth: init.headers.Authorization });
    if (url.includes("oauth2")) return { ok: true, status: 200, json: async () => ({ access_token: "tok", expires_in: 3600 }) };
    return { ok: true, status: 200, json: async () => batch };
  };
  const snap = await getGa4Snapshot(current, previous, { env, fetchImpl });
  assert.equal(snap.status, "ok");
  assert.deepEqual(snap.totals, { users: 120, newUsers: 90, sessions: 150 });
  assert.deepEqual(snap.previousTotals, { users: 100, newUsers: 80, sessions: 130 });
  assert.equal(snap.eventUsers?.view_item, 60);
  assert.equal(snap.eventUsers?.begin_checkout, 0);
  assert.deepEqual(snap.channels.map((c) => [c.channel, c.campaign]), [["INSTAGRAM", ""], ["FACEBOOK", "holiday_books"], ["DIRECT", ""]]);
  assert.deepEqual(snap.items, [{ itemId: "abc-colouring-book", itemName: "ABC Colouring Book", views: 30, addsToCart: 6, purchases: 2 }]);
  assert.ok(seen[1]!.url.endsWith("/properties/123456789:batchRunReports"));
  assert.equal(seen[1]!.auth, "Bearer tok");
  assert.equal(JSON.parse(seen[1]!.body).requests[0].dateRanges[1].startDate, "2026-11-17");
  await getGa4Snapshot(current, previous, { env, fetchImpl });
  assert.equal(seen.length, 2, "the second call is served from the cache");
});

test("Google refusals become plain reasons, never thrown, never leaking the key", async () => {
  const refuse = (status: number) => async (url: string) =>
    url.includes("oauth2") ? { ok: true, status: 200, json: async () => ({ access_token: "tok" }) } : { ok: false, status, json: async () => ({ error: { message: "nope" } }) };
  let snap = await getGa4Snapshot(current, previous, { env, fetchImpl: refuse(403) });
  assert.equal(snap.status, "unavailable");
  assert.match(snap.reason ?? "", /Viewer/);
  clearGa4Cache();
  snap = await getGa4Snapshot(current, previous, { env, fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) }) });
  assert.match(snap.reason ?? "", /service account key/);
  clearGa4Cache();
  snap = await getGa4Snapshot(current, previous, { env, fetchImpl: async () => { throw new Error(privateKey); } });
  assert.equal(snap.reason, "Google Analytics could not be reached just now.");
  assert.ok(!JSON.stringify(snap).includes("PRIVATE KEY"));
});

test("an empty GA4 property parses to zeros, not errors", () => {
  const parsed = parseBatchResponse({ reports: [{}, {}, {}, {}] });
  assert.deepEqual(parsed.totals, { users: 0, newUsers: 0, sessions: 0 });
  assert.deepEqual(parsed.channels, []);
});
