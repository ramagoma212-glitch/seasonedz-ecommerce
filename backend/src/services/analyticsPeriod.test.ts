import { test } from "node:test";
import assert from "node:assert/strict";
import { lastCompleteWeek, monthSpan, parseMonth, resolveReportRange, sastDate, sastMidnight, ReportRangeError } from "./analyticsPeriod.js";

// 14 Dec 2026 23:30 SAST is 21:30 UTC; 15 Dec 00:30 SAST is 14 Dec 22:30 UTC.
const lateSunday = new Date("2026-12-13T22:30:00.000Z"); // Mon 14 Dec 00:30 SAST

test("dates and midnights are South African, not UTC", () => {
  assert.equal(sastDate(new Date("2026-12-14T21:59:59.000Z")), "2026-12-14");
  assert.equal(sastDate(new Date("2026-12-14T22:00:00.000Z")), "2026-12-15");
  assert.equal(sastMidnight("2026-12-15").toISOString(), "2026-12-14T22:00:00.000Z");
  const dec = monthSpan("2026-12");
  assert.equal(dec.start.toISOString(), "2026-11-30T22:00:00.000Z");
  assert.equal(dec.end.toISOString(), "2026-12-31T22:00:00.000Z");
  assert.equal(dec.days, 31);
  assert.equal(parseMonth("2026-13", new Date("2026-12-31T22:30:00.000Z")), "2027-01");
});

test("presets and their equivalent previous periods", () => {
  const now = new Date("2026-12-14T10:00:00.000Z");
  const today = resolveReportRange({ period: "today" }, now);
  assert.deepEqual([today.from, today.to, today.previous.from, today.previous.to], ["2026-12-14", "2026-12-14", "2026-12-13", "2026-12-13"]);
  const yesterday = resolveReportRange({ period: "yesterday" }, now);
  assert.deepEqual([yesterday.from, yesterday.previous.from], ["2026-12-13", "2026-12-12"]);
  const seven = resolveReportRange({ period: "last_7_days" }, now);
  assert.deepEqual([seven.from, seven.to, seven.days, seven.previous.from, seven.previous.to], ["2026-12-08", "2026-12-14", 7, "2026-12-01", "2026-12-07"]);
  const thirty = resolveReportRange({ period: "nonsense" }, now);
  assert.equal(thirty.key, "last_30_days");
  assert.equal(thirty.days, 30);
  const month = resolveReportRange({ period: "this_month" }, now);
  assert.deepEqual([month.from, month.to, month.previous.from, month.previous.to], ["2026-12-01", "2026-12-14", "2026-11-01", "2026-11-14"]);
  const prev = resolveReportRange({ period: "previous_month" }, now);
  assert.deepEqual([prev.from, prev.to, prev.previous.from, prev.previous.to], ["2026-11-01", "2026-11-30", "2026-10-01", "2026-10-31"]);
  // This month on the 31st compares with the previous month's last day.
  const mar31 = resolveReportRange({ period: "this_month" }, new Date("2027-03-31T10:00:00.000Z"));
  assert.equal(mar31.previous.to, "2027-02-28");
});

test("custom ranges are validated", () => {
  const r = resolveReportRange({ period: "custom", from: "2026-11-01", to: "2026-11-10" });
  assert.deepEqual([r.days, r.previous.from, r.previous.to], [10, "2026-10-22", "2026-10-31"]);
  assert.throws(() => resolveReportRange({ period: "custom", from: "2026-11-10", to: "2026-11-01" }), ReportRangeError);
  assert.throws(() => resolveReportRange({ period: "custom", from: "2026-02-30", to: "2026-03-01" }), ReportRangeError);
  assert.throws(() => resolveReportRange({ period: "custom", from: "2024-01-01", to: "2026-01-01" }), ReportRangeError);
  assert.throws(() => resolveReportRange({ period: "custom" }), ReportRangeError);
});

test("last complete week is Monday to Sunday in South African time", () => {
  const week = lastCompleteWeek(lateSunday); // Monday 14 Dec SAST
  assert.deepEqual([week.from, week.to], ["2026-12-07", "2026-12-13"]);
  const midweek = lastCompleteWeek(new Date("2026-12-17T08:00:00.000Z"));
  assert.deepEqual([midweek.from, midweek.to], ["2026-12-07", "2026-12-13"]);
});
