// Path-based router (Version 7, Milestone 88A — migrated from the
// original hash router). Each page module exports a render(params)
// function that returns an HTML string. The router swaps that string
// into #main-content whenever the URL path changes, so every page
// listed in the folder structure is already reachable, even the ones
// that are still placeholders.
//
// Milestone 2 extends the original exact-match router with:
//  - dynamic segments, e.g. "/product/:slug" -> { slug: "..." }
//  - a query string, e.g. "/shop?category=bundles" -> params.query
// Pages that don't need params simply ignore the argument.
//
// Milestone 7 adds a `title` per route, set on document.title on every
// render — simple SEO/UX basics, not the fuller meta/OG/sitemap work
// planned for Milestone 8.
//
// Milestone 16 (Version 2 frontend/backend integration) allows a
// render(params) function to return either a string (as before) or a
// Promise<string> — needed by any page that now fetches from the
// backend API (product pages, order confirmation, order tracking).
// The router awaits either shape the same way, so pages that don't
// need async data don't have to change at all.
//
// Version 6, Milestone 48 adds an optional `description` per route,
// applied via js/seo.js alongside `title` on every navigation — a
// route without one falls back to the site's own default description
// (see seo.js), never stale text left over from a previous page. Pages
// whose content depends on async data (currently just Product
// details) call setPageMeta()/setPageStructuredData() again themselves
// once they know more, overriding these generic defaults.
//
// Version 7, Milestone 88A: migrated from `window.location.hash` to
// real paths via the History API (`pushState`/`popstate`), so each
// page has its own indexable URL (e.g. /shop, /product/:slug) instead
// of every page collapsing to the same URL from a search engine's
// point of view. Two things a hash router got for free now need to be
// added explicitly:
//  - Clicking a real `<a href="/shop">` link normally triggers a full
//    page reload (unlike a `#/shop` link, which never did) — handled
//    below by intercepting same-origin, unmodified link clicks and
//    routing them through navigateTo() instead.
//  - An optional `noindex` per route, applied via js/seo.js — see its
//    own comment for why every navigation sets this explicitly rather
//    than only ever adding it.
// See also js/navigation.js (navigateTo, used by every former
// `window.location.hash = "..."` call site) and .github/workflows/
// deploy.yml's 404.html step (GitHub Pages has no server-side
// rewrites, so a direct visit to a real path needs that fallback).

import { setPageMeta, clearPageStructuredData, capturePageHead, restorePageHead } from "./seo.js";
import { navigateTo, replaceAddress } from "./navigation.js";
import { captureReferralFromUrl } from "./referral.js";
import { isPrerendered, keepPrerendered, forgetPrerendered } from "./prerendered.js";
import {
  renderProductGridSkeleton,
  renderCategoryGridSkeleton,
  renderProductDetailSkeleton,
  renderHomeSkeleton,
  renderAccountSkeleton,
} from "../components/skeleton.js";
import { renderHome } from "../pages/home.js";
import { renderShop } from "../pages/shop.js";
import { renderCategories } from "../pages/categories.js";
import { renderCategoryPage } from "../pages/categoryPage.js";
import { renderProductDetails } from "../pages/productDetails.js";
import { renderSearchResults } from "../pages/searchResults.js";
import { renderCartPage } from "../pages/cartPage.js";
import { renderWishlistPage } from "../pages/wishlistPage.js";
import { renderCheckoutPage } from "../pages/checkoutPage.js";
import { renderOrderConfirmation } from "../pages/orderConfirmation.js";
import { renderPaymentSuccess } from "../pages/paymentSuccess.js";
import { renderPaymentCancelled } from "../pages/paymentCancelled.js";
import { renderPaymentFailed } from "../pages/paymentFailed.js";
import { renderTrackOrder } from "../pages/trackOrder.js";
import { renderAccount } from "../pages/accountPage.js";
import { renderAccountOrderDetail } from "../pages/accountOrderDetail.js";
import { renderForgotPassword } from "../pages/forgotPasswordPage.js";
import { renderResetPassword } from "../pages/resetPasswordPage.js";
import { renderVerifyEmail } from "../pages/verifyEmailPage.js";
import { renderAffiliateApplicationPage } from "../pages/affiliateApplicationPage.js";
import { renderGuestDownloadPage } from "../pages/guestDownloadPage.js";
import { renderAbout } from "../pages/about.js";
import { renderContact } from "../pages/contact.js";
import { renderFaq } from "../pages/faq.js";
import { renderPolicies } from "../pages/policies.js";
import { renderShippingPolicy } from "../pages/shippingPolicy.js";
import { renderReturnsPolicy } from "../pages/returnsPolicy.js";
import { renderPrivacyPolicy } from "../pages/privacyPolicy.js";
import { renderTerms } from "../pages/terms.js";
import { renderCookiesPolicy } from "../pages/cookiesPolicy.js";
import { renderAffiliateTerms } from "../pages/affiliateTerms.js";
import { renderSchools } from "../pages/schools.js";
import { renderFreePrintables } from "../pages/freePrintables.js";
import { renderWholesale } from "../pages/wholesale.js";
import { renderDistributor } from "../pages/distributor.js";
import { renderBlog } from "../pages/blog.js";
import { renderBlogPost } from "../pages/blogPost.js";
import { renderNotFound } from "../pages/notFound.js";
import { renderLazyLoadError } from "../pages/lazyLoadError.js";

// Milestone 190B — FULL WEBSITE PERFORMANCE OPTIMISATION, Part C/AS.
// Every /admin/* page (and only /admin/* pages — every customer-facing
// route above stays a normal static import) is loaded through this one
// helper instead of a top-level `import`. A static import anywhere in
// the app pulls a module into the eagerly-loaded graph regardless of
// which route actually uses it (confirmed empirically: leaving even
// one admin page statically imported elsewhere, e.g. the old
// `import { renderOptionGroupRow } from "../pages/adminProductForm.js"`
// in app.js, was enough to make Vite merge that whole ~37 KB page back
// into the main bundle) — every admin page's own static imports (its
// admin-only API modules, adminGuard.js, etc.) come along with it, so
// converting the ~50 admin routes here is what actually removes that
// code from a customer's initial download, not just router.js's own
// import lines.
//
// `importer` is called fresh on every navigation to that route (not
// memoized here) — the browser's own module cache already makes a
// repeat `import()` of the same specifier resolve instantly without a
// second network request, so there's no need to duplicate that
// caching. `pick` extracts the one render function this route needs
// from the resolved module (several admin routes share one module,
// e.g. adminProductForm.js exports three). On any import failure
// (stale chunk after a redeploy, a network blip — Part AS) this
// returns a safe, friendly retry page instead of leaving the screen
// blank or surfacing a raw chunk filename/stack trace.
function lazyPage(importer, pick) {
  return async (params) => {
    let mod;
    try {
      mod = await importer();
    } catch (error) {
      console.error("[router] Failed to load a page module:", error);
      return renderLazyLoadError();
    }
    return pick(mod)(params);
  };
}

// Version 7, Milestone 92B: an optional `skeleton` per route names an
// entry in SKELETON_RENDERERS below — shown immediately, before
// awaiting the route's render() Promise, for routes whose content
// depends on the async getCatalog() call (Milestone 92A found this,
// not missing image dimensions, was the real cause of the site's high
// CLS: these pages render completely empty until data resolves, then
// suddenly fill with a full grid of cards). A route without one is
// unaffected — most routes render synchronously already and have
// nothing to reserve space for.
const routeDefs = [
  // Version 7, Milestone 171G: fullTitle/description bring the LIVE
  // rendered homepage <title>/meta description in line with the target
  // Google branded search appearance — see js/seo.js's own comment on
  // why the plain `title` field alone (used by every other route)
  // wasn't enough for the homepage specifically.
  {
    pattern: "/",
    render: renderHome,
    title: "Home",
    fullTitle: "Seasonedz Group | Colouring Books & Creative Products",
    description:
      "Shop educational, Bible and mindfulness colouring books, markers, crayons and creative products for kids, families, schools and churches in South Africa.",
    // Milestone 190B, Part H/I: no `skeleton` here anymore —
    // renderHome() is now synchronous (returns a real static shell
    // immediately, with its own per-section skeletons for the parts
    // that still depend on getCatalog() — see home.js's own header
    // comment), so this route's render() never returns a Promise and
    // this router-level skeleton mechanism no longer applies to it.
  },
  {
    pattern: "/shop",
    render: renderShop,
    // Milestone 196: was the generic "Shop" (-> "Shop | Seasonedz
    // Group") — this is the site's one browse-everything page and its
    // most natural non-brand landing candidate for a broad "colouring
    // books" search, so a generic title wasted that. Deliberately
    // different in shape from the homepage's own title ("Seasonedz
    // Group | Colouring Books & Creative Products") — brand-led there,
    // shop-intent-led and category-specific here — so the two never
    // read as duplicates of each other in a SERP.
    title: "Shop Colouring Books, Markers & Crayons",
    // Milestone 204: real Search Console data showed this page at
    // average position 4.08 (top of page 1) across 165 impressions
    // but only 5 clicks (3.03% CTR) over the last 3 months. Same real
    // facts as the description this replaces ("Browse educational
    // colouring books, Bible colouring books, mindfulness colouring
    // books, markers and crayons from Seasonedz Group."), reordered to
    // lead with what's in the range and add the real "ships
    // countrywide in South Africa" claim already used elsewhere on
    // this site, instead of a flat "Browse X, Y, Z" list.
    description: "Educational, Bible and mindfulness colouring books, plus acrylic markers and crayons, shipped countrywide in South Africa by Seasonedz Group.",
    skeleton: "product-grid",
  },
  // Version 7, Milestone 171I: real, path-based category landing pages
  // — see categoryPage.js's own header comment for why this exists
  // (fixes a canonical-tag bug that undermined every category's own
  // ability to rank independently). "Category" here is just the
  // router-level fallback shown for the instant before data loads —
  // renderCategoryPage()'s reused shop.js logic immediately overrides
  // it with the real category name once the catalogue resolves, same
  // pattern as /product/:slug below.
  {
    pattern: "/category/:slug",
    render: renderCategoryPage,
    title: "Category",
    skeleton: "product-grid",
  },
  {
    pattern: "/categories",
    render: renderCategories,
    title: "Categories",
    description: "Shop Seasonedz Group colouring books and creative supplies by category, from kids' colouring books to mindfulness colouring for adults.",
    skeleton: "category-grid",
  },
  { pattern: "/product/:slug", render: renderProductDetails, title: "Product", skeleton: "product-detail" },
  // Version 7, Milestone 88A: noindex below marks routes that are
  // either an internal search results listing (best-practice per
  // Google's own webmaster guidance — never useful as a search
  // result), private to one visitor's session (cart, wishlist), or
  // transactional/order-specific (checkout, order-confirmation, the
  // three payment status pages, track-order) — none of these are
  // pages a search engine should ever surface publicly.
  // No skeleton here even though it shares getCatalog() with /shop:
  // renderSearchResults() returns instantly (no data needed at all)
  // for the common "no search term yet" case, but is still an async
  // function, so a skeleton mapped here would show — and then be
  // replaced by that small static prompt — every time, a worse look
  // than today's plain instant render for that case. Left out of
  // scope for this milestone rather than adding query-aware routing
  // logic just to handle it.
  { pattern: "/search", render: renderSearchResults, title: "Search", noindex: true },
  { pattern: "/cart", render: renderCartPage, title: "Your Cart", noindex: true },
  { pattern: "/wishlist", render: renderWishlistPage, title: "Your Wishlist", noindex: true },
  { pattern: "/checkout", render: renderCheckoutPage, title: "Checkout", noindex: true },
  { pattern: "/order-confirmation", render: renderOrderConfirmation, title: "Order Confirmation", noindex: true },
  { pattern: "/payment-success", render: renderPaymentSuccess, title: "Payment Status", noindex: true },
  { pattern: "/payment-cancelled", render: renderPaymentCancelled, title: "Payment Cancelled", noindex: true },
  { pattern: "/payment-failed", render: renderPaymentFailed, title: "Payment Failed", noindex: true },
  { pattern: "/track-order", render: renderTrackOrder, title: "Track Your Order", noindex: true },
  // Version 7, Milestone 128: customer account foundation — login,
  // registration, and a simple logged-in overview only, no order
  // history yet. noindex like every other visitor-private/account page
  // here (cart, wishlist, checkout, track-order).
  // Milestone 190: skeleton shown immediately while renderAccount()'s
  // GET /api/customers/me (and, if logged out, the auth-providers
  // fetch it triggers) is in flight — see renderCurrentRoute()'s own
  // comment on why this never delays that fetch by even a tick.
  { pattern: "/account", render: renderAccount, title: "My Account", noindex: true, skeleton: "account" },
  // Version 7, Milestone 130: real order history — the backend already
  // scopes every lookup to the logged-in customer's own orders (see
  // backend/src/controllers/customerOrder.controller.ts), so this page
  // never needs to check ownership itself.
  { pattern: "/account/orders/:orderNumber", render: renderAccountOrderDetail, title: "Order Details", noindex: true },
  // Version 7, Milestone 132: forgot/reset password — both logged-out
  // flows, noindex like every other account page. reset-password reads
  // its token from the query string (query.get("token")), not a route
  // param, so the router's flattened { ...params, query } call
  // convention already covers it without any extra pattern segment.
  { pattern: "/account/forgot-password", render: renderForgotPassword, title: "Forgot Password", noindex: true },
  { pattern: "/account/reset-password", render: renderResetPassword, title: "Reset Password", noindex: true },
  // Milestone 189: same query-string-token convention as reset-password
  // above. Logged-out-safe (no requireCustomerAuth anywhere in this
  // flow) — see verifyEmailPage.js's own header comment.
  { pattern: "/account/verify-email", render: renderVerifyEmail, title: "Verify Email", noindex: true },
  // Milestone 198, Part 12: same query-string-token convention as
  // verify-email above — a real outreach recipient clicking the
  // unsubscribe link in a campaign email lands here. Never inside
  // /account (a B2B outreach contact is never a Customer account).
  { pattern: "/unsubscribe", render: lazyPage(() => import("../pages/unsubscribePage.js"), (m) => m.renderUnsubscribePage), title: "Unsubscribe", noindex: true },
  // Version 7, Milestone 176: affiliate application/document
  // verification — logged-in only (the page itself shows a sign-in
  // prompt on a 401, same discipline as accountOrderDetail.js).
  { pattern: "/account/affiliate-application", render: renderAffiliateApplicationPage, title: "Affiliate Programme Application", noindex: true },
  // Version 7, Milestone 152: guest secure-token digital download
  // access — reached only via a one-time emailed link (see
  // guestDownloadPage.js's own comment). noindex like every other
  // account/order-specific page.
  { pattern: "/download/:token", render: renderGuestDownloadPage, title: "Your Digital Downloads", noindex: true },
  {
    // Owner content update (24 August 2026): title/description brought
    // in line with the new owner-approved About page content, see
    // about.js. "About Seasonedz Group" (not "About Us") to match the
    // page's own H1 exactly, per the brief's own suggested SEO title.
    pattern: "/about",
    render: renderAbout,
    title: "About Seasonedz Group",
    description: "A South African creative publishing and growing print business, making educational, Bible and mindfulness colouring books today while building towards print on demand for South African and African creators.",
  },
  {
    pattern: "/contact",
    render: renderContact,
    title: "Contact Us",
    description: "Get in touch with Seasonedz Group for questions about our colouring books, orders, delivery or wholesale enquiries.",
  },
  {
    pattern: "/faq",
    render: renderFaq,
    title: "FAQ",
    description: "Answers to common questions about ordering, delivery, payment and returns at Seasonedz Group.",
  },
  { pattern: "/policies", render: renderPolicies, title: "Policies" },
  {
    pattern: "/shipping-policy",
    render: renderShippingPolicy,
    title: "Shipping Policy",
    // Milestone 205 follow-up: this static snapshot must be kept in
    // sync with config/delivery.js's own fallback constants by hand —
    // the page's own body text already fetches the real, live values
    // (see shippingPolicy.js), but a <head> meta description can't be
    // async, so this one static copy is unavoidable. The original
    // Milestone 205 pass updated the live body text but missed this.
    description: "Delivery available nationwide through The Courier Guy. Locker to Locker R60, Door to Door R90, both free from R350, plus free Customer Collection in Pretoria or Thohoyandou.",
  },
  {
    // Owner content update (24 August 2026): title/description brought
    // in line with the new owner-approved Returns, Refunds and
    // Exchanges Policy, see returnsPolicy.js. Title matches the page's
    // own H1 exactly.
    pattern: "/returns-policy",
    render: renderReturnsPolicy,
    title: "Returns, Refunds and Exchanges Policy",
    description: "How Seasonedz Group handles returns, refunds and exchanges for physical products, books, creative supplies, personalised products and digital products, in line with South African consumer law.",
  },
  {
    // Owner content update (24 August 2026): description added for the
    // new owner-approved Privacy Policy, see privacyPolicy.js. Title
    // already matched the page's own H1 exactly.
    pattern: "/privacy-policy",
    render: renderPrivacyPolicy,
    title: "Privacy Policy",
    description: "How Seasonedz Group collects, uses, stores, shares and protects personal information, in line with the Protection of Personal Information Act, POPIA.",
  },
  {
    // Owner content update (24 August 2026): title/description brought
    // in line with the new owner-approved Terms and Conditions, see
    // terms.js. Title changed from "Terms & Conditions" to "Terms and
    // Conditions" to match the page's own H1 exactly.
    pattern: "/terms",
    render: renderTerms,
    title: "Terms and Conditions",
    description: "The terms and conditions that apply when you browse, create an account, place an order or purchase a digital product from Seasonedz Group.",
  },
  {
    pattern: "/cookies-policy",
    render: renderCookiesPolicy,
    title: "Cookie Policy",
    description: "What cookies and Local Storage Seasonedz Group actually uses, and how to manage your cookie preferences.",
  },
  {
    // Version 7, Milestone 172B.6: a real, indexable legal page (like
    // /terms, /privacy-policy, /cookies-policy above) — not noindex.
    pattern: "/affiliate-terms",
    render: renderAffiliateTerms,
    title: "Affiliate Programme Terms",
    description: "The rules of the Seasonedz Affiliate Programme, including referral discounts, commission rates, payouts, and affiliate responsibilities.",
  },
  {
    pattern: "/schools",
    render: renderSchools,
    title: "Colouring Books for Schools and Sunday Schools",
    description: "Alphabet tracing and Bible colouring books for preschools, schools, aftercares and Sunday schools in South Africa. Ask for a group quote by form or WhatsApp.",
  },
  {
    pattern: "/free-printables",
    render: renderFreePrintables,
    title: "Free Printable Colouring Pages and Tracing Worksheets",
    description: "Print free A4 worksheets: alphabet tracing A to E, counting 1 to 5, a Sunday school story page and a mandala to colour. No sign-up needed.",
  },
  {
    pattern: "/wholesale",
    render: renderWholesale,
    title: "Wholesale Colouring Books in South Africa",
    description: "Stock educational, Bible and mindfulness colouring books, markers and crayons in your bookshop, church shop or gift store. Ask for a wholesale quote.",
  },
  {
    pattern: "/distributor",
    render: renderDistributor,
    title: "Become a Distributor",
    description: "Become a Seasonedz Group distributor and bring our colouring books and creative supplies to your community.",
  },
  {
    pattern: "/christmas-gift-guide",
    render: lazyPage(() => import("../pages/christmasGiftGuide.js"), (m) => m.renderChristmasGiftGuide),
    title: "Christmas Colouring Gifts from R80",
    description: "Colouring gifts for kids, families and adults, sorted by price, R80 to R250. Bible, ABC and mindfulness books, markers and bundles. Delivered across SA.",
    skeleton: "product-grid",
  },
  {
    pattern: "/blog",
    render: renderBlog,
    title: "Colouring Tips and Guides",
    description: "Practical guides for parents, teachers and Sunday school leaders: choosing colouring books by age, alphabet tracing, class planning, markers and more.",
  },
  { pattern: "/blog/:slug", render: renderBlogPost, title: "Blog" },
  // Version 7, Milestones 58-59: admin auth + read-only dashboard.
  // Deliberately not linked from header/footer/any customer
  // navigation — see VERSION_7_ADMIN_AUTH_FOUNDATION_RESULT.md's
  // "Navigation Safety" section. Every render function below checks
  // auth itself (via its own API call) and redirects to /admin/login
  // when not signed in, same as every other async page.
  // Version 7, Milestone 88A: every admin route is noindex — under the
  // old hash router, a fragment-only "URL" like /#/admin/login was
  // never separately fetchable by a crawler (it just rendered the
  // homepage), which accidentally kept admin content out of Google.
  // Real path routing removes that accident, so noindex here is now
  // load-bearing, not just extra caution — never rely on it as the
  // actual security boundary though; requireAdminAuth (server-side
  // session check) remains that.
  { pattern: "/admin/login", render: lazyPage(() => import("../pages/adminLogin.js"), (m) => m.renderAdminLogin), title: "Admin Login", noindex: true },
  // Milestone 179, Part D/B: admin forgotten/reset password and
  // invitation activation — deliberately separate from the customer
  // equivalents (/account/forgot-password, /account/reset-password),
  // never reachable through them. reset-password/activate read their
  // token from the query string, same convention as the customer pages.
  { pattern: "/admin/forgot-password", render: lazyPage(() => import("../pages/adminForgotPasswordPage.js"), (m) => m.renderAdminForgotPassword), title: "Admin Forgot Password", noindex: true },
  { pattern: "/admin/reset-password", render: lazyPage(() => import("../pages/adminResetPasswordPage.js"), (m) => m.renderAdminResetPassword), title: "Admin Reset Password", noindex: true },
  { pattern: "/admin/activate", render: lazyPage(() => import("../pages/adminActivateAccount.js"), (m) => m.renderAdminActivateAccount), title: "Activate Admin Account", noindex: true },
  { pattern: "/admin", render: lazyPage(() => import("../pages/adminHome.js"), (m) => m.renderAdminHome), title: "Admin", noindex: true },
  { pattern: "/admin/orders/:orderNumber", render: lazyPage(() => import("../pages/adminOrderDetail.js"), (m) => m.renderAdminOrderDetail), title: "Admin Order", noindex: true },
  { pattern: "/admin/orders", render: lazyPage(() => import("../pages/adminOrders.js"), (m) => m.renderAdminOrders), title: "Admin Orders", noindex: true },
  { pattern: "/admin/enquiries", render: lazyPage(() => import("../pages/adminEnquiries.js"), (m) => m.renderAdminEnquiries), title: "Admin Enquiries", noindex: true },
  { pattern: "/admin/reviews", render: lazyPage(() => import("../pages/adminReviews.js"), (m) => m.renderAdminReviews), title: "Admin Reviews", noindex: true },
  // Version 7, Milestone 67: admin product management. "/new" (a
  // literal) is listed before "/:id" (a wildcard) — both have the same
  // segment count after /admin/products, so registration order is what
  // stops "/admin/products/new" from being mis-matched as product id
  // "new". "/:id" has no separate read-only detail view — it redirects
  // straight to "/:id/edit" (VERSION_7_PRODUCT_MANAGEMENT_PLAN.md's
  // "keep it simple" allowance).
  { pattern: "/admin/products/new", render: lazyPage(() => import("../pages/adminProductForm.js"), (m) => m.renderAdminProductCreate), title: "Add Product", noindex: true },
  { pattern: "/admin/products/:id/edit", render: lazyPage(() => import("../pages/adminProductForm.js"), (m) => m.renderAdminProductEdit), title: "Edit Product", noindex: true },
  { pattern: "/admin/products/:id", render: lazyPage(() => import("../pages/adminProductForm.js"), (m) => m.renderAdminProductRedirectToEdit), title: "Product", noindex: true },
  { pattern: "/admin/preorder-settings", render: lazyPage(() => import("../pages/adminPreorderSettings.js"), (m) => m.renderAdminPreorderSettings), title: "Preorder Settings", noindex: true },
  // Milestone 189, brief Part O: admin upload/activation of the three
  // fixed welcome-gift sample PDFs.
  { pattern: "/admin/welcome-gift", render: lazyPage(() => import("../pages/adminWelcomeGiftAssets.js"), (m) => m.renderAdminWelcomeGiftAssets), title: "Welcome Gift Samples", noindex: true },
  { pattern: "/admin/products", render: lazyPage(() => import("../pages/adminProducts.js"), (m) => m.renderAdminProducts), title: "Admin Products", noindex: true },
  // Version 7, Milestone 172B: admin affiliate-product management.
  // Same "/new" before "/:id/edit" ordering as /admin/products above.
  // Not linked from anywhere public, and no public route reads any of
  // this yet — the Recommended Books page and its own SEO metadata are
  // Milestone 172C.
  { pattern: "/admin/affiliate/new", render: lazyPage(() => import("../pages/adminAffiliateProductForm.js"), (m) => m.renderAdminAffiliateProductCreate), title: "Add Affiliate Product", noindex: true },
  { pattern: "/admin/affiliate/:id/edit", render: lazyPage(() => import("../pages/adminAffiliateProductForm.js"), (m) => m.renderAdminAffiliateProductEdit), title: "Edit Affiliate Product", noindex: true },
  { pattern: "/admin/affiliate", render: lazyPage(() => import("../pages/adminAffiliateProducts.js"), (m) => m.renderAdminAffiliateProducts), title: "Admin Affiliate Products", noindex: true },
  // Version 7, Milestone 172B.3: Seasonedz's own affiliate/referral
  // programme — a fully separate route tree from /admin/affiliate
  // above (see the 172B.2 audit). "/affiliates/new" before
  // "/affiliates/:id/edit", same ordering discipline as every other
  // admin list/:id-wildcard pair in this file. No referral discount or
  // commission is live on the public storefront yet — that's 172B.4/
  // 172B.5, so nothing here is linked from anywhere public.
  // Milestone 197, Part 4: admin coupon management — "/new" before
  // "/:id/edit", same ordering discipline as every other admin
  // list/:id-wildcard pair in this file.
  // Milestone 198: B2B outreach — "/new" before "/:id/edit", and
  // "/import" before "/:id/edit" too (a literal path segment, never
  // matched as an id), same ordering discipline as every other admin
  // list/:id-wildcard pair in this file.
  // Milestone 201: B2B quotations. "/new" and the list come before "/:id".
  { pattern: "/admin/outreach/quotations/new", render: lazyPage(() => import("../pages/adminOutreachQuotationForm.js"), (m) => m.renderAdminOutreachQuotationCreate), title: "New Quotation", noindex: true },
  { pattern: "/admin/outreach/quotations/:id/edit", render: lazyPage(() => import("../pages/adminOutreachQuotationForm.js"), (m) => m.renderAdminOutreachQuotationEdit), title: "Edit Quotation", noindex: true },
  { pattern: "/admin/outreach/quotations/:id", render: lazyPage(() => import("../pages/adminOutreachQuotationDetail.js"), (m) => m.renderAdminOutreachQuotationDetail), title: "Quotation", noindex: true },
  { pattern: "/admin/outreach/quotations", render: lazyPage(() => import("../pages/adminOutreachQuotations.js"), (m) => m.renderAdminOutreachQuotations), title: "Quotations", noindex: true },
  // Milestone 202: individual follow-up composer and the Needs Follow-up queue.
  { pattern: "/admin/outreach/contacts/:id/follow-up", render: lazyPage(() => import("../pages/adminOutreachFollowUp.js"), (m) => m.renderAdminOutreachFollowUp), title: "Follow-up Email", noindex: true },
  { pattern: "/admin/outreach/follow-ups", render: lazyPage(() => import("../pages/adminOutreachFollowUpQueue.js"), (m) => m.renderAdminOutreachFollowUpQueue), title: "Follow-ups", noindex: true },
  { pattern: "/admin/outreach/contacts/import", render: lazyPage(() => import("../pages/adminOutreachImport.js"), (m) => m.renderAdminOutreachImport), title: "Import Contacts", noindex: true },
  { pattern: "/admin/outreach/contacts/new", render: lazyPage(() => import("../pages/adminOutreachContactForm.js"), (m) => m.renderAdminOutreachContactCreate), title: "Add Contact", noindex: true },
  { pattern: "/admin/outreach/contacts/:id/edit", render: lazyPage(() => import("../pages/adminOutreachContactForm.js"), (m) => m.renderAdminOutreachContactEdit), title: "Edit Contact", noindex: true },
  // Milestone 199: the read-only CRM detail view — "/:id/edit" above
  // still wins for that exact path (more specific pattern registered
  // first), so this plain "/:id" only ever matches a bare contact id.
  { pattern: "/admin/outreach/contacts/:id", render: lazyPage(() => import("../pages/adminOutreachContactDetail.js"), (m) => m.renderAdminOutreachContactDetail), title: "Outreach Contact", noindex: true },
  { pattern: "/admin/outreach/contacts", render: lazyPage(() => import("../pages/adminOutreachContacts.js"), (m) => m.renderAdminOutreachContacts), title: "Outreach Contacts", noindex: true },
  { pattern: "/admin/outreach/suppressed", render: lazyPage(() => import("../pages/adminOutreachSuppressionList.js"), (m) => m.renderAdminOutreachSuppressionList), title: "Outreach Suppression List", noindex: true },
  { pattern: "/admin/outreach/history", render: lazyPage(() => import("../pages/adminOutreachCampaigns.js"), (m) => m.renderAdminOutreachHistory), title: "Outreach Sending History", noindex: true },
  { pattern: "/admin/outreach/campaigns/new", render: lazyPage(() => import("../pages/adminOutreachCampaignForm.js"), (m) => m.renderAdminOutreachCampaignCreate), title: "New Outreach Campaign", noindex: true },
  { pattern: "/admin/outreach/campaigns/:id/edit", render: lazyPage(() => import("../pages/adminOutreachCampaignForm.js"), (m) => m.renderAdminOutreachCampaignEdit), title: "Edit Outreach Campaign", noindex: true },
  { pattern: "/admin/outreach/campaigns/:id", render: lazyPage(() => import("../pages/adminOutreachCampaignDetail.js"), (m) => m.renderAdminOutreachCampaignDetail), title: "Outreach Campaign", noindex: true },
  { pattern: "/admin/outreach/campaigns", render: lazyPage(() => import("../pages/adminOutreachCampaigns.js"), (m) => m.renderAdminOutreachCampaigns), title: "Outreach Campaigns", noindex: true },
  { pattern: "/admin/coupons/new", render: lazyPage(() => import("../pages/adminCouponForm.js"), (m) => m.renderAdminCouponCreate), title: "Add Coupon", noindex: true },
  { pattern: "/admin/coupons/:id/edit", render: lazyPage(() => import("../pages/adminCouponForm.js"), (m) => m.renderAdminCouponEdit), title: "Edit Coupon", noindex: true },
  { pattern: "/admin/coupons", render: lazyPage(() => import("../pages/adminCoupons.js"), (m) => m.renderAdminCoupons), title: "Coupons", noindex: true },
  { pattern: "/admin/referrals/affiliates/new", render: lazyPage(() => import("../pages/adminReferralAffiliateForm.js"), (m) => m.renderAdminReferralAffiliateCreate), title: "Add Affiliate", noindex: true },
  { pattern: "/admin/referrals/affiliates/:id/edit", render: lazyPage(() => import("../pages/adminReferralAffiliateForm.js"), (m) => m.renderAdminReferralAffiliateEdit), title: "Edit Affiliate", noindex: true },
  { pattern: "/admin/referrals/affiliates", render: lazyPage(() => import("../pages/adminReferralAffiliates.js"), (m) => m.renderAdminReferralAffiliates), title: "Referral Affiliates", noindex: true },
  { pattern: "/admin/referrals/applications/:id", render: lazyPage(() => import("../pages/adminAffiliateApplicationDetail.js"), (m) => m.renderAdminAffiliateApplicationDetail), title: "Affiliate Application", noindex: true },
  { pattern: "/admin/referrals/applications", render: lazyPage(() => import("../pages/adminAffiliateApplications.js"), (m) => m.renderAdminAffiliateApplications), title: "Affiliate Applications", noindex: true },
  // Version 7, Milestone 172B.5: commission lifecycle + payout. "/:id"
  // before the bare list, same ordering discipline as every other
  // admin list/:id-wildcard pair in this file.
  { pattern: "/admin/referrals/commissions/:id", render: lazyPage(() => import("../pages/adminReferralCommissionDetail.js"), (m) => m.renderAdminReferralCommissionDetail), title: "Commission Detail", noindex: true },
  { pattern: "/admin/referrals/commissions", render: lazyPage(() => import("../pages/adminReferralCommissions.js"), (m) => m.renderAdminReferralCommissions), title: "Referral Commissions", noindex: true },
  { pattern: "/admin/referrals/payouts", render: lazyPage(() => import("../pages/adminReferralPayouts.js"), (m) => m.renderAdminReferralPayouts), title: "Referral Payouts", noindex: true },
  // Milestone 178, Part C: per-product commission configuration for
  // this same internal programme — "/new" before "/:id/edit", same
  // ordering discipline as every other admin list/:id-wildcard pair.
  { pattern: "/admin/referrals/affiliate-products/new", render: lazyPage(() => import("../pages/adminReferralAffiliateProductForm.js"), (m) => m.renderAdminReferralAffiliateProductCreate), title: "Add Affiliate Product", noindex: true },
  { pattern: "/admin/referrals/affiliate-products/:id/edit", render: lazyPage(() => import("../pages/adminReferralAffiliateProductForm.js"), (m) => m.renderAdminReferralAffiliateProductEdit), title: "Edit Affiliate Product", noindex: true },
  { pattern: "/admin/referrals/affiliate-products", render: lazyPage(() => import("../pages/adminReferralAffiliateProducts.js"), (m) => m.renderAdminReferralAffiliateProducts), title: "Affiliate Products", noindex: true },
  { pattern: "/admin/referrals/settings", render: lazyPage(() => import("../pages/adminReferralSettings.js"), (m) => m.renderAdminReferralSettings), title: "Referral Programme Settings", noindex: true },
  // Milestone 207: checkout lifecycle.
  { pattern: "/admin/checkout-settings", render: lazyPage(() => import("../pages/adminCheckoutSettings.js"), (m) => m.renderAdminCheckoutSettings), title: "Checkout Settings", noindex: true },
  { pattern: "/admin/payment-exceptions", render: lazyPage(() => import("../pages/adminPaymentExceptions.js"), (m) => m.renderAdminPaymentExceptions), title: "Payment Exceptions", noindex: true },
  { pattern: "/admin/abandoned-checkouts", render: lazyPage(() => import("../pages/adminAbandonedCheckouts.js"), (m) => m.renderAdminAbandonedCheckouts), title: "Abandoned Checkouts", noindex: true },
  { pattern: "/admin/delivery-settings", render: lazyPage(() => import("../pages/adminDeliverySettings.js"), (m) => m.renderAdminDeliverySettings), title: "Delivery Settings", noindex: true },
  { pattern: "/admin/courier-settings", render: lazyPage(() => import("../pages/adminCourierSettings.js"), (m) => m.renderAdminCourierSettings), title: "Courier Settings", noindex: true },
  // Milestone 206.7: internal product costs and profit (ADMIN role only).
  { pattern: "/admin/profit", render: lazyPage(() => import("../pages/adminProfit.js"), (m) => m.renderAdminProfit), title: "Profit", noindex: true },
  // Milestone 208: business analytics (ADMIN role only).
  { pattern: "/admin/analytics", render: lazyPage(() => import("../pages/adminAnalytics.js"), (m) => m.renderAdminAnalytics), title: "Analytics", noindex: true },
  // Milestone 209: ChatGPT connection (ADMIN role only).
  { pattern: "/admin/chatgpt", render: lazyPage(() => import("../pages/adminChatgpt.js"), (m) => m.renderAdminChatgpt), title: "ChatGPT", noindex: true },
  { pattern: "/admin/product-costs", render: lazyPage(() => import("../pages/adminProfit.js"), (m) => m.renderAdminProductCosts), title: "Product Costs", noindex: true },
  // Milestone 206.8: owner courier checks (read-only, ADMIN only).
  { pattern: "/admin/courier-checks", render: lazyPage(() => import("../pages/adminCourierChecks.js"), (m) => m.renderAdminCourierChecks), title: "Courier Checks", noindex: true },
  { pattern: "/admin/courier-products", render: lazyPage(() => import("../pages/adminCourierProducts.js"), (m) => m.renderAdminCourierProducts), title: "Product Measurements", noindex: true },
  { pattern: "/admin/courier-test-quote", render: lazyPage(() => import("../pages/adminCourierTestQuote.js"), (m) => m.renderAdminCourierTestQuote), title: "Courier Test Quote", noindex: true },
  { pattern: "/admin/courier-costs", render: lazyPage(() => import("../pages/adminCourierCosts.js"), (m) => m.renderAdminCourierCosts), title: "Courier Costs", noindex: true },
  { pattern: "/admin/referrals", render: lazyPage(() => import("../pages/adminReferralsOverview.js"), (m) => m.renderAdminReferralsOverview), title: "Referrals", noindex: true },

  // Content Studio Phase 2: Brand Knowledge Foundation only — no
  // campaign/generation/publishing route exists anywhere yet. Most
  // specific pattern first, same ordering discipline as every route
  // group above.
  { pattern: "/admin/content-studio/brand-knowledge/new", render: lazyPage(() => import("../pages/adminBrandKnowledgeForm.js"), (m) => m.renderAdminBrandKnowledgeCreate), title: "Add Brand Knowledge Entry", noindex: true },
  { pattern: "/admin/content-studio/brand-knowledge/:id/edit", render: lazyPage(() => import("../pages/adminBrandKnowledgeForm.js"), (m) => m.renderAdminBrandKnowledgeEdit), title: "Edit Brand Knowledge Entry", noindex: true },
  { pattern: "/admin/content-studio/brand-knowledge", render: lazyPage(() => import("../pages/adminBrandKnowledge.js"), (m) => m.renderAdminBrandKnowledge), title: "Brand Knowledge", noindex: true },
  { pattern: "/admin/content-studio/pillars/new", render: lazyPage(() => import("../pages/adminContentPillarForm.js"), (m) => m.renderAdminContentPillarCreate), title: "Add Content Pillar", noindex: true },
  { pattern: "/admin/content-studio/pillars/:id/edit", render: lazyPage(() => import("../pages/adminContentPillarForm.js"), (m) => m.renderAdminContentPillarEdit), title: "Edit Content Pillar", noindex: true },
  { pattern: "/admin/content-studio/pillars", render: lazyPage(() => import("../pages/adminContentPillars.js"), (m) => m.renderAdminContentPillars), title: "Content Pillars", noindex: true },
  { pattern: "/admin/content-studio/audiences/new", render: lazyPage(() => import("../pages/adminAudienceForm.js"), (m) => m.renderAdminAudienceCreate), title: "Add Audience", noindex: true },
  { pattern: "/admin/content-studio/audiences/:id/edit", render: lazyPage(() => import("../pages/adminAudienceForm.js"), (m) => m.renderAdminAudienceEdit), title: "Edit Audience", noindex: true },
  { pattern: "/admin/content-studio/audiences", render: lazyPage(() => import("../pages/adminAudiences.js"), (m) => m.renderAdminAudiences), title: "Audiences", noindex: true },
  { pattern: "/admin/content-studio/context-preview", render: lazyPage(() => import("../pages/adminContentContextPreview.js"), (m) => m.renderAdminContentContextPreview), title: "AI Context Preview", noindex: true },
  // Milestone 182: Zeely Campaign Brief tool — "/new" before the
  // ":id" wildcard, same ordering discipline as every other admin
  // list/:id-wildcard pair in this file.
  { pattern: "/admin/content-studio/campaign-briefs/new", render: lazyPage(() => import("../pages/adminCampaignBriefForm.js"), (m) => m.renderAdminCampaignBriefCreate), title: "New Campaign Brief", noindex: true },
  { pattern: "/admin/content-studio/campaign-briefs/:id/edit", render: lazyPage(() => import("../pages/adminCampaignBriefForm.js"), (m) => m.renderAdminCampaignBriefEdit), title: "Edit Campaign Brief", noindex: true },
  { pattern: "/admin/content-studio/campaign-briefs/:id", render: lazyPage(() => import("../pages/adminCampaignBriefDetail.js"), (m) => m.renderAdminCampaignBriefDetail), title: "Campaign Brief", noindex: true },
  { pattern: "/admin/content-studio/campaign-briefs", render: lazyPage(() => import("../pages/adminCampaignBriefs.js"), (m) => m.renderAdminCampaignBriefs), title: "Campaign Briefs", noindex: true },
  { pattern: "/admin/content-studio/marketing-links", render: lazyPage(() => import("../pages/adminMarketingLinkBuilder.js"), (m) => m.renderAdminMarketingLinkBuilder), title: "Marketing Link Builder", noindex: true },
  { pattern: "/admin/content-studio", render: lazyPage(() => import("../pages/adminContentStudioHome.js"), (m) => m.renderAdminContentStudioHome), title: "Content Studio", noindex: true },
  // Milestone 179, Part G: admin-user management — ADMIN-only,
  // backend-enforced (see adminUsers.routes.ts). "/invite" before the
  // bare list, same ordering discipline as every other admin
  // list/:id-wildcard pair in this file.
  { pattern: "/admin/users/invite", render: lazyPage(() => import("../pages/adminUserInviteForm.js"), (m) => m.renderAdminUserInviteForm), title: "Invite Admin User", noindex: true },
  { pattern: "/admin/users", render: lazyPage(() => import("../pages/adminUsers.js"), (m) => m.renderAdminUsers), title: "Admin Users", noindex: true },
];

// Reads "/product/abc?ref=home" style URLs straight from the address
// bar into { path: "/product/abc", query: URLSearchParams } — no more
// splitting a hash string ourselves now that path and query string are
// both native browser concepts (window.location.pathname/.search).
//
// Version 7, Milestone 88F: a trailing slash is stripped before
// matching (but "/" itself is left alone — stripping its only slash
// would leave an empty string, not the root path). GitHub Pages
// redirects a bare generated route like /shop to /shop/ (standard
// static-host directory-redirect behaviour, triggered by Milestone
// 88D's per-route folders) — without this, matchRoute()'s exact-
// pattern regex would never match that trailing-slash form and would
// fall through to Not Found.
function parseLocation() {
  const rawPath = window.location.pathname || "/";
  const path = rawPath.length > 1 && rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;
  return {
    path,
    query: new URLSearchParams(window.location.search),
  };
}

// Matches a path like "/product/abc" against a pattern like
// "/product/:slug", returning the named params, or null if no match.
export function matchRoute(path) {
  for (const route of routeDefs) {
    const paramNames = [];
    const regexSource = route.pattern.replace(/:([^/]+)/g, (_, name) => {
      paramNames.push(name);
      return "([^/]+)";
    });
    const match = path.match(new RegExp(`^${regexSource}$`));

    if (match) {
      const params = {};
      paramNames.forEach((name, index) => {
        params[name] = decodeURIComponent(match[index + 1]);
      });
      return {
        pattern: route.pattern,
        render: route.render,
        title: route.title,
        fullTitle: route.fullTitle,
        description: route.description,
        noindex: route.noindex,
        skeleton: route.skeleton,
        params,
      };
    }
  }
  return null;
}

// Version 7, Milestone 92B: maps each routeDefs `skeleton` name to the
// matching components/skeleton.js renderer.
const SKELETON_RENDERERS = {
  home: renderHomeSkeleton,
  "product-grid": renderProductGridSkeleton,
  "category-grid": renderCategoryGridSkeleton,
  "product-detail": renderProductDetailSkeleton,
  account: renderAccountSkeleton,
};

// Milestone 213: which render is the newest. A page that waits for data
// can finish after the visitor has already moved on; without this its
// late result would overwrite the page they are now looking at.
let renderId = 0;
let currentHead = null;

async function renderCurrentRoute() {
  const main = document.getElementById("main-content");
  if (!main) return;
  const thisRender = ++renderId;

  const { path, query } = parseLocation();
  const matched = matchRoute(path);
  const noindex = matched ? Boolean(matched.noindex) : true;

  // Version 7, Milestone 172B.4: detects a ?ref=CODE on the CURRENT
  // page and, if present, captures it — covers a fresh external link
  // landing anywhere on the site AND an in-app link that happens to
  // carry ?ref=. Fire-and-forget: never awaited, so it can never delay
  // or block this render — see js/referral.js's own comment.
  void captureReferralFromUrl(query);

  // Cleared unconditionally before every render so a page that doesn't
  // set its own structured data never inherits stale data left over
  // from whatever the customer viewed previously — see js/seo.js.
  // Milestone 213: skipped while prerendered content is on screen. Its
  // <head> already holds this route's real title, description and
  // structured data, and the generic values here ("Product") would only
  // replace them until the live data arrives.
  const prerendered = isPrerendered();
  if (!prerendered) {
    clearPageStructuredData();
    setPageMeta({
      title: matched ? matched.title : "Page Not Found",
      fullTitle: matched?.fullTitle,
      description: matched?.description,
      // An unmatched path (typo, stale/removed link, or straight-up not
      // a real page) is noindexed too, same as any other error state —
      // see js/seo.js.
      noindex,
    });
  }

  const result = matched ? matched.render({ ...matched.params, query }) : renderNotFound();
  currentHead = capturePageHead();

  if (result instanceof Promise) {
    // The render() call above has already kicked off its data fetch
    // (an async function runs synchronously up to its first await
    // before returning a Promise) — showing the skeleton here doesn't
    // delay that fetch by even a tick, it just reserves the right
    // amount of space while it's in flight. Fully replaced once the
    // real content resolves, so nothing needs cleaning up afterwards.
    const skeletonRenderer = matched?.skeleton && SKELETON_RENDERERS[matched.skeleton];
    if (skeletonRenderer && !prerendered) main.innerHTML = skeletonRenderer();
  }
  const html = result instanceof Promise ? await result : result;
  const keep = prerendered && thisRender === renderId && (await keepPrerendered(html));
  if (thisRender !== renderId) {
    // The visitor has moved on. This page set its own title as its data
    // arrived, so put the title of the page now on screen back.
    restorePageHead(currentHead);
    return;
  }
  if (prerendered) forgetPrerendered();
  if (!keep) main.innerHTML = html;
  currentHead = capturePageHead();
}

// Milestone 183: incremented once per genuine navigation (initial
// load, popstate, or a navigateTo() push — every one of them runs
// through resolveRoute()) and never by rerenderCurrentRoute() below,
// which reuses the same render without a real navigation ever having
// happened. Incremented BEFORE render (not after) so a page's own
// render function — e.g. productDetails.js calling
// js/analytics.js's trackViewItem() — already sees this navigation's
// final epoch value; js/analytics.js imports getNavigationEpoch() to
// dedupe its per-navigation ecommerce events (view_item/view_cart/
// begin_checkout) against it, so e.g. clicking the cart quantity
// stepper (which re-renders via rerenderCurrentRoute(), leaving the
// epoch unchanged) can never re-fire view_cart.
let navigationEpoch = 0;
export function getNavigationEpoch() {
  return navigationEpoch;
}

async function resolveRoute() {
  const epoch = ++navigationEpoch;
  // The prerendered content belongs to the first page view only. Without
  // this, choosing a filter while the shop's live data is still loading
  // (same path, new query) would leave the unfiltered list on screen.
  if (epoch > 1) forgetPrerendered();
  // Prerendered content is already visible and may already have been
  // scrolled, so the page view is announced now and the scroll position
  // is left alone.
  const prerendered = isPrerendered();
  if (prerendered) announceNavigation();
  await renderCurrentRoute();
  if (prerendered || epoch !== navigationEpoch) return;
  window.scrollTo({ top: 0, behavior: "instant" });
  announceNavigation();
}

// A separate event (rather than analytics.js's trackPageView() being
// called directly from here) so this file keeps talking to the rest
// of the app only through events/History, never a direct cross-
// import — see navigation.js's own comment on the same discipline.
// Milestone 187: `noindex` is included so js/chatbot.js can hide the
// chat widget on the same private/sensitive routes this field
// already identifies (admin, account, checkout, payment, order
// confirmation, password reset, token-bearing routes) — reusing the
// router's own real, already-audited classification rather than a
// second hardcoded route list that could drift out of sync.
function announceNavigation() {
  const matched = matchRoute(parseLocation().path);
  const noindex = matched ? Boolean(matched.noindex) : true;
  try {
    window.dispatchEvent(
      new CustomEvent("seasonedz:navigation", {
        detail: { path: window.location.pathname, title: document.title, noindex },
      })
    );
  } catch {
    // CustomEvent unavailable — never fatal, just means analytics
    // won't see this particular navigation.
  }
}

function isModifiedClick(event) {
  return event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

// Intercepts clicks on same-origin, unmodified, non-download,
// non-new-tab links so ordinary in-app navigation (every header/
// footer/"Back to Shop"-style link) uses the History API instead of a
// full page reload — the same behaviour a `#/...` link gave for free
// before this migration. Middle-clicks, Ctrl/Cmd/Shift/Alt-clicks,
// target="_blank" links, download links and cross-origin/mailto:/tel:
// links are deliberately left alone so "open in new tab" and similar
// browser-native behaviour keeps working exactly as before.
function handleLinkClick(event) {
  if (isModifiedClick(event)) return;

  const anchor = event.target.closest("a[href]");
  if (!anchor) return;
  if (anchor.target && anchor.target !== "_self") return;
  if (anchor.hasAttribute("download")) return;
  if (anchor.origin !== window.location.origin) return;

  event.preventDefault();
  navigateTo(`${anchor.pathname}${anchor.search}${anchor.hash}`);
}

// Version 7, Milestone 88A Follow-Up: one-time backward-compatibility
// redirect for old saved/bookmarked/shared hash links (e.g.
// .../#/shop, .../#/admin/login) left over from before this
// migration. Runs once on initial load, before any route matching —
// history.replaceState swaps the address bar to the equivalent real
// path without adding a history entry (so pressing Back afterwards
// doesn't return to the old hash URL), and does not reintroduce hash
// routing in any way: every navigation from this point on only ever
// reads/writes pathname + search, exactly as the rest of this file
// already does. A hash that doesn't start with "/" (i.e. isn't one of
// this app's own old routes) is left untouched.
function redirectLegacyHashUrl() {
  const hash = window.location.hash;
  if (!hash.startsWith("#/")) return;

  const [path, queryString] = hash.slice(1).split("?");
  const search = queryString ? `?${queryString}` : "";

  replaceAddress(`${path}${search}`);
}

export function initRouter() {
  redirectLegacyHashUrl();
  window.addEventListener("popstate", resolveRoute);
  document.addEventListener("click", handleLinkClick);
  resolveRoute();
}

// Re-renders the current route in place — used after a cart/wishlist
// action changes Local Storage so the page (e.g. the cart page's item
// list and totals) reflects the new state immediately. Unlike a real
// navigation, this does not scroll back to the top, since the user is
// mid-interaction on the page they're already looking at.
export function rerenderCurrentRoute() {
  renderCurrentRoute();
}
