import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { payfastConfig } from "../config/payfast.js";
import {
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

test("verification: signed request with the documented headers; verified only with readable references", async () => {
  await withPayfastConfig(async () => {
    let seen: { url: string; headers: Record<string, string> } | null = null;
    const ok: FetchLike = async (url, init) => {
      seen = { url, headers: init.headers };
      return { status: 200, text: async () => JSON.stringify([{ m_payment_id: "SZ-1-A1", pf_payment_id: "1" }]) };
    };
    const result = await verifyPayfastLookup(60, ok);
    assert.equal(result.verified, true);
    assert.deepEqual(result.columns, ["m_payment_id", "pf_payment_id"]);
    assert.ok(seen);
    const s = seen as { url: string; headers: Record<string, string> };
    assert.match(s.url, /^https:\/\/api\.payfast\.co\.za\/transactions\/history\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}&offset=0&limit=1000&testing=true$/);
    assert.equal(s.headers["merchant-id"], "10000100");
    assert.equal(s.headers.version, "v1");
    assert.match(s.headers.signature ?? "", /^[a-f0-9]{32}$/);
    assert.equal(JSON.stringify(result).includes("unit-test-passphrase"), false);

    const denied: FetchLike = async () => ({ status: 401, text: async () => "Unauthorized" });
    assert.deepEqual(await verifyPayfastLookup(60, denied), { verified: false, message: "PayFast answered with HTTP 401.", columns: [], rowCount: 0 });

    const empty: FetchLike = async () => ({ status: 200, text: async () => "m_payment_id,amount\n" });
    const emptyResult = await verifyPayfastLookup(60, empty);
    assert.equal(emptyResult.verified, false);

    const throws: FetchLike = async () => {
      throw new Error("network down");
    };
    assert.equal((await verifyPayfastLookup(60, throws)).message, "Could not reach PayFast.");
  });
});
