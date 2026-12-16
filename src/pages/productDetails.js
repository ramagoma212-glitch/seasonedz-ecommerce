// Single product details page. Loads a product by the :slug route param
// supplied by router.js. Add to Cart, Add to Wishlist and the quantity
// selector are visual only — see js/app.js for the delegated handlers.
//
// Product data now loads from the backend API where possible, falling
// back to the static data file if it's unavailable — see
// js/api/productsApi.js.
//
// Version 6, Milestone 48: once the product is known, this overrides
// the router's generic "Product | Seasonedz Group" title/description
// with the real product name and its own short description, and adds
// Product structured data (JSON-LD) — see js/seo.js. Version 7,
// Milestone 95: removed the visible rating/reviewCount display on this
// page (at the time, product.rating/reviewCount were sample data
// hardcoded in src/data/products.js, not real reviews — see that
// file's own Milestone 95 comment).
// Version 7, Milestone 171C: a genuine, verified-purchase review
// system now exists (components/productReviews.js) — the visible
// review section and buildProductStructuredData()'s AggregateRating
// below both read the same real product.rating/reviewCount fields
// (backend column names ratingAverage/reviewCount — see
// js/api/mappers.js), which stay at their honest 0/0 default until
// real approved reviews exist (see backend/prisma/schema.prisma's own
// comment on those two columns) — AggregateRating is only ever added
// to the JSON-LD when reviewCount > 0, never a fabricated "0 reviews"
// claim.

import { renderProductCard, isOutOfStockForCart } from "../components/productCard.js";
import { renderContactSupportNote } from "../components/contactSupportNote.js";
import { renderProductMarketplaceBlock } from "../components/marketplaceLinks.js";
import { renderProductDeliveryAccordion } from "../components/productDeliveryAccordion.js";
import { renderProductReviewsSection } from "../components/productReviews.js";
import { isInWishlist } from "../js/wishlist.js";
import { getCatalog, getProductReviews } from "../js/api/productsApi.js";
import { setPageMeta, setPageStructuredData } from "../js/seo.js";
import { escapeHtml } from "../js/search.js";
import { resolveDescriptionHtml } from "../js/descriptionFormat.js";
import { GIFT_WRAP_FEE_PER_ITEM, GIFT_MESSAGE_MAX_LENGTH } from "../js/cart.js";
import { withBase } from "../js/paths.js";
import { preorderAvailabilityText } from "../js/preorder.js";
import { getPublicPreorderSettings } from "../js/api/preorderApi.js";
import { getPublicDeliverySettings } from "../js/api/deliveryApi.js";
import { trackViewItem } from "../js/analytics.js";
import { findVariantForSelection, isValueSelectable, buildVariantLabel } from "../js/variantSelector.js";
import { resolveGalleryImages, buildGalleryInner } from "../js/productGallery.js";
import { getProductSeoContent } from "../data/productSeoContent.js";

function renderNotFound() {
  setPageMeta({ title: "Product Not Found", noindex: true });
  return `
    <section class="stub-page container">
      <h1 class="stub-page__title">Product Not Found</h1>
      <p class="stub-page__text">
        We couldn't find the product you were looking for. It may have
        been removed or the link may be incorrect.
      </p>
      <a class="btn btn--primary" href="/shop">Back to Shop</a>
    </section>
  `;
}

// Mirrors scripts/generate-static-routes.mjs's own schemaAvailability()
// field-for-field (see that file's comment on buildProductJsonLd) — an
// active preorder (product.isPreorder, the backend's own live computed
// flag, never a hardcoded date here) always reports schema.org's real
// PreOrder value, even at zero stock, since the two build/runtime
// Product JSON-LD blocks must never disagree (this function's own
// output replaces the build-time block via setPageStructuredData()
// once the page hydrates, so a mismatch here is what a JS-executing
// crawler like Googlebot would actually see). Otherwise one of "In
// Stock" / "Low Stock" / "Out of Stock" today (see data/products.js),
// mapped to schema.org's own availability values.
function schemaAvailability(product) {
  if (product.isPreorder) return "https://schema.org/PreOrder";
  // Milestone 188: a variable product has no product-level stockStatus
  // that means anything (see product.service.ts's own toProductOutput()
  // — stockQuantity/stockStatus still reflect the legacy Product row,
  // never touched by variant stock) — availability is derived from
  // whether ANY active variant still has stock instead.
  if (product.hasVariants) {
    const anyVariantInStock = product.variants.some((variant) => variant.stockQuantity > 0);
    return anyVariantInStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock";
  }
  if (product.stockStatus === "Out of Stock") return "https://schema.org/OutOfStock";
  return "https://schema.org/InStock";
}

// Version 7, Milestone 171I: real Home > Category > Product hierarchy,
// now that /category/:slug pages genuinely exist (see categoryPage.js)
// — never fabricated, this mirrors exactly the same category link the
// visible breadcrumb nav below uses. Returned as a plain array (not
// full JSON-LD) so it can back both the visible breadcrumb and
// buildBreadcrumbStructuredData() from one source of truth.
function buildBreadcrumbTrail(product) {
  return [
    { name: "Home", url: "/" },
    { name: product.category, url: `/category/${product.categorySlug}` },
    { name: product.name, url: `/product/${product.slug}` },
  ];
}

function buildBreadcrumbStructuredData(trail) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: new URL(crumb.url, window.location.origin).href,
    })),
  };
}

// Milestone 188, Part AN: schema.org's own documented pattern for a
// product with multiple purchasable variations is AggregateOffer
// (lowPrice/highPrice/offerCount), used instead of a single Offer only
// when the product actually hasVariants AND has at least one active
// variant to summarise — never fabricated when variantPriceRange is
// null (e.g. option groups defined but Generate Variations not run
// yet), in which case this falls back to the plain product price
// exactly as before, same "never invent data" discipline as the sku/
// mpn block below.
function buildOffers(product) {
  if (product.hasVariants && product.variantPriceRange) {
    return {
      "@type": "AggregateOffer",
      priceCurrency: "ZAR",
      lowPrice: product.variantPriceRange.min.toFixed(2),
      highPrice: product.variantPriceRange.max.toFixed(2),
      offerCount: product.variants.length,
      availability: schemaAvailability(product),
      url: window.location.href,
    };
  }
  return {
    "@type": "Offer",
    priceCurrency: "ZAR",
    price: product.price.toFixed(2),
    availability: schemaAvailability(product),
    url: window.location.href,
  };
}

// Milestone 188A, Part Y: audited against schema.org before implementing
// — `isbn` is a real, documented property directly on schema.org's own
// Product type (schema.org/isbn), so it's safe to add here. `inLanguage`
// is NOT valid on Product (its domainIncludes lists CreativeWork/Book/
// Event/etc., never Product, and Product extends Thing directly, not
// CreativeWork) — deliberately never added, so as not to invent an
// unsupported field. Only ever set when a SPECIFIC variant is actually
// resolved (deep link, or the product's only variant) and that variant
// genuinely has its own ISBN — never the base product's own sku/mpn
// mistaken for an ISBN, and never a guess at which language edition a
// crawler "should" see.
function buildProductStructuredData(product, selectedVariant) {
  // Milestone 197: a specifically selected/deep-linked variant with its
  // own dedicated image(s) uses its own primary image here; otherwise
  // this stays exactly the product's own image, unchanged.
  // Milestone 213: every image shown, main one first, mirroring
  // getProductImages() in scripts/generate-static-routes.mjs.
  const images = selectedVariant?.images?.length ? selectedVariant.images : [...new Set([product.image, ...(product.gallery || [])])].filter(Boolean);
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.shortDescription,
    image: images.map((image) => new URL(image, window.location.origin).href),
    url: window.location.href,
    category: product.category,
    brand: { "@type": "Brand", name: "Seasonedz Group" },
    // Version 7, Milestone 171I: only when the admin has genuinely set
    // one — never invented (see mappers.js). Seasonedz is itself the
    // seller/manufacturer of these products, so its own SKU is used as
    // both sku and mpn, same reasoning as the Merchant Center feed
    // (scripts/generate-static-routes.mjs) — not a fabricated
    // identifier, and no gtin/isbn is ever added since none exists at
    // the base-product level.
    ...(product.sku ? { sku: product.sku, mpn: product.sku } : {}),
    ...(selectedVariant?.isbn ? { isbn: selectedVariant.isbn } : {}),
    offers: buildOffers(product),
    // Version 7, Milestone 171C: only ever added once at least one
    // genuine, admin-approved review exists for this product — omitted
    // entirely otherwise (Part L of the milestone brief: "never
    // manufacture SEO review signals"). product.rating/reviewCount are
    // real, server-computed values (backend's ratingAverage/reviewCount,
    // see js/api/mappers.js — adminProductReview.service.ts's
    // recalculateProductRatingAggregate() is what writes them), never
    // sample/hardcoded data.
    ...(product.reviewCount > 0
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: product.rating.toFixed(2),
            reviewCount: product.reviewCount,
          },
        }
      : {}),
  };
}

// Version 6, Milestone 52: short, honest "buying confidence" copy for
// the product page — built only from real product data (ageRange,
// categorySlug) already shown elsewhere on the page, never invented
// reviews, ratings or testimonials. categoryUseCase is generic
// per-category context, not a per-product claim.
const categoryUseCase = {
  "kids-colouring-books": "home, pre-school and the classroom",
  "bible-colouring-books": "Sunday school and family devotion time",
  "mindfulness-colouring": "quiet, screen-free relaxation time",
  "markers-and-crayons": "everyday colouring at home or school",
  bundles: "gifting, or getting started with everything in one set",
  "schools-and-wholesale": "classrooms, schools and bulk orders",
};

function renderGoodFor(product) {
  const useCase = categoryUseCase[product.categorySlug] || "everyday creative time";
  return `
    <h3>Good For</h3>
    <p>This product suits ${product.ageRange}, and works well for ${useCase}.</p>
  `;
}

// Version 7, Milestone 159: optional paid gift wrapping — only ever
// rendered for a PHYSICAL product (see the caller below); digital
// products never get this section at all, so there is no client-side
// way to even attempt requesting gift wrap for one. The fee shown here
// is display-only (imported from cart.js, itself mirroring the
// backend's authoritative config/giftWrap.ts) — the backend
// independently recomputes and validates R30/item itself and ignores
// anything this page or the request body claims. Unchecked by default;
// the message field only appears once wrapping is selected, and is
// never required to check the box.
function renderGiftWrapOption() {
  return `
    <div class="product-details__gift-wrap" data-gift-wrap-section>
      <label class="gift-wrap-option">
        <input
          type="checkbox"
          id="giftWrapCheckbox"
          data-action="toggle-gift-wrap"
          aria-controls="giftMessageField"
          aria-expanded="false"
        />
        <span>Make it a gift. Add gift wrapping for R${GIFT_WRAP_FEE_PER_ITEM}</span>
      </label>
      <div class="gift-wrap-message" id="giftMessageField" data-gift-message-field hidden>
        <label class="form-field__label" for="giftMessageInput">Gift message <span class="form-field__optional">(optional)</span></label>
        <textarea
          id="giftMessageInput"
          class="form-field__input form-field__textarea"
          maxlength="${GIFT_MESSAGE_MAX_LENGTH}"
          rows="3"
          placeholder="e.g. Happy Birthday, Naledi!"
        ></textarea>
        <p class="gift-wrap-message__hint">Up to ${GIFT_MESSAGE_MAX_LENGTH} characters</p>
      </div>
    </div>
  `;
}

// Version 7, Milestone 168C: replaces the old single-paragraph
// delivery note with the fuller Delivery Options / Free Delivery /
// Free Collection / Returns & Exchanges accordion group — see
// components/productDeliveryAccordion.js. Physical products only; a
// DIGITAL product has nothing to deliver (renderDigitalDownloadNote()
// below covers it instead).

// Version 7, Milestone 168C: owner-supplied, owner-approved artwork
// (public/images/payment-methods-payfast.png, byte-identical to the
// supplied "Payment logos.png" — kept as the approved master, never
// altered). Informational only — PayFast itself still presents and
// processes whichever of these nine methods the customer actually
// picks; nothing here is a separate payment integration or checkout
// choice.
//
// Version 7, Milestone 168C.1: the page actually serves the WebP
// derivative (public/images/payment-methods-payfast.webp, 720x480,
// ~20KB vs. the 1536x1024 ~1.1MB PNG master — generated locally via
// Playwright's already-installed Chromium canvas, no new dependency,
// no internet download, same logos/colours/proportions, just resized
// and re-encoded) — same convention as the homepage hero image
// (pages/home.js), which already serves .webp directly with no PNG
// fallback markup, since this project's target browsers all support
// it. width/height match the WebP's real pixel size (prevents layout
// shift); CSS scales it down further, responsively (see pages.css).
function renderPaymentMethodsBlock() {
  return `
    <div class="product-details__payment-methods">
      <h3>Secure payment options</h3>
      <p>Pay securely through PayFast using your preferred payment method.</p>
      <img
        class="product-details__payment-logos"
        src="${withBase("/images/payment-methods-payfast.webp")}"
        alt="Secure payment methods available through PayFast including Visa, Mastercard, Apple Pay, Google Pay, Samsung Pay, Instant EFT, SnapScan, Zapper and Payflex."
        width="720"
        height="480"
        loading="lazy"
        decoding="async"
      />
    </div>
  `;
}

// Version 7, Milestone 152: replaces the physical delivery note for a
// DIGITAL product. Only ever shows file format/printable pages if
// they're actually stored on the product's digital asset (see
// product.service.ts's own toProductOutput()) — never a guessed or
// invented value.
function renderDigitalDownloadNote(product) {
  const digital = product.digitalDownload;
  return `
    <h3>Digital Download</h3>
    <p>
      No physical book will be delivered for this product. Your download
      will be available after successful payment${digital?.fileType ? ` (${digital.fileType} file` : ""}${digital?.pageCount ? `, ${digital.pageCount} printable pages)` : digital?.fileType ? ")" : ""}.
      Logged-in customers can download from My Account &rarr; Orders; guest
      customers receive a secure download link by email once payment is
      confirmed.
    </p>
    ${digital?.termsNote ? `<p>${escapeHtml(digital.termsNote)}</p>` : ""}
  `;
}

// Milestone 181, Part J: shown only for a Product both actively in
// preorder AND marked eligible for the first-preorder discount — never
// a claim about a Product that isn't actually configured that way.
// `discountPercent`/`minimumEligibleSubtotal` come from the live, real
// programme settings (see renderProductDetails()'s own fetch) — never
// a hardcoded "10%"/"R200" that could silently drift from what
// Preorder Settings actually says.
//
// Milestone 181A: the offer now states the minimum spend up front
// ("Registered customers get 10% off their first qualifying preorder
// of R200 or more.") — never the old, now-inaccurate "regardless of
// value" wording.
function renderPreorderDiscountOffer(product, discountPercent, minimumEligibleSubtotal) {
  if (!product.isPreorderDiscountEligible || !discountPercent) return "";
  const minimumText = minimumEligibleSubtotal ? `R${Number(minimumEligibleSubtotal).toFixed(2)} or more` : "the qualifying minimum";
  return `
    <div class="product-details__preorder-offer">
      <p><strong>Registered customer offer.</strong> Get ${discountPercent}% off your first qualifying preorder when eligible preorder items total ${minimumText}. Sign in or create an account at checkout.</p>
    </div>
  `;
}

function renderSupportNote() {
  return `
    <h3>Support</h3>
    ${renderContactSupportNote("Questions about this product before you order?")}
  `;
}

// Version 7, Milestone 144C: the gallery's full image list (detail,
// lightbox and thumbnail URLs already resolved) travels with the page
// as one JSON blob on the gallery root's [data-images] attribute — the
// single source of truth app.js's slider/lightbox navigation reads
// from and updates (data-current-index) as the customer moves between
// images. escapeHtml() (not JSON's own escaping) is what makes this
// safe to embed inside an HTML attribute — see js/search.js.
function renderGallery(product, selectedVariant) {
  // Milestone 197: exact IF/ELSE fallback — a selected variant with its
  // own dedicated images shows ONLY those; otherwise ONLY the product's
  // own shared gallery. Never merged (see js/productGallery.js's own
  // header comment) — replaces the old Milestone 188 behaviour, which
  // incorrectly prepended a variant image onto the full base gallery.
  const baseImages = product.gallery?.length ? product.gallery : [product.image];
  const images = resolveGalleryImages(baseImages, selectedVariant?.images);
  const { innerHtml, galleryData } = buildGalleryInner(images, product.name);

  return `
    <div class="product-details__gallery" data-gallery data-current-index="0" data-images="${escapeHtml(JSON.stringify(galleryData))}">
      ${innerHtml}
    </div>
  `;
}

// Milestone 188: renders one button group per option group (e.g.
// "Pack Size") with one button per defined value. app.js's delegated
// "select-variant-option" handler updates .is-active/disabled state,
// the price/stock/image/Add-to-Cart area, and the ?variant= URL param
// in place — no full page re-render, matching this file's existing
// gallery-slider precedent for in-place DOM updates. A value button is
// disabled when no in-stock variant could ever result from picking it
// together with whatever is already selected for the other groups.
function renderVariantSelector(product, selection) {
  if (!product.hasVariants) return "";
  return `
    <div
      class="product-details__variant-selector"
      data-variant-selector
      data-variant-options="${escapeHtml(JSON.stringify(product.variantOptions))}"
      data-variants="${escapeHtml(JSON.stringify(product.variants))}"
      data-product-id="${product.id}"
      data-product-slug="${product.slug}"
      data-product-name="${escapeHtml(product.name)}"
      data-product-image="${product.image}"
      data-product-gallery="${escapeHtml(JSON.stringify(product.gallery?.length ? product.gallery : [product.image]))}"
      data-product-type="${product.productType || "PHYSICAL"}"
      data-is-preorder="${product.isPreorder ? "true" : "false"}"
      data-preorder-release-at="${product.preorderReleaseAt || ""}"
    >
      ${product.variantOptions
        .map(
          (group) => `
        <div class="product-details__variant-group" data-variant-group="${escapeHtml(group.name)}">
          <p class="product-details__variant-group-label">${escapeHtml(group.name.trim().toLowerCase() === "language" ? "Choose Language" : group.name)}</p>
          <div class="product-details__variant-values" role="group" aria-label="${escapeHtml(group.name)}">
            ${group.values
              .map((value) => {
                const isSelected = selection[group.name] === value;
                const isSelectable = isValueSelectable(product.variants, group.name, value, selection);
                return `<button type="button" class="variant-option-btn${isSelected ? " is-active" : ""}${isSelectable ? "" : " is-disabled"}" data-action="select-variant-option" data-group="${escapeHtml(group.name)}" data-value="${escapeHtml(value)}" ${isSelectable ? "" : "disabled"} aria-pressed="${isSelected}">${escapeHtml(value)}</button>`;
              })
              .join("")}
          </div>
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

// Milestone 196B, Part 9: an explicit relatedSlugs override (see
// productSeoContent.js's own header comment) takes priority when
// present — used only for a product whose own category currently has
// no other real product to recommend. Resolved against the live
// products array (never a hardcoded card), so it can never show stale
// data and silently drops any slug that no longer exists. Every other
// product's behaviour (the plain same-category filter) is completely
// unchanged.
function renderRelatedProducts(product, products) {
  const seoContent = getProductSeoContent(product.slug);
  const related = seoContent?.relatedSlugs
    ? seoContent.relatedSlugs.map((slug) => products.find((item) => item.slug === slug)).filter(Boolean)
    : products.filter((item) => item.categorySlug === product.categorySlug && item.id !== product.id).slice(0, 4);

  if (!related.length) return "";

  return `
    <section class="section">
      <div class="section__header">
        <h2>You May Also Like</h2>
        <p>${seoContent?.relatedSlugs ? "Pairs well with this product." : `More from ${product.category}.`}</p>
      </div>
      <div class="product-grid">
        ${related.map((item) => renderProductCard(item)).join("")}
      </div>
    </section>
  `;
}

export async function renderProductDetails({ slug, query } = {}) {
  // Milestone 213: started together instead of one after the other, so
  // the page waits for the slowest request, not for the sum of them.
  // Neither ever rejects (reviews handle their own errors).
  const reviewsRequest = getProductReviews(slug);
  const deliveryRequest = getPublicDeliverySettings().catch(() => null);
  const { products } = await getCatalog();
  const product = products.find((item) => item.slug === slug);
  if (!product) return renderNotFound();

  // Milestone 188: resolves the initial variant selection from the
  // ?variant= deep link (the same query param the Merchant Center feed
  // and any shared link uses — see scripts/generate-static-routes.mjs's
  // buildVariantItemXml()), falling back to auto-selecting when the
  // product has exactly one active variant (Part I: "auto-select if
  // there's only one"). Otherwise nothing is pre-selected and the
  // customer must choose before Add to Cart is enabled.
  const groupNames = product.hasVariants ? product.variantOptions.map((group) => group.name) : [];
  let initialSelection = {};
  if (product.hasVariants) {
    const requestedVariantId = query?.get ? query.get("variant") : null;
    let initialVariant = requestedVariantId ? product.variants.find((variant) => variant.id === requestedVariantId) : null;
    if (!initialVariant && product.variants.length === 1) initialVariant = product.variants[0];
    if (initialVariant) initialSelection = { ...initialVariant.optionValues };
  }
  const selectedVariant = product.hasVariants ? findVariantForSelection(product.variants, groupNames, initialSelection) : null;

  // Milestone 196B, Part 3: an optional, SEO-only title override (see
  // productSeoContent.js's own header comment) — used ONLY for the
  // page <title>/og:title/twitter:title below. The H1 a few lines down,
  // Product JSON-LD's own `name` (buildProductStructuredData()), the
  // Add to Cart/cart/wishlist datasets, and every other reference to
  // this product all still read product.name directly, completely
  // unchanged — never this override.
  const seoContent = getProductSeoContent(product.slug);
  const pageTitle = seoContent?.pageTitle || product.name;
  // Milestone 204: an optional, SEO-only description override — same
  // narrow scope as pageTitle above (see productSeoContent.js's own
  // header comment). Falls back to the real shortDescription exactly
  // as before for every product without one.
  const pageDescription = seoContent?.metaDescription || product.shortDescription;
  setPageMeta({ title: pageTitle, description: pageDescription });
  const breadcrumbTrail = buildBreadcrumbTrail(product);
  setPageStructuredData([buildProductStructuredData(product, selectedVariant), buildBreadcrumbStructuredData(breadcrumbTrail)]);
  // Milestone 188: view_item reports the initially-resolved variant's
  // own price/label when one is already selected (deep link or
  // auto-selected single variant) — the base product's own price is
  // meaningless for a variable product once it has variants.
  trackViewItem(
    selectedVariant
      ? { ...product, price: selectedVariant.price, variantLabel: buildVariantLabel(selectedVariant.optionValues, product.variantOptions) }
      : product
  );

  const reviewData = await reviewsRequest;

  // Milestone 181, Part J: best-effort, same discipline as every other
  // "must never block the page" fetch on this site — a slow/failed
  // lookup just means the registered-customer offer note doesn't show
  // for this page load, never a broken product page.
  let preorderDiscountPercent = null;
  let preorderMinimumEligibleSubtotal = null;
  if (product.isPreorderDiscountEligible) {
    try {
      const settingsResponse = await getPublicPreorderSettings();
      if (settingsResponse?.data?.firstRegisteredPreorderDiscountEnabled) {
        preorderDiscountPercent = settingsResponse.data.firstRegisteredPreorderDiscountPercent;
        preorderMinimumEligibleSubtotal = settingsResponse.data.minimumEligiblePreorderSubtotal;
      }
    } catch {
      preorderDiscountPercent = null;
      preorderMinimumEligibleSubtotal = null;
    }
  }

  // Milestone 205, Task 1 Part 5: best-effort, same "never block the
  // page" discipline as the preorder-settings fetch above — a
  // slow/failed request just means the delivery line under the price
  // doesn't show for this page load, never a broken product page.
  // DIGITAL products have nothing to deliver, so this is skipped
  // entirely for them.
  let deliveryLineText = null;
  let deliverySettings = null;
  if (product.productType !== "DIGITAL") {
    deliverySettings = (await deliveryRequest)?.data || null;
    if (deliverySettings) {
      deliveryLineText = `Locker delivery R${deliverySettings.courierLockerFee.toFixed(2)} &middot; Free over R${deliverySettings.freeDeliveryThreshold.toFixed(2)}`;
    }
  }

  const wishlisted = isInWishlist(product.id);
  // Milestone 188: for a variable product, "out of stock" (and
  // therefore whether Add to Cart can even render) depends entirely on
  // the SELECTED variant, never the parent Product's own stockQuantity
  // (meaningless once hasVariants is true — see product.service.ts).
  // No selection yet (ambiguous, more than one variant, none chosen) is
  // treated the same as out of stock for this purpose: Add to Cart
  // must never be enabled until a full, real combination is chosen.
  const outOfStock = product.hasVariants ? !selectedVariant || selectedVariant.stockQuantity <= 0 : isOutOfStockForCart(product);
  const displayPrice = product.hasVariants ? (selectedVariant ? selectedVariant.price : null) : product.price;
  const stockLabel = product.hasVariants ? (selectedVariant ? (selectedVariant.stockQuantity > 0 ? "In Stock" : "Out of Stock") : "Select options to see availability") : product.stockStatus;
  const stockClass = stockLabel === "Low Stock" ? "product-details__stock--low" : stockLabel === "Out of Stock" ? "product-details__stock--out" : "";

  return `
    <section class="container product-details">
      <nav class="product-details__breadcrumb" aria-label="Breadcrumb">
        ${breadcrumbTrail
          .map((crumb, index) =>
            index === breadcrumbTrail.length - 1
              ? `<span aria-current="page">${escapeHtml(crumb.name)}</span>`
              : `<a href="${crumb.url}">${escapeHtml(crumb.name)}</a><span aria-hidden="true"> / </span>`
          )
          .join("")}
      </nav>

      <div class="product-details__layout">
        ${renderGallery(product, selectedVariant)}

        <div class="product-details__info">
          <p class="product-details__category">${product.category}</p>
          <h1 class="product-details__title">${product.name}</h1>
          ${product.productType === "DIGITAL" ? `<span class="badge product-details__digital-badge">Digital Download</span>` : ""}
          ${product.isPreorder ? `<span class="badge product-card__badge--preorder">Preorder</span>` : ""}

          <div class="product-details__price-row" data-variant-price-row>
            ${
              product.hasVariants
                ? displayPrice !== null
                  ? `<span class="product-details__price">R${displayPrice.toFixed(2)}</span>`
                  : product.variantPriceRange
                    ? `<span class="product-details__price">From R${product.variantPriceRange.min.toFixed(2)}</span>`
                    : `<span class="product-details__price">Select options</span>`
                : `
            <span class="product-details__price">R${product.price.toFixed(2)}</span>
            ${product.oldPrice ? `<span class="product-details__old-price">R${product.oldPrice.toFixed(2)}</span>` : ""}
            ${product.discountLabel ? `<span class="badge">${product.discountLabel}</span>` : ""}
            `
            }
          </div>
          ${deliveryLineText ? `<p class="product-details__delivery-line" data-product-delivery-line>${deliveryLineText}</p>` : ""}

          ${renderVariantSelector(product, initialSelection)}

          ${
            product.isPreorder
              ? `<p class="product-details__preorder-note">${preorderAvailabilityText(product.preorderReleaseAt)}</p>`
              : `<p class="product-details__stock ${stockClass}" data-variant-stock-label>${stockLabel}</p>`
          }
          ${
            /* Milestone 188A, Part L: only ever this SPECIFIC variant's
               own ISBN — never falls back to a different edition's, and
               never shown at all when the selected variant has none.
               Kept live-updated on selection change by app.js's own
               handleSelectVariantOption(). */
            selectedVariant?.isbn ? `<p class="product-details__isbn" data-variant-isbn-display>ISBN: ${escapeHtml(selectedVariant.isbn)}</p>` : `<p class="product-details__isbn" data-variant-isbn-display hidden></p>`
          }
          ${renderPreorderDiscountOffer(product, preorderDiscountPercent, preorderMinimumEligibleSubtotal)}
          <p class="product-details__short-desc">${product.shortDescription}</p>

          <!--
            Purchase area (Version 7, Milestone 168C): 1. Quantity + Add
            to Cart, 2. Add to Wishlist, 3. Gift Wrapping (when
            eligible), 4. Secure payment options, 5. Delivery/Returns
            information, in that order.
          -->
          <div class="product-details__purchase-row">
            <div class="product-details__quantity">
              <span id="productQuantityLabel">Quantity</span>
              <div class="quantity-selector" ${
                product.productType !== "DIGITAL" && !product.isPreorder
                  ? `data-max-quantity="${product.hasVariants ? (selectedVariant ? selectedVariant.stockQuantity : 0) : product.stockQuantity ?? ""}"`
                  : ""
              }>
                <button type="button" class="quantity-selector__btn" data-action="qty-decrease" aria-label="Decrease quantity" ${outOfStock ? "disabled" : ""}>&minus;</button>
                <input type="number" class="quantity-selector__input" value="1" min="1" readonly aria-labelledby="productQuantityLabel" ${outOfStock ? "disabled" : ""} />
                <button type="button" class="quantity-selector__btn" data-action="qty-increase" aria-label="Increase quantity" ${outOfStock ? "disabled" : ""}>&plus;</button>
              </div>
            </div>
            ${
              product.hasVariants && !selectedVariant
                ? `<button type="button" class="btn btn--primary product-details__add-to-cart" disabled aria-disabled="true" data-variant-add-to-cart>Select Options</button>`
                : outOfStock
                  ? `<button type="button" class="btn btn--primary product-details__add-to-cart" disabled aria-disabled="true" data-variant-add-to-cart>Out of Stock</button>`
                  : `
            <button
              type="button"
              class="btn btn--primary product-details__add-to-cart"
              data-action="add-to-cart"
              data-variant-add-to-cart
              data-product-id="${product.id}"
              data-slug="${product.slug}"
              data-name="${product.name}"
              data-price="${selectedVariant ? selectedVariant.price : product.price}"
              data-image="${(selectedVariant && selectedVariant.imageUrl) || product.image}"
              data-product-type="${product.productType || "PHYSICAL"}"
              data-is-preorder="${product.isPreorder ? "true" : "false"}"
              data-preorder-release-at="${product.preorderReleaseAt || ""}"
              ${selectedVariant ? `data-variant-id="${selectedVariant.id}" data-variant-label="${escapeHtml(buildVariantLabel(selectedVariant.optionValues, product.variantOptions))}"` : ""}
            >
              ${product.isPreorder ? "Add Preorder to Cart" : "Add to Cart"}
            </button>
            `
            }
          </div>
          ${
            product.productType !== "DIGITAL"
              ? `<p class="product-details__trust-line" data-product-trust-line>Secure payment with PayFast &middot; Dispatched in 1 to 2 days &middot; Easy returns</p>
                 <p class="product-details__group-line">Buying for a class or church group? <a href="/schools">Ask for a group quote</a></p>`
              : ""
          }
          ${
            outOfStock && product.productType !== "DIGITAL"
              ? `
          <button type="button" class="btn btn--secondary btn--block" data-action="notify-when-in-stock" data-product-id="${product.id}">
            Notify Me When Available
          </button>
          <p class="form-banner" data-stock-alert-banner hidden></p>
          `
              : ""
          }

          <button
            type="button"
            class="btn btn--secondary btn--block product-details__wishlist-btn ${wishlisted ? "is-active" : ""}"
            data-action="toggle-wishlist"
            data-product-id="${product.id}"
            data-slug="${product.slug}"
            data-name="${product.name}"
            data-price="${product.price}"
            data-image="${product.image}"
            data-category="${product.category}"
            aria-pressed="${wishlisted}"
          >
            <span aria-hidden="true">${wishlisted ? "&#9829;" : "&#9825;"}</span> ${wishlisted ? "Remove from Wishlist" : "Add to Wishlist"}
          </button>

          ${product.productType !== "DIGITAL" ? renderGiftWrapOption() : ""}

          ${renderPaymentMethodsBlock()}

          ${product.productType !== "DIGITAL" ? renderProductDeliveryAccordion(deliverySettings) : ""}

          ${renderProductMarketplaceBlock()}

          <div class="product-details__meta">
            ${product.paperSize ? `<p><strong>Size:</strong> ${product.paperSize}</p>` : ""}
            ${product.pageCount ? `<p><strong>Pages:</strong> ${product.pageCount}</p>` : ""}
            ${product.binding ? `<p><strong>Binding:</strong> ${product.binding}</p>` : ""}
            <p><strong>Age Range:</strong> ${product.ageRange}</p>
            <p><strong>Tags:</strong> ${product.tags.join(", ")}</p>
          </div>
        </div>
      </div>

      <div class="product-details__description">
        <h2>Product Description</h2>
        <div class="product-details__description-content">${resolveDescriptionHtml(product.description)}</div>

        <h3>Features</h3>
        <ul class="product-details__features">
          ${product.features.map((feature) => `<li>${feature}</li>`).join("")}
        </ul>

        ${renderGoodFor(product)}
        ${product.productType === "DIGITAL" ? renderDigitalDownloadNote(product) : ""}
        ${renderSupportNote()}
      </div>

      ${renderProductReviewsSection(product, reviewData)}

      ${seoContent?.bundleLink && products.some(item => item.slug === seoContent.bundleLink.slug)
        ? `<p class="section">Prefer a set? <a href="/product/${escapeHtml(seoContent.bundleLink.slug)}/">${escapeHtml(seoContent.bundleLink.label)}</a></p>`
        : ""}
      ${renderRelatedProducts(product, products)}
    </section>
  `;
}
