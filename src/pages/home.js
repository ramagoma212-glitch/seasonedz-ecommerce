// Homepage. Version 7, Milestone 150 full redesign: hero, "Hi,
// Friend" editorial intro, New Releases, a larger Best Seller
// feature, Digital Colouring Books, marketplace links, Google Reviews
// (hidden until a verified link exists), FAQ accordion and newsletter
// signup. General customer-journey and section-flow inspiration only
// from the Coco Wyo homepage — no code, CSS, layout measurements,
// copy, graphics, icons, card design, animation or brand identity
// copied; every asset, product and word below is Seasonedz Group's
// own.
//
// Version 7, Milestone 158: the old "Find Your Creative Journey"
// category-collection section (category cards linking to /shop?
// category=...) was replaced with "Thoughtful Gifts Made With
// Purpose" — see renderGiftingSection() below and data/giftProducts.js.
// Shop category browsing itself is untouched; only this one homepage
// section changed.
//
// Product/category data loads from the backend API where possible,
// falling back to the static data files if it's unavailable — see
// js/api/productsApi.js.

import { renderProductCard } from "../components/productCard.js";
import { renderCategoryCard } from "../components/categoryCard.js";
import { renderMarketplaceHomeSection } from "../components/marketplaceLinks.js";
import { renderGoogleReviewsSection } from "../components/googleReviews.js";
import { renderHomeFaqSection } from "../components/homeFaqAccordion.js";
import { renderNewsletterSection } from "../components/newsletterSignup.js";
import { isInWishlist } from "../js/wishlist.js";
import { getDetailImageUrl } from "../js/imageTransforms.js";
import { withBase } from "../js/paths.js";
import { getCatalog } from "../js/api/productsApi.js";
import { GIFT_PRODUCTS } from "../data/giftProducts.js";
import { renderExpandableGrid } from "../components/expandableGrid.js";
import { renderProductGridSkeleton, renderBestSellerSkeleton } from "../components/skeleton.js";
import { isPrerendered } from "../js/prerendered.js";

// Exact order requested for the New Releases section.
const NEW_RELEASE_SLUGS = [
  "abc-colouring-book-for-kids-with-fun-facts",
  "little-hands-big-faith-new-testament-bible-colouring-book",
  "little-hands-big-faith-old-testament-bible-colouring-book",
];

// Version 7, Milestone 167: shorter homepage-only card titles — the
// real database name (and the product page's own <h1>/SEO title) stays
// the long, descriptive version everywhere else; this is purely what
// renders inside a homepage card via productCard.js's displayTitle
// option. Keyed by slug so it's easy to extend to a future product
// without touching the render functions themselves.
const HOMEPAGE_SHORT_TITLES = {
  "abc-colouring-book-for-kids-with-fun-facts": "ABC Colouring Book for Kids",
  "little-hands-big-faith-new-testament-bible-colouring-book": "New Testament Bible Colouring Book",
  "little-hands-big-faith-old-testament-bible-colouring-book": "Old Testament Bible Colouring Book",
  "mindfulness-colouring-book-for-adults": "Mindfulness Colouring Book",
};

const BEST_SELLER_SLUG = "abc-colouring-book-for-kids-with-fun-facts";

// Version 7, Milestone 158: how many gift cards show before "View
// More" — see renderGiftingSection() below.
// Version 7, Milestone 171B.0: lowered from 3 to 2 — the real-world
// requirement changed from "hide overflow beyond 3" to "phones only
// ever show 2 up front, everything reveals via View More." Desktop/
// tablet are unaffected (CSS forces every card visible there
// regardless of this count — see layout.css/responsive.css's own
// `[hidden]` override comments), so this only changes mobile. Now
// shared by all three expandable homepage grids (New Releases,
// Thoughtful Gifts, Digital Colouring Books), not just Gifts.
const MOBILE_INITIAL_VISIBLE_COUNT = 2;

// Version 7, Milestone 150/167: none of these four digital editions
// exist as real product records yet (re-checked for Milestone 167: no
// Prisma field, column, ProductType.DIGITAL row matching any of these,
// or data resembling a purchasable digital product anywhere in the
// backend schema/data). Rather than invent a price, file size, page
// count or a non-functional Add to Cart button, each shows the real
// physical book's own cover (sourceSlug, for visual identification
// only — never linked as if it were the digital product's page),
// "Coming Soon" and a "Notify Me" action that scrolls to the real
// newsletter form. Order matches DIGITAL homepage presentation order;
// sourceSlug points at the real physical product whose cover/identity
// this future digital edition will share.
const DIGITAL_COMING_SOON = [
  { title: "ABC Colouring Book Digital Edition", sourceSlug: "abc-colouring-book-for-kids-with-fun-facts", description: "The digital PDF edition of our ABC alphabet tracing and early learning activity book." },
  { title: "Mindfulness Colouring Book Digital Edition", sourceSlug: "mindfulness-colouring-book-for-adults", description: "The digital PDF edition of our calming, nature-inspired mindfulness colouring book for adults." },
  { title: "New Testament Bible Colouring Book Digital Edition", sourceSlug: "little-hands-big-faith-new-testament-bible-colouring-book", description: "The digital PDF edition of our New Testament Bible colouring book for kids." },
  { title: "Old Testament Bible Colouring Book Digital Edition", sourceSlug: "little-hands-big-faith-old-testament-bible-colouring-book", description: "The digital PDF edition of our Old Testament Bible colouring book for kids." },
];

function renderHiFriendSection() {
  return `
    <section class="section container">
      <div class="hi-friend">
        <h2 class="hi-friend__heading">Hi, friend!</h2>
        <div class="hi-friend__body">
          <p>We believe creativity can make learning, faith and quiet time feel more meaningful.</p>
          <p>Our books help children trace letters, discover new facts and explore Bible stories, while our mindfulness pages give adults a calm moment to slow down.</p>
          <p>Every Seasonedz book is created with care for families, classrooms, churches and anyone who enjoys learning through creativity.</p>
        </div>
      </div>
    </section>
  `;
}

// Milestone 196 (internal linking): a real, crawlable route from the
// homepage into the 5 real /category/:slug pages — reuses the exact
// same categoryCard.js component and .category-grid CSS the existing
// /categories page already uses (both already responsive-tested at
// every breakpoint, see layout.css's own comment on .category-grid),
// rather than inventing new markup/styling. Excludes any zero-product
// category (matches categories.js's own productCount > 0 filter — a
// category with nothing in it gets no card and no link anywhere).
// Category order already matches the priority the brief asked for
// (Kids, Bible, Mindfulness, Markers and Crayons, Bundles), since the
// API already returns categories in that same real sortOrder.
function renderCategoriesSection(categories) {
  const items = categories.filter((category) => category.productCount > 0);
  if (!items.length) return "";

  return `
    <section class="section container">
      <div class="section__header">
        <h2 id="home-categories-heading">Shop by Category</h2>
        <p>Find the right colouring books and creative supplies for your family, classroom or church.</p>
      </div>
      <div class="category-grid">
        ${items.map((category, index) => renderCategoryCard(category, { eager: index < 3 })).join("")}
      </div>
    </section>
  `;
}

// Version 7, Milestone 171B.0: now uses the same renderExpandableGrid
// mechanism as Digital Colouring Books (components/expandableGrid.js)
// instead of always rendering all 3 cards directly — mobile phones
// only ever needed 2 up front, revealed the rest on tap. Desktop/
// tablet force every card visible regardless via CSS (see
// layout.css's own comment on `.home-3col-grid > [hidden]`), so this
// change is mobile-only in its visible effect despite touching the
// shared render path.
function renderNewReleasesSection(products) {
  const byslug = new Map(products.map((product) => [product.slug, product]));
  const items = NEW_RELEASE_SLUGS.map((slug) => byslug.get(slug)).filter(Boolean);
  if (!items.length) return "";

  return `
    <section class="section container">
      <div class="section__header">
        <h2 id="new-releases-heading">New Releases</h2>
        <p>Fresh books created for learning, faith and meaningful creative time.</p>
      </div>
      ${renderExpandableGrid({
        items,
        renderItem: (product, index, { hiddenExtra }) =>
          renderProductCard(product, { eager: index === 0, showViewLink: true, displayTitle: HOMEPAGE_SHORT_TITLES[product.slug], hiddenExtra }),
        gridId: "new-releases-grid",
        gridClass: "product-grid new-releases-grid home-3col-grid",
        scrollTargetId: "new-releases-heading",
        initialVisibleCount: MOBILE_INITIAL_VISIBLE_COUNT,
      })}
    </section>
  `;
}

// Version 7, Milestone 167: heading/supporting-line text below is
// deliberately literal, not derived from HOMEPAGE_SHORT_TITLES — the
// brief specifies this section's own exact short heading ("...with Fun
// Facts") and supporting line, distinct from New Releases' own shorter
// card title for the same product. If BEST_SELLER_SLUG above is ever
// pointed at a different product, this heading/line must be updated
// together with it (same manual-update relationship the previous
// version of this section already had with its own bespoke copy).
function renderBestSellerSection(products) {
  const product = products.find((item) => item.slug === BEST_SELLER_SLUG);
  if (!product) return "";

  const wishlisted = isInWishlist(product.id);

  return `
    <section class="section container">
      <div class="section__header">
        <h2>Our Best Seller</h2>
      </div>
      <div class="best-seller">
        <div class="best-seller__media">
          <img
            src="${getDetailImageUrl(product.image)}"
            data-original-src="${product.image}"
            alt="${product.name}"
            width="600"
            height="600"
            loading="lazy"
            decoding="async"
          />
        </div>
        <div class="best-seller__info">
          <h3 class="best-seller__title">ABC Colouring Book for Kids with Fun Facts</h3>
          <p class="best-seller__text">A4 alphabet tracing and early learning activity book.</p>
          <p class="best-seller__price">R${product.price.toFixed(2)}</p>
          <div class="best-seller__actions">
            <a class="btn btn--primary" href="/product/${product.slug}">View the Book</a>
            <button
              type="button"
              class="btn btn--secondary"
              data-action="add-to-cart"
              data-product-id="${product.id}"
              data-slug="${product.slug}"
              data-name="${product.name}"
              data-price="${product.price}"
              data-image="${product.image}"
              data-product-type="${product.productType || "PHYSICAL"}"
              data-is-preorder="${product.isPreorder ? "true" : "false"}"
              data-preorder-release-at="${product.preorderReleaseAt || ""}"
            >${product.isPreorder ? "Add Preorder to Cart" : "Add to Cart"}</button>
            <button
              type="button"
              class="best-seller__wishlist ${wishlisted ? "is-active" : ""}"
              data-action="toggle-wishlist"
              data-product-id="${product.id}"
              data-slug="${product.slug}"
              data-name="${product.name}"
              data-price="${product.price}"
              data-image="${product.image}"
              data-category="${product.category}"
              aria-pressed="${wishlisted}"
              aria-label="${wishlisted ? `Remove ${product.name} from wishlist` : `Add ${product.name} to wishlist`}"
            >${wishlisted ? "&#9829; Wishlisted" : "&#9825; Add to Wishlist"}</button>
          </div>
        </div>
      </div>
    </section>
  `;
}

// Version 7, Milestone 158: one gift card. wrappedImage is presentation
// only — the card's own link always points at the real product route
// (never a fake gift-only route), and .card__image's existing
// site-wide `object-fit: contain` (components.css) already guarantees
// the wrapped photo, ribbon and gift tag are never cropped, same as
// every other product photo. No "Choose Gift Options" button: inspected
// productDetails.js and found no optional paid gift-wrapping selector
// exists there yet (see this milestone's own report) — showing one
// here would be a non-functional button, which the brief explicitly
// forbids.
function renderGiftCard(entry, product, { hiddenCard = false } = {}) {
  return `
    <article class="card product-card gift-card"${hiddenCard ? " hidden" : ""} data-gift-card${hiddenCard ? ' data-gift-card-extra="true"' : ""}>
      <div class="product-card__media">
        <a href="/product/${product.slug}">
          <img
            class="card__image"
            src="${withBase(entry.wrappedImage)}"
            alt="${entry.alt}"
            width="400"
            height="400"
            loading="lazy"
            decoding="async"
          />
        </a>
      </div>
      <div class="card__body product-card__body">
        <h3 class="card__title">
          <a href="/product/${product.slug}">${entry.title}</a>
        </h3>
        <p class="product-card__desc">${entry.description}</p>
        <p class="gift-card__notice">Optional gift wrapping available.</p>
        <div class="product-card__actions">
          <a class="btn btn--primary btn--sm" href="/product/${product.slug}">View Product</a>
        </div>
      </div>
    </article>
  `;
}

// Version 7, Milestone 158: replaces the old "Find Your Creative
// Journey" category-collection section. Each GIFT_PRODUCTS entry is
// only ever shown when its productSlug resolves to a real, ACTIVE
// product in the live catalogue — never a fake/duplicate product, and
// never a hard-coded route independent of the real product record.
// Reusable "View More" pattern: shows the first MOBILE_INITIAL_VISIBLE_COUNT
// cards, hides the rest (plain `hidden` attribute; CSS forces every
// card visible again at 768px+ regardless — see responsive.css's own
// comment), and only renders the toggle button at all once there are
// genuinely more than MOBILE_INITIAL_VISIBLE_COUNT real gift products
// to reveal. Version 7, Milestone 171B.0: with the threshold now 2
// (was 3), today's real 3 gift products DO trigger the button — see
// that constant's own comment for why.
function renderGiftingSection(products) {
  const bySlug = new Map(products.map((product) => [product.slug, product]));
  const entries = GIFT_PRODUCTS.map((entry) => ({ entry, product: bySlug.get(entry.productSlug) })).filter(({ product }) => Boolean(product));

  if (entries.length === 0) return "";

  const hasMore = entries.length > MOBILE_INITIAL_VISIBLE_COUNT;

  const cards = entries
    .map(({ entry, product }, index) => renderGiftCard(entry, product, { hiddenCard: index >= MOBILE_INITIAL_VISIBLE_COUNT }))
    .join("");

  return `
    <section class="section container gifting-section">
      <div class="section__header">
        <h2 id="gifting-section-heading">Thoughtful Gifts Made With Purpose</h2>
        <p>Choose a meaningful colouring book for someone special. Optional gift wrapping can be added before completing your purchase.</p>
        <p class="gifting-section__disclosure">Gift wrapping is optional and charged separately.</p>
        <p><a href="/christmas-gift-guide">See our Christmas gift guide, sorted by price</a></p>
      </div>
      <div class="product-grid gifting-grid" id="gifting-grid">
        ${cards}
      </div>
      ${
        hasMore
          ? `
        <div class="gifting-section__view-more">
          <button
            type="button"
            class="btn btn--secondary"
            data-action="toggle-gift-view-more"
            aria-expanded="false"
            aria-controls="gifting-grid"
          >View More</button>
        </div>
      `
          : ""
      }
    </section>
  `;
}

// Version 7, Milestone 167: one "Coming Soon" placeholder card, built
// from the SAME classes renderProductCard() uses (.card.product-card,
// .product-card__media, .card__image, .card__body.product-card__body,
// .card__title, .product-card__desc, .product-card__actions, .btn) so
// it inherits identical grid width/card size/image area/padding/
// border/radius/shadow/title/description/action-area/button sizing
// and responsive behaviour from the exact same CSS New Releases uses —
// per this milestone's own "shared card shell" requirement — without
// forcing renderProductCard() itself to grow a non-purchasable-product
// branch. Never wrapped in a product link: no real digital product
// page exists yet to send a customer to.
function renderDigitalComingSoonCard(entry, sourceProduct, { hiddenExtra = false } = {}) {
  const image = sourceProduct ? getDetailImageUrl(sourceProduct.image) : withBase("/images/product-1.jpg");
  const alt = sourceProduct ? `${sourceProduct.name} (physical book cover, shown for the upcoming digital edition)` : entry.title;

  return `
    <article class="card product-card"${hiddenExtra ? ' hidden data-extra-card="true"' : ""}>
      <div class="product-card__media">
        <img class="card__image" src="${image}" alt="${alt}" width="400" height="400" loading="lazy" decoding="async" />
        <div class="product-card__badges">
          <span class="badge digital-card__badge">Coming Soon</span>
        </div>
      </div>
      <div class="card__body product-card__body">
        <p class="product-card__category">Digital PDF Edition</p>
        <h3 class="card__title">${entry.title}</h3>
        <p class="product-card__desc">${entry.description}</p>
        <div class="product-card__actions">
          <button type="button" class="btn btn--secondary btn--sm" data-action="scroll-to-newsletter">Notify Me</button>
        </div>
      </div>
    </article>
  `;
}

// Version 7, Milestone 152/167: if real, active DIGITAL product
// records now exist (getCatalog() only ever returns ACTIVE/
// OUT_OF_STOCK products — see backend/product.service.ts's own
// VISIBLE_STATUSES), show them as real product cards, same shared
// shell and same expandable-grid mechanism as the placeholder branch
// below. Until the owner creates one, `digitalProducts` is always
// empty and this falls back to the honest "Coming Soon" + "Notify Me"
// placeholders — never a fake price or a non-functional Add to Cart
// button for a title that doesn't exist yet.
function renderDigitalSection(digitalProducts = [], allProducts = []) {
  if (digitalProducts.length > 0) {
    return `
      <section class="section container">
        <div class="section__header">
          <h2 id="digital-section-heading">Digital Colouring Books</h2>
          <p>Download, print and start creating at home, in class or at church.</p>
        </div>
        ${renderExpandableGrid({
          items: digitalProducts,
          renderItem: (product, index, { hiddenExtra }) => renderProductCard(product, { displayTitle: HOMEPAGE_SHORT_TITLES[product.slug], hiddenExtra }),
          gridId: "digital-grid",
          gridClass: "product-grid digital-grid home-3col-grid",
          scrollTargetId: "digital-section-heading",
          initialVisibleCount: MOBILE_INITIAL_VISIBLE_COUNT,
        })}
      </section>
    `;
  }

  const bySlug = new Map(allProducts.map((product) => [product.slug, product]));

  return `
    <section class="section container">
      <div class="section__header">
        <h2 id="digital-section-heading">Digital Colouring Books</h2>
        <p>Download, print and start creating at home, in class or at church.</p>
      </div>
      ${renderExpandableGrid({
        items: DIGITAL_COMING_SOON,
        renderItem: (entry, index, { hiddenExtra }) => renderDigitalComingSoonCard(entry, bySlug.get(entry.sourceSlug), { hiddenExtra }),
        gridId: "digital-grid",
        gridClass: "product-grid digital-grid home-3col-grid",
        scrollTargetId: "digital-section-heading",
        initialVisibleCount: MOBILE_INITIAL_VISIBLE_COUNT,
      })}
    </section>
  `;
}

// Milestone 190B, Part H/I: the four sections below are the ONLY part
// of the homepage that ever depended on getCatalog() — every other
// section (hero, Hi Friend, marketplace, Google Reviews, FAQ,
// newsletter) is, and always was, static markup with no data
// dependency of its own. Previously the whole page waited for
// getCatalog() before returning ANY html, so a slow/cold Render
// response delayed the hero itself, right along with the parts that
// genuinely needed the network. Each one now renders a real skeleton
// synchronously (stable ids below), and hydrateCatalogueSections()
// fetches the catalogue exactly once (getCatalog()'s own page-lifetime
// cache, unchanged) and replaces only these four containers' innerHTML
// once it resolves — the rest of the page, its scroll position and
// every other section's own event listeners are never touched. A null
// check on each id (rather than a navigation-epoch guard) is enough
// correctness here: if the customer has already navigated away by the
// time this resolves, router.js has already replaced #main-content
// wholesale and these ids simply no longer exist, so each assignment
// safely no-ops. getCatalog() itself never rejects (falls back to
// static data internally — see productsApi.js's own header comment),
// so Part J's "API failure must never blank the homepage" requirement
// holds structurally: there is no failure path here to handle.
// Deliberately no heading here — each real section below (still fully
// self-contained, unchanged from before this milestone) renders its
// own "section class=section container" wrapper AND heading once
// hydrated, exactly as it always has; duplicating that heading into
// the pre-hydration skeleton would leave two of the same <h2> in the
// DOM for the brief window before outerHTML replaces this whole div.
// The section__header-shaped skeleton block below still reserves
// roughly the right vertical space (Part G's CLS goal) without
// pretending to show real heading text early.
//
// Deliberately a generic ".product-grid" only, never the real section's
// own grid class (e.g. "new-releases-grid"/"gifting-grid"/"digital-grid")
// — an earlier version passed the real class through for slightly
// closer skeleton sizing, but that let the skeleton's own placeholder
// satisfy a `.new-releases-grid`-style selector before real content
// ever arrived, breaking tests/smoke/homeSections.spec.js's own
// (correct) "wait for the real grid, then check section order"
// assumption. `.product-grid` alone still reserves roughly the right
// grid shape (Part G's own "roughly right," not pixel-perfect,
// standard — same as every other skeleton in this app); only the real,
// hydrated markup below ever carries the section-specific class.
function renderCatalogueSectionSkeleton(id) {
  return `
    <section class="section container" id="${id}" aria-hidden="true">
      <div class="skeleton-block skeleton-heading"></div>
      <div class="product-grid">${renderProductGridSkeleton(3)}</div>
    </section>
  `;
}

function hydrateCatalogueSections() {
  void getCatalog().then(({ products, categories }) => {
    const categoriesEl = document.getElementById("home-categories");
    if (categoriesEl) categoriesEl.outerHTML = renderCategoriesSection(categories);

    const newReleasesEl = document.getElementById("home-new-releases");
    if (newReleasesEl) newReleasesEl.outerHTML = renderNewReleasesSection(products);

    const bestSellerEl = document.getElementById("home-best-seller");
    if (bestSellerEl) bestSellerEl.outerHTML = renderBestSellerSection(products);

    const giftingEl = document.getElementById("home-gifting");
    if (giftingEl) giftingEl.outerHTML = renderGiftingSection(products);

    const digitalEl = document.getElementById("home-digital");
    if (digitalEl) digitalEl.outerHTML = renderDigitalSection(products.filter((product) => product.productType === "DIGITAL"), products);
  });
}

export function renderHome() {
  // Milestone 213: with real content already on screen (or at build
  // time), render the whole page at once; the loading placeholders below
  // would only replace finished sections with empty ones.
  if (isPrerendered()) return getCatalog().then(renderCompleteHome);

  // Fire-and-forget: kicked off before returning so the fetch starts in
  // the same tick as this render, same "no wasted time" reasoning as
  // every skeleton elsewhere in this app — see router.js's own comment.
  // Safe to call even though the DOM nodes it eventually patches don't
  // exist yet: by the time getCatalog() actually resolves (a real
  // network round trip), router.js has already synchronously written
  // the string this function returns into #main-content.
  hydrateCatalogueSections();

  return renderHomePage({
    categories: renderCatalogueSectionSkeleton("home-categories"),
    newReleases: renderCatalogueSectionSkeleton("home-new-releases"),
    bestSeller: `
    <section class="section container" id="home-best-seller" aria-hidden="true">
      <div class="skeleton-block skeleton-heading"></div>
      ${renderBestSellerSkeleton()}
    </section>`,
    gifting: renderCatalogueSectionSkeleton("home-gifting"),
    digital: renderCatalogueSectionSkeleton("home-digital"),
  });
}

function renderCompleteHome({ products, categories }) {
  return renderHomePage({
    categories: renderCategoriesSection(categories),
    newReleases: renderNewReleasesSection(products),
    bestSeller: renderBestSellerSection(products),
    gifting: renderGiftingSection(products),
    digital: renderDigitalSection(products.filter((product) => product.productType === "DIGITAL"), products),
  });
}

function renderHomePage(sections) {
  return `
    <section class="container">
      <div class="hero">
        <!--
          Version 7, Milestone 149/150: owner-approved product photo
          banner. The empty space is on the LEFT third of the image,
          so .hero__content (DOM-first) is the box positioned there on
          desktop; .hero__image (DOM-second) is the visual banner.
          Putting content first in the DOM means the mobile layout
          (where .hero__content goes back to normal static flow, see
          responsive.css) stacks text above the image for free, with
          no flex order property needed.

          Milestone 213: the two buttons used to open the same page. They
          now serve the two kinds of customer this business has: people
          buying for themselves, and groups wanting a quote.
        -->
        <div class="hero__content">
          <p class="hero__eyebrow">Learning, faith and calm through creativity</p>
          <h1 class="hero__title">Colouring Books Made With Purpose</h1>
          <p class="hero__subtitle">
            Explore educational colouring books for children, Bible activity
            books, mindfulness colouring for adults and creative supplies
            made for meaningful screen-free moments.
          </p>
          <div class="hero__actions">
            <a class="btn btn--primary" href="/shop">Shop Colouring Books</a>
            <a class="btn btn--secondary" href="/schools">School &amp; Church Orders</a>
          </div>
        </div>
        <!--
          This is the homepage's LCP candidate (large, first visual
          element) — eager loading + fetchpriority="high", and
          preloaded in index.html's own <head>, so nothing here ever
          lazy-loads or waits on JavaScript to appear. width/height are
          the source file's true dimensions (2078x757); .hero__image's
          own CSS keeps width:100% with height:auto (never
          object-fit:cover), so the full banner — including the
          product photography on the right — always renders at its
          real proportions, never stretched or cropped. Wrapped in
          <picture> (currently one source) so a future mobile-specific
          crop can be added as a <source media="(max-width: ...)">
          without any markup restructuring.
        -->
        <picture>
          <img
            class="hero__image"
            src="${withBase("/images/home/seasonedz-group-educational-colouring-books-hero.webp")}"
            srcset="${withBase("/images/home/seasonedz-group-educational-colouring-books-hero-800.webp")} 800w, ${withBase("/images/home/seasonedz-group-educational-colouring-books-hero-1200.webp")} 1200w, ${withBase("/images/home/seasonedz-group-educational-colouring-books-hero.webp")} 2078w"
            sizes="(min-width: 1200px) 1168px, calc(100vw - 32px)"
            alt="Seasonedz Group educational colouring books, Bible colouring books, mindfulness book, acrylic markers and rotating crayons."
            width="2078"
            height="757"
            loading="eager"
            fetchpriority="high"
          />
        </picture>
      </div>
    </section>

    ${renderHiFriendSection()}
    ${sections.categories}
    ${sections.newReleases}
    ${sections.bestSeller}
    ${sections.gifting}
    ${sections.digital}
    ${renderMarketplaceHomeSection()}
    ${renderGoogleReviewsSection()}
    ${renderHomeFaqSection()}
    ${renderNewsletterSection()}
  `;
}
