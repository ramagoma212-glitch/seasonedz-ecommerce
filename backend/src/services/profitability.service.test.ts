// Milestone 206.7: pure profit and cost rules (no database).
import { test } from "node:test";
import assert from "node:assert/strict";
import { bundlePartsCost, computeOrderProfit, estimateFromSavedQuote, marginOf, parseCostInput, parseReportPeriod } from "./profitability.service.js";

test("cost input: empty clears, zero allowed, cents only, range checked", () => {
  assert.equal(parseCostInput(""), null);
  assert.equal(parseCostInput(null), null);
  assert.equal(parseCostInput(0)?.toString(), "0");
  assert.equal(parseCostInput("45,50")?.toString(), "45.5");
  assert.equal(parseCostInput(" 12.99 ")?.toString(), "12.99");
  assert.throws(() => parseCostInput(-1), /between 0/);
  assert.throws(() => parseCostInput("abc"), /between 0/);
  assert.throws(() => parseCostInput(100001), /between 0/);
  assert.throws(() => parseCostInput(1.234), /two decimals/);
});

test("margin: amount and percent of the selling price; unknown cost stays unknown", () => {
  assert.deepEqual(marginOf(120, 45), { amount: 75, percent: 62.5 });
  assert.deepEqual(marginOf(120, null), { amount: null, percent: null });
  assert.deepEqual(marginOf(0, 10), { amount: -10, percent: null });
});

test("bundle parts cost needs every part's cost", () => {
  assert.equal(bundlePartsCost([{ quantity: 2, unitCost: 30 }, { quantity: 1, unitCost: 45.5 }]), 105.5);
  assert.equal(bundlePartsCost([{ quantity: 1, unitCost: 30 }, { quantity: 1, unitCost: null }]), null);
  assert.equal(bundlePartsCost([]), null);
});

test("door order: profit = total less goods, courier and packaging; actual courier cost beats the estimate", () => {
  const p = computeOrderProfit({
    total: 210,
    deliveryFee: 90,
    deliveryMethod: "COURIER_DOOR",
    items: [{ quantity: 1, unitCost: 50, costSource: "recorded" }],
    courierActual: 128.86,
    courierEstimated: 120,
    packagingCost: 4.5,
  });
  assert.equal(p.goodsRevenue, 120);
  assert.equal(p.costOfGoods, 50);
  assert.equal(p.courierCost, 128.86);
  assert.equal(p.courierCostKind, "actual");
  assert.equal(p.deliveryResult, -43.36);
  assert.equal(p.profit, 26.64);
  assert.equal(p.costsComplete, true);
  assert.equal(p.usesCurrentCosts, false);
});

test("free delivery order: the whole courier cost is a delivery loss", () => {
  const p = computeOrderProfit({
    total: 370,
    deliveryFee: 0,
    deliveryMethod: "COURIER_DOOR",
    items: [{ quantity: 1, unitCost: 120, costSource: "current" }],
    courierActual: null,
    courierEstimated: 128.86,
    packagingCost: null,
  });
  assert.equal(p.courierCostKind, "estimate");
  assert.equal(p.deliveryResult, -128.86);
  assert.equal(p.profit, 121.14);
  assert.equal(p.usesCurrentCosts, true);
});

test("collection order has no courier cost; unknown product cost leaves profit unknown", () => {
  const collected = computeOrderProfit({ total: 100, deliveryFee: 0, deliveryMethod: "COLLECTION", items: [{ quantity: 2, unitCost: 20, costSource: "recorded" }], courierActual: null, courierEstimated: null, packagingCost: 3 });
  assert.equal(collected.courierCost, null);
  assert.equal(collected.packagingCost, null);
  assert.equal(collected.profit, 60);
  const unknown = computeOrderProfit({ total: 100, deliveryFee: 0, deliveryMethod: "COLLECTION", items: [{ quantity: 1, unitCost: null, costSource: "unknown" }], courierActual: null, courierEstimated: null, packagingCost: null });
  assert.equal(unknown.costOfGoods, null);
  assert.equal(unknown.profit, null);
  assert.equal(unknown.costsComplete, false);
});

test("courier order with no quote yet: delivery result and profit unknown", () => {
  const p = computeOrderProfit({ total: 190, deliveryFee: 90, deliveryMethod: "COURIER_LOCKER", items: [{ quantity: 1, unitCost: 40, costSource: "recorded" }], courierActual: null, courierEstimated: null, packagingCost: null });
  assert.equal(p.courierCost, null);
  assert.equal(p.deliveryResult, null);
  assert.equal(p.profit, null);
});

test("report period: a month in South African time, or all time", () => {
  const now = new Date(Date.UTC(2026, 11, 13));
  assert.equal(parseReportPeriod("all").start, null);
  // Milestone 208: midnight in Johannesburg is 22:00 UTC the day before.
  assert.equal(parseReportPeriod("2026-07").start?.toISOString(), "2026-06-30T22:00:00.000Z");
  assert.equal(parseReportPeriod("2026-07").end?.toISOString(), "2026-07-31T22:00:00.000Z");
  assert.equal(parseReportPeriod("bad", now).period, "2026-12");
});

test("costs and profit are ADMIN only: a STAFF account is refused before anything is read or written", async () => {
  const { listProductCostsHandler, updateProductCostHandler, profitReportHandler } = await import("../controllers/adminProfitability.controller.js");
  for (const h of [listProductCostsHandler, updateProductCostHandler, profitReportHandler]) {
    let status = 0;
    let payload: { message?: string } = {};
    const res = { status(code: number) { status = code; return this; }, json(body: unknown) { payload = body as { message?: string }; return this; } };
    const req = { adminUser: { id: "staff-1", email: "staff@example.com", role: "STAFF" }, params: { id: "p1" }, body: { costPrice: 10 }, query: {} };
    let nextCalled = false;
    await h(req as never, res as never, (() => { nextCalled = true; }) as never);
    assert.equal(status, 403);
    assert.match(String(payload.message), /Only an admin/);
    assert.equal(nextCalled, false);
  }
});

test("estimate from a saved quote: proposed preferred service first, else the cheapest available", () => {
  const saved = [
    { serviceLevelCode: "LPP", price: 148.18 },
    { serviceLevelCode: "LPF", price: 128.86 },
    { serviceLevelCode: "LSF", price: 120, unavailableReason: "Over LSF's limit" },
  ];
  assert.equal(estimateFromSavedQuote(saved, ["LPF", "ECO"]), 128.86);
  assert.equal(estimateFromSavedQuote(saved, ["ECO"]), 128.86);
  assert.equal(estimateFromSavedQuote([{ serviceLevelCode: "PRI", price: 215.62 }], ["LPF", "ECO"]), 215.62);
  assert.equal(estimateFromSavedQuote(null, ["LPF"]), null);
  assert.equal(estimateFromSavedQuote([{ serviceLevelCode: "LPF", price: "x" }], ["LPF"]), null);
});

test("206.9 locker orders are estimated on the smallest locker compartment offered, door orders on the door services", async () => {
  const { estimateCodesFor } = await import("./profitability.service.js");
  const saved = [
    { serviceLevelCode: "D2LL - ECO", price: 191.84 },
    { serviceLevelCode: "D2LM - ECO", price: 129.71 },
    { serviceLevelCode: "D2LS - ECO", price: 97.01, unavailableReason: "too big" },
  ];
  assert.equal(estimateFromSavedQuote(saved, ["D2LS - ECO", "D2LM - ECO", "D2LL - ECO"]), 129.71);
  assert.deepEqual([...estimateCodesFor("COURIER_LOCKER")].slice(0, 1), ["D2LS - ECO"]);
  assert.ok(!estimateCodesFor("COURIER_DOOR").includes("D2LS - ECO"));
});
