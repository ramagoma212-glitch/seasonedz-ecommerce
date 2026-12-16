// Shop (full product catalog) page.
// Reads category/price/age/stock/tag/sort (and, if present, a search
// term) from the URL query string via getProductResults, so any
// combination of filters is a shareable link.
//
// Product/category data now loads from the backend API where
// possible, falling back to the static data files if it's unavailable
// — see js/api/productsApi.js. Filtering/sorting itself still runs
// client-side (js/search.js), unchanged, against whichever array that
// returns.

import { renderProductCard } from "../components/productCard.js";
import {
  renderFilterBar,
  renderFilterToggle,
  renderSortSelect,
  renderActiveFilters,
  renderProductCount,
  renderEmptyState,
  FILTER_PANEL_ID,
} from "../components/filterBar.js";
import { getProductResults, getDistinctAgeRanges, getDistinctTags } from "../js/search.js";
import { getCatalog } from "../js/api/productsApi.js";
import { setPageMeta, setPageStructuredData } from "../js/seo.js";
import { escapeHtml } from "../js/search.js";
import { getCategorySeoContent } from "../data/categorySeoContent.js";

// Version 6, Milestone 48: when a category filter is active, this page
// doubles as that category's own page — overriding the router's
// generic "Shop" title/description with one naming the actual
// category, "where possible" per VERSION_6_PRODUCT_PAGES_AND_SEO_PLAN.md.
// There's no separate per-category route/URL today, so this is the
// only page a category filter can ever set metadata from.
function categoryIntro(activeCategory) {
  if (!activeCategory) {
    // Milestone 200: expanded from a single generic sentence — this is
    // the page Seasonedz's own keyword-ownership map (Milestone 196)
    // assigns the broad "colouring books" / "colouring books South
    // Africa" intent to, so it needs to actually say what Seasonedz
    // sells, who for, and that delivery is South Africa-wide — the same
    // facts every category page's own long-form copy already states,
    // just at the broader, whole-catalogue level. No new claim beyond
    // what's already true elsewhere on the site.
    return "Seasonedz Group's full range of colouring books for South African families: educational colouring books for kids, Bible colouring books for Sunday school and family devotion, mindfulness colouring for adults, plus acrylic markers, rotating crayons and bundles. Shop by category below, or browse everything at once. We deliver countrywide, with free collection in Pretoria and Thohoyandou.";
  }
  return activeCategory.description || `Browse our ${activeCategory.name} range from Seasonedz Group.`;
}

// Growth Plan, Phase 2: `showLongFormContent` is only ever passed true
// by categoryPage.js's own real, path-based /category/:slug route —
// never by the generic /shop view or a legacy ?category= filtered
// link, so this long-form SEO content lives under exactly one URL
// (matching this file's own existing canonical-tag discipline, see
// categoryPage.js's header comment).
export async function renderShop({ query, showLongFormContent = false } = {}) {
  const { products, categories } = await getCatalog();
  const { results, term, activeCategory, sort } = getProductResults(products, categories, query);
  const ageRanges = getDistinctAgeRanges(products);
  const tags = getDistinctTags(products);
  const seoContent = showLongFormContent && activeCategory ? getCategorySeoContent(activeCategory.slug) : null;
  // Milestone 196: an optional, per-category override of the on-page
  // title/H1/visible breadcrumb text — used only when the real
  // long-form SEO content supplies one (currently just "bundles", see
  // categorySeoContent.js's own comment on why). Never changes the
  // underlying Category entity's own name — /categories cards, the
  // generic /shop?category= view (seoContent is only ever set when
  // showLongFormContent is true), and the BreadcrumbList JSON-LD below
  // all keep reading activeCategory.name exactly as before.
  const filterPath = showLongFormContent && activeCategory
    ? `/category/${encodeURIComponent(activeCategory.slug)}/`
    : "/shop";
  const displayName = seoContent?.pageTitle || activeCategory?.name;

  if (activeCategory) {
    setPageMeta({
      title: displayName,
      description: seoContent ? seoContent.metaDescription : `Shop ${activeCategory.name} from Seasonedz Group. ${categoryIntro(activeCategory)}`.slice(0, 160),
    });
    // Version 7, Milestone 171I: real Home > Category hierarchy, now
    // that /category/:slug pages genuinely exist (categoryPage.js) —
    // matches the identical breadcrumb pattern productDetails.js uses
    // one level deeper (Home > Category > Product). Only added when a
    // real category is active; the generic /shop view has no
    // meaningful breadcrumb hierarchy above it, so none is fabricated.
    // Deliberately always the real activeCategory.name here, never
    // displayName — structured data is out of scope for the pageTitle
    // override above (see this file's own comment on it).
    // Milestone 196C: mirrors scripts/generate-static-routes.mjs's own
    // buildCategoryCollectionPageJsonLd() field-for-field (see that
    // function's comment for why `name` uses displayName here, unlike
    // the BreadcrumbList above) — built only from `results`, the
    // products actually rendered in the grid below (respects whatever
    // filters/sort are active on this exact page load), never a
    // fabricated full-category list. A lightweight, URL-only ItemList —
    // never a nested Product type, so this can't duplicate or drift
    // from each product's own Product JSON-LD on its own page.
    const categoryCollectionPage = {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: displayName,
      url: new URL(`/category/${activeCategory.slug}`, window.location.origin).href,
      mainEntity: {
        "@type": "ItemList",
        itemListElement: results.map((product, index) => ({
          "@type": "ListItem",
          position: index + 1,
          url: new URL(`/product/${product.slug}`, window.location.origin).href,
        })),
      },
    };
    setPageStructuredData([
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: new URL("/", window.location.origin).href },
          { "@type": "ListItem", position: 2, name: activeCategory.name, item: new URL(`/category/${activeCategory.slug}`, window.location.origin).href },
        ],
      },
      categoryCollectionPage,
    ]);
  }
  else {
    // Milestone 200: the generic /shop view previously set no
    // structured data at all — mirrors the activeCategory branch above
    // (and scripts/generate-static-routes.mjs's own static-build
    // mirror of this exact same block), built only from `results`, the
    // products actually rendered below, never a fabricated full
    // catalogue.
    setPageStructuredData([
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: new URL("/", window.location.origin).href },
          { "@type": "ListItem", position: 2, name: "Shop", item: new URL("/shop", window.location.origin).href },
        ],
      },
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: "Shop Colouring Books, Markers & Crayons",
        url: new URL("/shop", window.location.origin).href,
        mainEntity: {
          "@type": "ItemList",
          itemListElement: results.map((product, index) => ({
            "@type": "ListItem",
            position: index + 1,
            url: new URL(`/product/${product.slug}`, window.location.origin).href,
          })),
        },
      },
    ]);
  }

  return `
    <section class="stub-page container shop-page">
      ${
        activeCategory
          ? `
      <nav class="shop-page__breadcrumb" aria-label="Breadcrumb">
        <a href="/">Home</a><span aria-hidden="true"> / </span><span aria-current="page">${escapeHtml(displayName)}</span>
      </nav>
      `
          : ""
      }
      <h1 class="stub-page__title">${activeCategory ? displayName : "Colouring Books, Markers & Crayons"}</h1>
      <p class="stub-page__text">
        ${categoryIntro(activeCategory)}
      </p>
      ${activeCategory ? "" : `<p class="stub-page__text">Shopping for Christmas? <a href="/christmas-gift-guide">See our gift guide, sorted by price</a>.</p>`}

      ${activeCategory?.slug === "schools-and-wholesale"
        ? `<p class="stub-page__text">Buying for a group? <a href="/schools/">Explore school orders</a> or <a href="/wholesale/">ask about wholesale supply</a>.</p>`
        : ""}
      <div class="shop-layout">
        ${renderFilterToggle()}
        <aside class="filter-panel" id="${FILTER_PANEL_ID}" aria-label="Filter products">
          ${renderFilterBar({ path: filterPath, query, categories, ageRanges, tags })}
        </aside>

        <div class="shop-main">
          ${renderActiveFilters({ path: filterPath, query, categories })}

          <div class="shop-toolbar">
            ${renderProductCount({ count: results.length, categoryName: activeCategory?.name, term })}
            ${renderSortSelect(sort)}
          </div>

          ${
            results.length
              ? `<div class="product-grid">${results.map((product, index) => renderProductCard(product, { eager: index < 4 })).join("")}</div>`
              : renderEmptyState({
                  title: "No products found",
                  message: "Try adjusting or clearing your filters.",
                  actionHref: "/shop",
                  actionLabel: "View All Products",
                })
          }
        </div>
      </div>

      ${
        seoContent
          ? `
      <section class="category-seo-content" aria-label="About ${escapeHtml(displayName)}">
        ${seoContent.body.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("")}
        ${
          seoContent.bundleGuide
            ? `<p class="category-seo-content__related"><a href="/category/bundles/">${escapeHtml(seoContent.bundleGuide)}</a></p>`
            : ""
        }
        ${
          seoContent.relatedArticle
            ? `<p class="category-seo-content__related"><a href="${escapeHtml(seoContent.relatedArticle.href)}">Read: ${escapeHtml(seoContent.relatedArticle.label)}</a></p>`
            : ""
        }
      </section>
      `
          : ""
      }
    </section>
  `;
}
