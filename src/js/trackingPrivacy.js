// Milestone 213: what outside analytics (Google Analytics, Metricool) may
// learn about the address of a page. Their scripts also read the address
// and the referrer by themselves, so cleaning our own events is not enough:
// on a page whose address carries a secret they must not run at all.
import { matchRoute } from "./router.js";

// Password reset, email verification, unsubscribe, guest downloads
// (/download/<token>) and the whole admin area.
const UNTRACKED_PATHS = /^\/(admin|download|unsubscribe|account\/(reset-password|verify-email))(\/|$)/i;
const SECRET_KEYS = /token|recover|secret|password|passwd|signature|session|auth|otp|email|api_?key|^(code|state|key|sig)$/i;
// Everything not listed here is left out, so a parameter added later is
// private until someone decides otherwise.
const ALLOWED_PARAMS = /^(utm_[a-z_]+|gclid|gbraid|wbraid|srsltid|fbclid|ttclid|msclkid|igsh|ref|q|category|price|age|stock|tag|sort|variant)$/;

function routePath(url) {
  return url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") || "/" : url.pathname;
}

export function isUntrackedAddress(address = window.location) {
  const url = new URL(address.href || address, window.location.origin);
  if (UNTRACKED_PATHS.test(url.pathname)) return true;
  const params = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.replace(/^#\/?/, "")).keys()];
  return params.some((key) => key !== "authError" && SECRET_KEYS.test(key));
}

// The path, with order numbers and the like replaced by their name.
export function getSafePath(address = window.location) {
  const url = new URL(address.href || address, window.location.origin);
  const matched = matchRoute(routePath(url));
  if (!matched) return "/page-not-found";
  return matched.noindex && matched.pattern.includes(":") ? matched.pattern : url.pathname;
}

export function getSafeLocation(address = window.location) {
  const url = new URL(address.href || address, window.location.origin);
  url.pathname = getSafePath(url);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (!ALLOWED_PARAMS.test(key) || /@|%40/.test(url.searchParams.get(key))) url.searchParams.delete(key);
  }
  return url.href;
}

// Only which site a visitor came from, never the page or its parameters.
export function getSafeReferrer(referrer = document.referrer) {
  try {
    return referrer ? `${new URL(referrer).origin}/` : "";
  } catch {
    return "";
  }
}

// Google's script also records form use, with the address the form sends
// to. A form that names none reports the full page address instead, order
// number included. Every form here is handled in JavaScript, so naming the
// plain path changes nothing for the visitor.
export function keepFormTargetsPrivate() {
  const nameTarget = (event) => {
    const form = event.target?.closest?.("form");
    if (form && !form.hasAttribute("action")) form.setAttribute("action", getSafePath());
  };
  for (const type of ["focusin", "input", "change", "submit"]) window.addEventListener(type, nameTarget, true);
}
