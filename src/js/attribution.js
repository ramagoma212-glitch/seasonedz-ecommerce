// Milestone 208: where a visitor came from, recorded on their order for
// sales reporting. Only when the visitor has accepted analytics cookies
// (js/consent.js): without that consent nothing is stored and nothing is
// sent. Revoking consent deletes the stored record.
//
// What is kept: the utm_ tags, whether a Google or Facebook click id was
// present (never the id itself), the referring website's host name, the
// landing page path (never its query string) and the visit time. The last
// visit that carried a source wins for 30 days; a later direct visit
// does not overwrite it.

import { hasConsent, subscribeToConsentChanges } from "./consent.js";
import { getStorageItem, setStorageItem, removeStorageItem } from "./storage.js";

const KEY = "seasonedz_traffic_source";
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const IGNORED_REFERRERS = [/(^|\.)seasonedzgroup\.co\.za$/, /(^|\.)payfast\.co\.za$/, /(^|\.)github\.io$/];

let landing = null;
let initialized = false;

function text(value, max) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

export function readLandingTouch(locationLike = window.location, referrer = document.referrer, now = new Date()) {
  const params = new URLSearchParams(locationLike.search || "");
  let referrerHost = null;
  try {
    referrerHost = referrer ? new URL(referrer).hostname.toLowerCase() : null;
  } catch {
    referrerHost = null;
  }
  if (referrerHost && (referrerHost === locationLike.hostname || IGNORED_REFERRERS.some((re) => re.test(referrerHost)))) referrerHost = null;
  const touch = {
    source: text(params.get("utm_source"), 100),
    medium: text(params.get("utm_medium"), 100),
    campaign: text(params.get("utm_campaign"), 150),
    content: text(params.get("utm_content"), 150),
    term: text(params.get("utm_term"), 150),
    referrerHost,
    landingPath: locationLike.pathname || "/",
    hasGclid: params.has("gclid"),
    hasFbclid: params.has("fbclid"),
    visitedAt: now.toISOString(),
  };
  const meaningful = touch.source || touch.medium || touch.campaign || touch.referrerHost || touch.hasGclid || touch.hasFbclid;
  return meaningful ? touch : null;
}

function persistLanding() {
  if (landing && hasConsent("analytics")) setStorageItem(KEY, landing);
}

export function initializeAttribution() {
  if (initialized) return;
  initialized = true;
  try {
    landing = readLandingTouch();
  } catch {
    landing = null;
  }
  // Runs now and on every consent change: store once consent is given
  // (even later in the same visit), forget as soon as it is withdrawn.
  subscribeToConsentChanges(() => {
    if (hasConsent("analytics")) persistLanding();
    else removeStorageItem(KEY);
  });
}

// What to send with an order: null without analytics consent.
export function getAttributionForOrder(now = Date.now()) {
  if (!hasConsent("analytics")) return null;
  const stored = getStorageItem(KEY, null);
  const visited = stored ? Date.parse(stored.visitedAt) : NaN;
  if (stored && typeof stored === "object" && !Number.isNaN(visited) && now - visited < MAX_AGE_MS) return stored;
  // Consented, but no visit with a source in the last 30 days: direct.
  return { visitedAt: new Date(now).toISOString() };
}
