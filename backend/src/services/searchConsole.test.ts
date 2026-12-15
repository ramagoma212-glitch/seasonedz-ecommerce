import test from "node:test";
import assert from "node:assert/strict";
import { readSearch } from "./searchConsole.js";

const dates = ["2026-11-01", "2026-11-30"] as const;
const stats = { clicks: 3, impressions: 30, ctr: 0.1, position: 8 };
const mock = (rows: unknown[], status = 200): typeof fetch => async (url, init) => {
  if (String(url) === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "mock" });
  assert.ok(String(url).includes("sc-domain%3Aseasonedzgroup.co.za/searchAnalytics/query"));
  const request = JSON.parse(String(init?.body));
  assert.equal(request.startDate, dates[0]);
  assert.equal(request.endDate, dates[1]);
  assert.equal(request.dataState, "final");
  return Response.json({ rows: request.dimensions.length
    ? ["bible colouring book", "a@b.co.za", "012-345-6789", "Jane Example", "private medical question", "=formula", "bible colouring book john", "<script>"].map(key => ({ ...stats, clicks: 1, keys: [key] }))
    : rows }, { status });
};

test("totals are independent of displayed queries and private strings are omitted", async () => {
  const report = await readSearch(...dates, mock([stats]), "mock");
  assert.ok("totals" in report);
  assert.deepEqual(report.totals, stats);
  assert.deepEqual(report.queries, [{ query: "bible colouring book", ...stats, clicks: 1 }]);
  assert.ok(!JSON.stringify(report).includes("mock"));
});
test("missing, malformed and refused reports are never fake zeroes", async () => {
  assert.equal((await readSearch(...dates, mock([]), "mock")).status, "empty");
  await assert.rejects(readSearch(...dates, mock([{}]), "mock"));
  await assert.rejects(readSearch(...dates, mock([], 403), "mock"));
});
