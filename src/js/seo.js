// Per-page SEO helpers (Version 6, Milestone 48): document.title, the
// <meta name="description"> tag, one optional page-specific
// structured-data (JSON-LD) block, and (Version 7, Milestone 99) the
// <link rel="canonical"> tag.
//
// router.js calls setPageMeta() with each route's default title/
// description on every navigation, so every page always has *some*
// accurate, non-stale value. A page whose content depends on async
// data (e.g. a specific product) can call setPageMeta() again, and/or
// setPageStructuredData(), once it knows more — overriding the
// router's generic default with something more specific.

// Generic fallback for any route with no `description` of its own
// (e.g. policy pages, blog posts). Version 7, Milestone 171G: the
// homepage now has its own explicit description (see router.js's home
// route) matching index.html's static tag exactly, so it never falls
// through to this generic text any more — this constant's own wording
// is otherwise untouched, unaffected routes keep exactly what they had.
const DEFAULT_DESCRIPTION =
  "Educational colouring books, Bible colouring books, mindfulness colouring books, markers and crayons for parents, teachers, schools and churches.";

const STRUCTURED_DATA_ID = "page-structured-data";

// Version 7, Milestone 99: the real production domain, deliberately
// hardcoded rather than built from window.location.origin — a
// canonical tag should always declare the site's one real URL
// regardless of which host actually served this particular request
// (a local dev/preview server while testing, a future staging
// deployment, etc.), matching index.html's own static canonical and
// the sitemap generator's SITE_URL (scripts/generate-static-routes.mjs).
const SITE_URL = "https://www.seasonedzgroup.co.za";

function getOrCreateDescriptionTag() {
  let tag = document.querySelector('meta[name="description"]');
  if (!tag) {
    tag = document.createElement("meta");
    tag.setAttribute("name", "description");
    document.head.appendChild(tag);
  }
  return tag;
}

function getOrCreateRobotsTag() {
  let tag = document.querySelector('meta[name="robots"]');
  if (!tag) {
    tag = document.createElement("meta");
    tag.setAttribute("name", "robots");
    document.head.appendChild(tag);
  }
  return tag;
}

function getOrCreateCanonicalTag() {
  let tag = document.querySelector('link[rel="canonical"]');
  if (!tag) {
    tag = document.createElement("link");
    tag.setAttribute("rel", "canonical");
    document.head.appendChild(tag);
  }
  return tag;
}

// Every route's canonical is its own URL — window.location.pathname
// (not .href/.search) already excludes any query string, e.g.
// "/shop?sort=newest" resolves to just "/shop" here, exactly matching
// the requirement that sort/filter/search query strings never appear
// in a canonical URL. A trailing slash is added for every path except
// the root itself: GitHub Pages redirects a bare generated route like
// /shop to /shop/ (see router.js's own comment on this), so /shop/ is
// the final, redirect-free URL a canonical tag should point at — and
// matches the trailing-slash URLs scripts/generate-static-routes.mjs
// now lists in sitemap.xml. Applied to every route, including
// noindex/private ones (cart, checkout, admin, ...): a self-
// referencing canonical is harmless on a noindex page (Google won't
// index it either way) and is far simpler and safer than trying to
// selectively omit the tag per route, which would risk a stale
// canonical left over from whatever page the visitor looked at
// previously — the exact staleness bug setPageMeta's own robots-tag
// handling already exists to avoid.
function buildCanonicalUrl() {
  const path = window.location.pathname || "/";
  const withTrailingSlash = path === "/" || path.endsWith("/") ? path : `${path}/`;
  return `${SITE_URL}${withTrailingSlash}`;
}

// Version 7, Milestone 88A: the robots tag is set explicitly on every
// navigation — "index, follow" by default, "noindex, nofollow" when
// the route asks for it — rather than only ever adding a noindex tag.
// Otherwise a private page's noindex would wrongly persist onto the
// next public page the visitor navigates to, the same staleness
// problem clearPageStructuredData() already exists to avoid for
// structured data.
//
// Version 7, Milestone 171G: `fullTitle`, used only by the home route
// (see router.js), is set verbatim instead of going through the
// `${title} | Seasonedz Group` suffix every other route uses — a
// homepage's own title is conventionally "Brand | tagline" (site name
// FIRST), the opposite order from an interior page's "Page | Brand".
// Fixes a real gap this milestone's audit found: without this, the
// router's own unconditional setPageMeta() call on every render
// (including the very first one, before any user interaction) was
// overwriting index.html's own carefully-set static <title> with a
// generic "Home | Seasonedz Group" the instant the SPA's JS ran —
// which is what a JS-executing crawler like Googlebot actually sees,
// not the pre-JS static HTML.
export function setPageMeta({ title, fullTitle, description, noindex = false } = {}) {
  if (fullTitle) {
    document.title = fullTitle;
  } else if (title) {
    document.title = `${title} | Seasonedz Group`;
  }
  getOrCreateDescriptionTag().setAttribute("content", description || DEFAULT_DESCRIPTION);
  getOrCreateRobotsTag().setAttribute("content", noindex ? "noindex, nofollow" : "index, follow");
  getOrCreateCanonicalTag().setAttribute("href", buildCanonicalUrl());
}

// One or more JSON-LD blocks per page, replacing whatever the previous
// page set (never accumulating) — see clearPageStructuredData(), which
// router.js calls on every navigation before a page has a chance to
// set its own, so a page that doesn't call this never inherits stale
// structured data from whatever the customer viewed before it.
//
// Version 7, Milestone 171I: `data` may be a single object (unchanged
// behaviour, every pre-existing call site) or an array — used by
// productDetails.js to emit its Product block and a BreadcrumbList
// block as two separate <script> tags (each staying its own top-level
// entity, e.g. `"@type": "Product"`, rather than nesting both inside
// one `@graph` array) — the existing Product JSON-LD SEO test already
// looks for a script whose top-level @type is "Product", so keeping
// them separate avoids quietly breaking that check.
export function setPageStructuredData(data) {
  clearPageStructuredData();
  if (!data) return;
  const blocks = Array.isArray(data) ? data.filter(Boolean) : [data];
  blocks.forEach((block, index) => {
    const script = document.createElement("script");
    script.type = "application/ld+json";
    script.id = index === 0 ? STRUCTURED_DATA_ID : `${STRUCTURED_DATA_ID}-${index}`;
    script.textContent = JSON.stringify(block);
    document.head.appendChild(script);
  });
}

export function clearPageStructuredData() {
  document.getElementById(STRUCTURED_DATA_ID)?.remove();
  // Version 7, Milestone 171I: also removes any additional blocks a
  // multi-block setPageStructuredData() call added (see its own
  // comment) — a `[id^="..."]` attribute-prefix selector, since the ids
  // are only known at the point they were created, not here.
  document.querySelectorAll(`[id^="${STRUCTURED_DATA_ID}-"]`).forEach((el) => el.remove());
}

// Milestone 213: remember and put back everything the functions above
// manage, for the moments when a page must not keep the <head> a later
// render gave it (see router.js).
const PAGE_HEAD_SELECTOR = `title, meta[name="description"], meta[name="robots"], link[rel="canonical"], [id^="${STRUCTURED_DATA_ID}"]`;

export function capturePageHead() {
  return [...document.head.querySelectorAll(PAGE_HEAD_SELECTOR)].map((element) => element.cloneNode(true));
}

export function restorePageHead(elements) {
  document.head.querySelectorAll(PAGE_HEAD_SELECTOR).forEach((element) => element.remove());
  document.head.append(...elements.map((element) => element.cloneNode(true)));
}
