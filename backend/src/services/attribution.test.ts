import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyChannel, extractAttribution, channelForPlatform } from "./attribution.js";

test("channels from UTM tags, click ids and referrers", () => {
  assert.equal(classifyChannel({ source: "google", medium: "organic" }), "GOOGLE_ORGANIC");
  assert.equal(classifyChannel({ source: "google", medium: "cpc" }), "GOOGLE_ADS");
  assert.equal(classifyChannel({ hasGclid: true, referrerHost: "www.google.com" }), "GOOGLE_ADS");
  assert.equal(classifyChannel({ referrerHost: "www.google.co.za" }), "GOOGLE_ORGANIC");
  assert.equal(classifyChannel({ referrerHost: "www.bing.com" }), "OTHER_SEARCH");
  assert.equal(classifyChannel({ source: "facebook", medium: "social" }), "FACEBOOK");
  assert.equal(classifyChannel({ referrerHost: "l.facebook.com" }), "FACEBOOK");
  assert.equal(classifyChannel({ hasFbclid: true }), "FACEBOOK");
  assert.equal(classifyChannel({ referrerHost: "l.instagram.com", hasFbclid: true }), "INSTAGRAM");
  assert.equal(classifyChannel({ source: "instagram", medium: "paid_social" }), "INSTAGRAM");
  assert.equal(classifyChannel({ source: "tiktok", medium: "video" }), "TIKTOK");
  assert.equal(classifyChannel({ source: "whatsapp", medium: "message" }), "WHATSAPP");
  assert.equal(classifyChannel({ referrerHost: "l.wl.co" }), "WHATSAPP");
  assert.equal(classifyChannel({ source: "brevo", medium: "email" }), "EMAIL");
  assert.equal(classifyChannel({ source: "partner-blog", medium: "banner" }), "OTHER_CAMPAIGN");
  assert.equal(classifyChannel({ referrerHost: "someblog.co.za" }), "REFERRAL");
  assert.equal(classifyChannel({}), "DIRECT");
  // GA4's own labels.
  assert.equal(classifyChannel({ source: "(direct)", medium: "(none)" }), "DIRECT");
  assert.equal(classifyChannel({ source: "m.facebook.com", medium: "referral" }), "FACEBOOK");
  assert.equal(classifyChannel({ source: "someblog.co.za", medium: "referral" }), "REFERRAL");
});

test("attribution from the browser is cleaned, never an error", () => {
  assert.equal(extractAttribution(null), null);
  assert.equal(extractAttribution("x"), null);
  const now = new Date("2026-12-20T10:00:00.000Z");
  const a = extractAttribution({ source: " Facebook ", medium: "Social\u0000", campaign: "Holiday_Books", referrerHost: "l.facebook.com", landingPath: "/product/abc?email=a@b.c", hasFbclid: true, visitedAt: "2026-12-19T10:00:00.000Z" }, now)!;
  assert.equal(a.source, "facebook");
  assert.equal(a.medium, "social");
  assert.equal(a.campaign, "holiday_books");
  assert.equal(a.landingPath, "/product/abc", "the query string is never stored");
  assert.equal(a.channel, "FACEBOOK");
  assert.equal(a.visitedAt?.toISOString(), "2026-12-19T10:00:00.000Z");
  const bad = extractAttribution({ referrerHost: "evil host/<script>", landingPath: "https://x", visitedAt: "2030-01-01T00:00:00Z", hasGclid: "yes", source: "a".repeat(500) }, now)!;
  assert.equal(bad.referrerHost, null);
  assert.equal(bad.landingPath, null);
  assert.equal(bad.visitedAt, null);
  assert.equal(bad.hasGclid, false);
  assert.equal(bad.source?.length, 100);
});

test("spend platforms map to channels", () => {
  assert.equal(channelForPlatform("GOOGLE_ADS"), "GOOGLE_ADS");
  assert.equal(channelForPlatform("TIKTOK"), "TIKTOK");
  assert.equal(channelForPlatform("OTHER"), null);
});
