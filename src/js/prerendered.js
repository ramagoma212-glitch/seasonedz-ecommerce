// Milestone 213: pages arrive with their real content already in the
// HTML (written at build time by scripts/generate-static-routes.mjs,
// using these same page functions). This module remembers that content
// for the FIRST page view only, so the router can keep it on screen
// while live data loads instead of wiping it and showing a skeleton.
import { getCatalog } from "./api/productsApi.js";
import { capturePageHead, restorePageHead } from "./seo.js";

let state = null;
let building = false;

function normalisePath(path) {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

// Set by the build itself: home.js then renders its catalogue sections
// complete, rather than as loading placeholders.
export function setPrerenderBuild(value) {
  building = value;
}

// Called once by app.js at start. Returns the prerendered <main>, or null
// when there is none or it belongs to another address.
export function adoptPrerenderedMain(app) {
  const main = app.querySelector(":scope > main[data-prerendered]");
  const path = normalisePath(window.location.pathname);
  if (!main || normalisePath(main.dataset.prerendered) !== path) return null;
  // The content exactly as it arrived, before the visitor touched it.
  state = { path, html: main.innerHTML, source: main.dataset.source, head: capturePageHead() };
  main.removeAttribute("data-prerendered");
  main.removeAttribute("data-source");
  return main;
}

export function isPrerendered() {
  if (building) return true;
  if (state && state.path !== normalisePath(window.location.pathname)) state = null;
  return Boolean(state);
}

// Decides whether the content already on screen stays. It does when the
// live render is identical (so a chosen quantity or an open accordion is
// not lost), and when the API could not be reached: the page would
// otherwise swap real products for the built-in sample data.
export async function keepPrerendered(html) {
  const { html: arrived, source, head } = state;
  const template = document.createElement("template");
  template.innerHTML = html;
  if (template.innerHTML === arrived) return true;
  if (source !== "api" || (await getCatalog()).source === "api") return false;
  restorePageHead(head);
  return true;
}

export function forgetPrerendered() {
  state = null;
}
