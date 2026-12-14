import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { payfastConfig } from "../config/payfast.js";
import {
  describeRefusal,
  fetchPayfastHistory,
  lookupPaymentByReference,
  parsePayfastHistory,
  payfastApiSignature,
  payfastApiTimestamp,
  verifyPayfastLookup,
  type FetchLike,
} from "./payfastLookup.service.js";

const md5 = (s: string) => createHash("md5").update(s).digest("hex");

test("timestamp uses PayFast's documented UTC format", () => {
  assert.equal(payfastApiTimestamp(new Date("2026-12-14T10:00:00.123Z")), "2026-12-14T10:00:00+0000");
});

test("signature: keys sorted, passphrase included, values PHP-urlencoded", () => {
  const values = { version: "v1", "merchant-id": "10000100", timestamp: "2026-12-14T10:00:00+0000" };
  const expected = md5("merchant-id=10000100&passphrase=a+b&timestamp=2026-12-14T10%3A00%3A00%2B0000&version=v1");
  assert.equal(payfastApiSignature(values, "a b"), expected);
  assert.equal(payfastApiSignature(values, undefined), md5("merchant-id=10000100&timestamp=2026-12-14T10%3A00%3A00%2B0000&version=v1"));
});

test("history parsing: JSON array, wrapped JSON, CSV with quotes", () => {
  const json = parsePayfastHistory(JSON.stringify([{ m_payment_id: "SZ-1-A1", pf_payment_id: "123", amount_gross: "100.00", status: "COMPLETE" }]));
  assert.equal(json.recognised, true);
  assert.deepEqual(json.rows[0], { mPaymentId: "SZ-1-A1", pfPaymentId: "123", amountGross: "100.00", status: "COMPLETE" });

  const wrapped = parsePayfastHistory(JSON.stringify({ data: { response: [{ "M Payment ID": "SZ-2-A1", Gross: "5" }] } }));
  assert.equal(wrapped.recognised, true);
  assert.equal(wrapped.rows[0]?.mPaymentId, "SZ-2-A1");
  assert.equal(wrapped.rows[0]?.amountGross, "5");

  const csv = parsePayfastHistory('Date,"Name, full",M Payment ID,PF Payment ID,Gross\r\n2026-12-14,"Doe, J",SZ-3-A2,999,"1,250.00"\n');
  assert.equal(csv.recognised, true);
  assert.deepEqual(csv.rows[0], { mPaymentId: "SZ-3-A2", pfPaymentId: "999", amountGross: "1,250.00", status: null });

  const csvInJson = parsePayfastHistory(JSON.stringify({ response: "m_payment_id,amount\nSZ-4-A1,10" }));
  assert.equal(csvInJson.rows[0]?.mPaymentId, "SZ-4-A1");
});

test("history parsing: anything without a payment reference column is not recognised", () => {
  assert.equal(parsePayfastHistory("").recognised, false);
  assert.equal(parsePayfastHistory('{"error":"Unauthorized"}').recognised, false);
  assert.equal(parsePayfastHistory("date,amount\n2026-12-14,10").recognised, false);
});

test("lookups never run outside the production server", async () => {
  let called = false;
  const fetchImpl: FetchLike = async () => {
    called = true;
    return { status: 200, text: async () => "[]" };
  };
  const outcome = await lookupPaymentByReference("SZ-1-A1", new Date(), fetchImpl);
  assert.equal(outcome.kind, "unavailable");
  assert.equal(called, false);
});

async function withPayfastConfig<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { ...payfastConfig };
  Object.assign(payfastConfig, { enabled: true, merchantId: "10000100", passphrase: "unit-test-passphrase", mode: "sandbox" });
  try {
    return await fn();
  } finally {
    Object.assign(payfastConfig, saved);
  }
}

// The real layout, as PayFast returned it for its public SDK test merchant.
const CSV_HEADER = 'Date,Type,Sign,Party,Name,Description,Currency,"Funding Type",Gross,Fee,Net,Balance,"M Payment ID","PF Payment ID","custom str1"';
const csvRow = (m: string, pf: string, gross = "100.00") => `"2026-09-10 12:00:00",FUNDS_RECEIVED,CREDIT,"Buyer","Order",,ZAR,CC,${gross},-3.00,97.00,,${m},${pf},`;

test("the real PayFast CSV layout is recognised", () => {
  const parsed = parsePayfastHistory(`${CSV_HEADER}\n${csvRow("SG-2026-WS9S", "2550001")}\n"2026-12-05 13:39:27",FUNDS_RECEIVED,CREDIT,"Test User 01","Test adhoc",,ZAR,CC,5.00,-2.52,2.48,,,3605867,`);
  assert.equal(parsed.recognised, true);
  assert.deepEqual(parsed.rows[0], { mPaymentId: "SG-2026-WS9S", pfPaymentId: "2550001", amountGross: "100.00", status: "FUNDS_RECEIVED" });
  assert.deepEqual(parsed.rows[1], { mPaymentId: null, pfPaymentId: "3605867", amountGross: "5.00", status: "FUNDS_RECEIVED" });
});

type Seen = { url: string; headers: Record<string, string> };
const evidence = [
  { orderNumber: "SG-2026-WS9S", reference: "SG-2026-WS9S", expected: "paid" as const, pfPaymentId: "2550001", at: new Date("2026-09-10T10:00:00Z") },
  { orderNumber: "SG-2026-8Q37", reference: "SG-2026-8Q37", expected: "not_paid" as const, pfPaymentId: null, at: new Date("2026-09-10T09:00:00Z") },
];
const now = new Date("2026-12-14T12:00:00Z");

// History pages are served in order; /ping answers separately (accepted
// unless told otherwise), as PayFast does.
function fakePayfast(pages: Array<{ status: number; body?: string }>, seen: Seen[] = [], ping: { status: number; body?: string } = { status: 200, body: '"PayFast API"' }): FetchLike {
  let i = 0;
  return async (url, init) => {
    if (url.includes("/ping")) return { status: ping.status, text: async () => ping.body ?? "" };
    seen.push({ url, headers: init.headers });
    const page = pages[Math.min(i++, pages.length - 1)]!;
    return { status: page.status, text: async () => page.body ?? "" };
  };
}

const GATEWAY_403 = '<!doctype html><meta charset="utf-8"><title>403</title>403 Forbidden';
const AUTH_401 = '{"code":401,"status":"failed","data":{"response":"Merchant authorization failed.","message":false}}';

test("refusals are described safely, using PayFast's own short error text", () => {
  assert.equal(describeRefusal(401, AUTH_401), "PayFast answered with HTTP 401: Merchant authorization failed.");
  assert.equal(describeRefusal(403, GATEWAY_403), "PayFast answered with HTTP 403: its gateway refused the transaction history request before checking the merchant's credentials.");
  assert.equal(describeRefusal(500, "Internal error"), "PayFast answered with HTTP 500.");
  assert.equal(describeRefusal(401, "{not json"), "PayFast answered with HTTP 401.");
});

test("diagnostics: credentials accepted but history blocked points at PayFast account access, and never exposes secrets", async () => {
  await withPayfastConfig(async () => {
    const result = await verifyPayfastLookup({ fetchImpl: fakePayfast([{ status: 403, body: GATEWAY_403 }]), evidence, now });
    assert.equal(result.verified, false);
    assert.match(result.message, /gateway refused/);
    assert.match(result.message, /Ask PayFast to enable transaction history API access/);
    const d = result.diagnostics!;
    assert.deepEqual([d.mode, d.apiHost, d.merchantIdEnding, d.passphraseConfigured], ["sandbox", "api.payfast.co.za", "...100", true]);
    assert.deepEqual([d.credentials.result, d.credentials.httpStatus], ["accepted", 200]);
    assert.deepEqual([d.history.result, d.history.httpStatus], ["refused", 403]);
    const text = JSON.stringify(result);
    assert.equal(text.includes("unit-test-passphrase"), false);
    assert.equal(text.includes("10000100"), false, "the full merchant id is never shown");

    const badCreds = await verifyPayfastLookup({ fetchImpl: fakePayfast([{ status: 401, body: AUTH_401 }], [], { status: 401, body: AUTH_401 }), evidence, now });
    assert.deepEqual([badCreds.diagnostics!.credentials.result, badCreds.diagnostics!.credentials.detail], ["refused", "PayFast answered with HTTP 401: Merchant authorization failed."]);
    assert.doesNotMatch(badCreds.message, /Ask PayFast to enable/);
  });
});


test("verification passes only when PayFast agrees with every known paid and unpaid payment", async () => {
  await withPayfastConfig(async () => {
    const seen: Seen[] = [];
    const result = await verifyPayfastLookup({ fetchImpl: fakePayfast([{ status: 200, body: `${CSV_HEADER}\n${csvRow("SG-2026-WS9S", "2550001")}` }], seen), evidence, now });
    assert.equal(result.verified, true, result.message);
    assert.equal(result.diagnostics?.history.result, "readable");
    assert.deepEqual(result.checks.map((c) => [c.orderNumber, c.outcome, c.passed]), [["SG-2026-WS9S", "found", true], ["SG-2026-8Q37", "not_found", true]]);
    assert.match(seen[0]!.url, /^https:\/\/api\.payfast\.co\.za\/transactions\/history\?from=2026-09-09&to=2026-12-15&offset=0&limit=1000&testing=true$/);
    assert.equal(seen[0]!.headers["merchant-id"], "10000100");
    assert.equal(seen[0]!.headers.version, "v1");
    assert.match(seen[0]!.headers.signature ?? "", /^[a-f0-9]{32}$/);
    assert.equal(JSON.stringify(result).includes("unit-test-passphrase"), false);

    const unpaidFound = await verifyPayfastLookup({ fetchImpl: fakePayfast([{ status: 200, body: `${CSV_HEADER}\n${csvRow("SG-2026-WS9S", "2550001")}\n${csvRow("SG-2026-8Q37", "2550002")}` }]), evidence, now });
    assert.equal(unpaidFound.verified, false);
    assert.match(unpaidFound.message, /SG-2026-8Q37 \(expected not paid, PayFast: found\)/);

    const wrongId = await verifyPayfastLookup({ fetchImpl: fakePayfast([{ status: 200, body: `${CSV_HEADER}\n${csvRow("SG-2026-WS9S", "999")}` }]), evidence, now });
    assert.equal(wrongId.verified, false);
    assert.equal(wrongId.checks[0]!.outcome, "found_with_different_payment_id");

    const empty = await verifyPayfastLookup({ fetchImpl: fakePayfast([{ status: 204 }]), evidence, now });
    assert.equal(empty.verified, false, "an empty history cannot confirm a known payment");

    const denied = await verifyPayfastLookup({ fetchImpl: fakePayfast([{ status: 401, body: "Unauthorized" }]), evidence, now });
    assert.deepEqual([denied.verified, denied.message], [false, "PayFast answered with HTTP 401."]);

    const noPaid = await verifyPayfastLookup({ fetchImpl: fakePayfast([{ status: 204 }]), evidence: [evidence[1]!], now });
    assert.equal(noPaid.verified, false);

    const throws: FetchLike = async () => {
      throw new Error("network down");
    };
    assert.equal((await verifyPayfastLookup({ fetchImpl: throws, evidence, now })).message, "Could not reach PayFast.");
  });
});

test("history is read page by page, and an unreadable remainder is a failure, not a partial answer", async () => {
  await withPayfastConfig(async () => {
    const full = `${CSV_HEADER}\n${Array.from({ length: 1000 }, (_, i) => csvRow(`SG-X-${i}`, String(i))).join("\n")}`;
    const seen: Seen[] = [];
    const twoPages = await fetchPayfastHistory(new Date("2026-09-01"), new Date("2026-12-15"), fakePayfast([{ status: 200, body: full }, { status: 200, body: `${CSV_HEADER}\n${csvRow("SG-LAST", "7")}` }], seen));
    assert.equal(twoPages.ok, true);
    assert.equal(twoPages.ok && twoPages.parsed.rows.length, 1001);
    assert.match(seen[1]!.url, /offset=1000&limit=1000/);

    const endsEmpty = await fetchPayfastHistory(new Date("2026-09-01"), new Date("2026-12-15"), fakePayfast([{ status: 200, body: full }, { status: 204 }]));
    assert.equal(endsEmpty.ok && endsEmpty.parsed.rows.length, 1000);

    const failsLater = await fetchPayfastHistory(new Date("2026-09-01"), new Date("2026-12-15"), fakePayfast([{ status: 200, body: full }, { status: 500 }]));
    assert.equal(failsLater.ok, false);

    const tooMuch = await fetchPayfastHistory(new Date("2026-09-01"), new Date("2026-12-15"), fakePayfast([{ status: 200, body: full }]));
    assert.equal(tooMuch.ok, false);

    const none = await fetchPayfastHistory(new Date("2026-09-01"), new Date("2026-12-15"), fakePayfast([{ status: 204 }]));
    assert.deepEqual(none, { ok: true, parsed: { recognised: true, columns: [], rows: [] } });
  });
});
