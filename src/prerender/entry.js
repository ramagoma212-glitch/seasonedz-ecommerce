// Milestone 213: build-time entry. Runs the site's own page functions in
// Node and returns their HTML, so there is exactly one copy of every
// page. Bundled and called by scripts/generate-static-routes.mjs, never
// shipped to a browser.

const SITE_URL = "https://www.seasonedzgroup.co.za";

// The page functions only touch the DOM to set <head> tags, which the
// generator writes itself, so inert stand-ins are enough here.
function inertElement() {
  return { setAttribute() {}, getAttribute: () => null, appendChild() {}, remove() {}, querySelector: () => null, style: {}, dataset: {} };
}

function setLocation(path) {
  const url = new URL(path, SITE_URL);
  globalThis.window = { location: url, addEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: false }) };
  globalThis.document = {
    title: "",
    referrer: "",
    head: inertElement(),
    body: inertElement(),
    createElement: inertElement,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
}

setLocation("/");

const { matchRoute } = await import("../js/router.js");
const { setPrerenderBuild } = await import("../js/prerendered.js");
const { getCatalog } = await import("../js/api/productsApi.js");
const { renderHeader } = await import("../components/header.js");
const { renderFooter } = await import("../components/footer.js");

setPrerenderBuild(true);

// "api" or "static" (the built-in sample data): lets the generator refuse
// to publish sample products when the live API could not be reached.
export async function getCatalogSource() {
  return (await getCatalog()).source;
}

// Returns the full #app content for one public route, or null when the
// route has nothing real to show (unknown slug, error page).
export async function renderRoute(path) {
  setLocation(path);
  const matched = matchRoute(path);
  if (!matched || matched.noindex) return null;
  const main = await matched.render({ ...matched.params, query: new URLSearchParams() });
  if (!main || /<h1[^>]*>[^<]*Not Found/.test(main)) return null;
  const { source } = await getCatalog();
  return `${renderHeader()}<main id="main-content" data-prerendered="${path}" data-source="${source}">${main}</main>${renderFooter()}`;
}
