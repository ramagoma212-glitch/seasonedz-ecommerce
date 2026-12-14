import { test } from "node:test";
import assert from "node:assert/strict";
import { validateMarketingSpend, MarketingSpendError } from "./marketingSpend.service.js";

const now = new Date("2026-12-20T10:00:00.000Z");

test("advertising spend entries are validated", () => {
  const ok = validateMarketingSpend({ spendDate: "2026-12-18", platform: "FACEBOOK", campaign: " Holiday_Books ", amount: "150,50", notes: " boosted post " }, now);
  assert.equal(ok.spendDate.toISOString(), "2026-12-18T00:00:00.000Z");
  assert.equal(ok.campaign, "holiday_books");
  assert.equal(ok.amount.toString(), "150.5");
  assert.equal(ok.notes, "boosted post");
  assert.equal(validateMarketingSpend({ spendDate: "2026-12-18", platform: "OTHER", amount: 10 }, now).campaign, null);
  for (const bad of [
    { spendDate: "2026-12-31", platform: "FACEBOOK", amount: 10 },
    { spendDate: "18/12/2026", platform: "FACEBOOK", amount: 10 },
    { spendDate: "2026-12-18", platform: "MYSPACE", amount: 10 },
    { spendDate: "2026-12-18", platform: "FACEBOOK", amount: 0 },
    { spendDate: "2026-12-18", platform: "FACEBOOK", amount: "10.001" },
    { spendDate: "2026-12-18", platform: "FACEBOOK", amount: 10, notes: "x".repeat(501) },
  ]) {
    assert.throws(() => validateMarketingSpend(bad, now), MarketingSpendError, JSON.stringify(bad));
  }
});
