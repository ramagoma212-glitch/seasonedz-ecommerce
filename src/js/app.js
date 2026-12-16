// Application entry point.
// Mounts the header and footer once, creates the #main-content outlet
// the router renders pages into, and wires up global UI behaviour:
// the mobile menu toggle, the header search form, shop/search filter
// and sort controls, the quantity selector on the product details page,
// cart/wishlist actions, the guest checkout form, the order tracking
// form, demo enquiry forms (contact/schools/wholesale/distributor),
// header badge counters, toast feedback, and the product image
// lightbox.

import { renderHeader } from "../components/header.js";
import { renderFooter } from "../components/footer.js";
import { initRouter, rerenderCurrentRoute } from "./router.js";
import { adoptPrerenderedMain } from "./prerendered.js";
import { navigateTo, replaceAddress, keepHistoryPrivate } from "./navigation.js";
import {
  addToCart,
  removeFromCart,
  increaseCartQuantity,
  decreaseCartQuantity,
  updateCartQuantity,
  clearCart,
  getCart,
  getCartItemCount,
} from "./cart.js";
import { toggleWishlist, removeFromWishlist, clearWishlist, getWishlistCount, getWishlist } from "./wishlist.js";
import { initializeAnalytics, trackAddToCart, trackRemoveFromCart, trackAddShippingInfo, trackAddPaymentInfo, trackCheckoutValidationError, trackPaymentInitiationFailed, trackEnquiry, trackNewsletterSignUp, trackContactClick, trackPrintableDownload } from "./analytics.js";
import { findVariantForSelection, isValueSelectable, buildVariantLabel } from "./variantSelector.js";
import { resolveGalleryImages, buildGalleryInner } from "./productGallery.js";
import { SOUTH_AFRICAN_LANGUAGES } from "./southAfricanLanguages.js";
import { initMetricoolTracking } from "./metricool.js";
import { renderChatWidget } from "../components/chatWidget.js";
import {
  isChatbotConfigured,
  getChatHistory,
  appendToHistory,
  clearChatHistory,
  ensureTurnstileWidget,
  sendChatMessage,
  CHAT_DAILY_LIMIT,
} from "./chatbot.js";
import {
  validateCheckoutForm,
  validateCustomerLoginForm,
  validateCustomerRegisterForm,
  validateForgotPasswordForm,
  validateResetPasswordForm,
  validateAdminSetPasswordForm,
  isValidEmail,
} from "./validation.js";
import { checkoutSubmitLabel } from "../pages/checkoutPage.js";
import { ApiError, ApiUnavailableError } from "./apiClient.js";
import { buildOrderPayload, createOrder } from "./api/ordersApi.js";
import { previewCouponCode } from "./api/couponApi.js";
import { searchLockers } from "./api/deliveryApi.js";
import {
  LOCKER_RESULTS_FIRST,
  LOCKER_RESULTS_STEP,
  clearCheckoutLocker,
  lockerFieldsFromChoice,
  lockerPickupPointFromFields,
  renderLockerChoices,
  saveCheckoutLocker,
} from "./lockerChoice.js";
import { clearReferralAttribution, markReferralAttributionPendingOrder } from "./referral.js";
import { submitEnquiry } from "./api/enquiriesApi.js";
import { subscribeToNewsletter } from "./api/newsletterApi.js";
import { retryPayfastPayment } from "./payfastRetry.js";
import { saveProvisionalCheckout, getProvisionalCheckout, clearProvisionalCheckout, saveCheckoutDraft, loadCheckoutDraft, clearCheckoutDraft, applyRememberChoice, CHECKOUT_DRAFT_FIELDS } from "./provisionalCheckout.js";
import { releaseCheckout } from "./api/checkoutApi.js";
import { initializeAttribution } from "./attribution.js";
import {
  registerCustomer,
  loginCustomer,
  logoutCustomer,
  forgotPassword,
  resetPassword,
  requestCustomerDownload,
  submitProductReview,
  applyForAffiliateProgramme,
  markNotificationRead,
  markAllNotificationsRead,
  updateMyNotificationPreferences,
  subscribeToStockAlert,
  addToServerWishlist,
  removeFromServerWishlist,
  mergeGuestWishlist,
  captureCheckoutIntent,
  updateMyAffiliateApplication,
  submitMyAffiliateApplication,
  uploadMyAffiliateDocument,
} from "./api/customerApi.js";
import { disconnectProvider } from "./api/socialAuthApi.js";
import { requestGuestDownload } from "./api/guestDownloadApi.js";
import { FREE_DELIVERY_THRESHOLD, COURIER_LOCKER_FEE, COURIER_DOOR_FEE, getDeliveryMethodLabel } from "../config/delivery.js";
import { getDeliveryNote } from "../components/orderSummary.js";
import { buildHref, escapeHtml } from "./search.js";
import { getConsent, needsConsentPrompt, acceptAllConsent, rejectNonEssentialConsent, saveConsent } from "./consent.js";
import { renderCookieConsentBanner, renderCookiePreferencesModal } from "../components/cookieConsent.js";
import { setupPasswordVisibilityToggles } from "./passwordToggle.js";

// Milestone 190B — FULL WEBSITE PERFORMANCE OPTIMISATION, Part E.
// Every identifier below is used ONLY inside an admin-only handler
// function (confirmed one by one — see PERFORMANCE_AUDIT notes in the
// final report), never by anything a customer route can reach. Kept as
// plain `let` bindings, not imports, and populated once by
// ensureAdminModulesLoaded() below, the first (and only) time this
// page load's initial URL is under /admin — see that function's own
// comment for why a single mount-time path check is sufficient rather
// than a per-navigation guard. A function body only reads a closed-over
// variable's CURRENT value at CALL time, not at definition time, so
// every admin handler function further down this file that references
// one of these names is completely unaffected by the fact that its
// real value now arrives later (after the dynamic import resolves)
// instead of at module-evaluation time — as long as it's never called
// before that resolves, which the mount-time gate below guarantees
// (no customer-facing page anywhere links to /admin, confirmed by
// repo-wide search, so a customer session can never SPA-navigate into
// admin territory without a full page reload that re-runs this file
// from scratch with the new URL already known).
let adminLogin, adminLogout, adminVerifyOtp, adminResendOtp, adminLogoutAllSessions, adminForgotPassword, adminResetPassword, activateAdminInvitation;
let inviteAdminUser, reissueAdminInvitation, changeAdminUserRole, setAdminUserActive;
let uploadWelcomeGiftAsset, previewWelcomeGiftBulkSend, runWelcomeGiftBulkSend;
let setupAdminFulfilment = () => {};
let setupAdminCheckoutActions, setupAdminAnalyticsActions, setupAdminChatgptActions;
let updateAdminOrderStatus,
  updateAdminShipping,
  createAdminProduct,
  updateAdminProduct,
  getAdminProducts,
  uploadProductImage,
  updateProductImage,
  deleteProductImage,
  uploadAdminDigitalAsset,
  deleteAdminDigitalAsset,
  approveAdminReview,
  rejectAdminReview,
  confirmAdminManualPayment,
  generateAdminProductVariations,
  updateAdminProductVariant,
  deleteAdminProductVariant,
  uploadVariantImage,
  updateVariantImage,
  deleteVariantImage;
let createAdminAffiliateProduct, updateAdminAffiliateProduct, activateAdminAffiliateProduct, deactivateAdminAffiliateProduct, featureAdminAffiliateProduct, unfeatureAdminAffiliateProduct;
let createAdminAffiliate,
  updateAdminAffiliate,
  approveAdminAffiliate,
  rejectAdminAffiliate,
  suspendAdminAffiliate,
  reactivateAdminAffiliate,
  updateReferralSettings,
  approveAdminReferralCommission,
  reverseAdminReferralCommission,
  payAdminAffiliateCommissions,
  createAdminAffiliateProductSetting,
  updateAdminAffiliateProductSetting,
  deleteAdminAffiliateProductSetting;
let createAdminCoupon, updateAdminCoupon, activateAdminCoupon, deactivateAdminCoupon, deleteAdminCoupon;
let updateAdminDeliverySettings;
let createAdminOutreachContact, updateAdminOutreachContact, setAdminOutreachContactStatus, deleteAdminOutreachContact, previewAdminOutreachImport, commitAdminOutreachImport;
let createAdminOutreachCampaign,
  updateAdminOutreachCampaign,
  deleteAdminOutreachCampaign,
  previewAdminOutreachAudience,
  buildAdminOutreachCampaignRecipients,
  sendAdminOutreachCampaignTest,
  sendAdminOutreachCampaignBatch,
  retryAdminOutreachCampaignFailed,
  cancelAdminOutreachCampaign,
  previewBulkOutreachSend,
  bulkStartAdminOutreachCampaigns;
let renderImportPreviewSummary, renderImportPreviewRows;
let updatePreorderSettings;
let renderProductSearchResults, renderSelectedProductPreview;
let createAdminBrandKnowledgeEntry,
  updateAdminBrandKnowledgeEntry,
  deactivateAdminBrandKnowledgeEntry,
  reactivateAdminBrandKnowledgeEntry,
  createAdminContentPillar,
  updateAdminContentPillar,
  deactivateAdminContentPillar,
  reactivateAdminContentPillar,
  createAdminAudience,
  updateAdminAudience,
  deactivateAdminAudience,
  reactivateAdminAudience,
  previewContentContext;
let renderContextPreviewResult;
let buildMarketingLink;
let createAdminCampaignBrief, updateAdminCampaignBrief, regenerateAdminCampaignBrief, updateAdminCampaignBriefStatus, archiveAdminCampaignBrief, createAdminCampaignContentRecord, deleteAdminCampaignContentRecord;
let requestAdminAffiliateApplicationCorrection, approveAdminAffiliateApplication, rejectAdminAffiliateApplication, revealAdminAffiliateApplicationIdentityNumber, getAdminAffiliateApplicationDocumentSignedUrl;
let isUnauthenticated, redirectToAdminLogin, setPendingAdminMessage;
let humanizeEnum;
let renderOptionGroupRow;
let setupDescriptionEditors, getDescriptionVisibleCharacterCount, MAX_DESCRIPTION_VISIBLE_CHARACTERS;

// Loaded once, only when mountApp() finds the page's initial URL is
// under /admin (see the call site in mountApp() below) — never on a
// customer route. One consolidated bundle (js/adminBundle.js, forced
// into a single real chunk by vite.config.js's manualChunks), not ~17
// separate dynamic import() calls: an isolated Playwright re-run
// caught a real race where a fast admin click (page load -> immediate
// action) could fire before that many parallel requests had all
// settled, leaving the actual listener not yet registered. See
// adminBundle.js's own header comment for why this is ONE chunk
// (including Quill) rather than two — a two-chunk split was tried
// first and produced a genuine circular chunk dependency instead.
let adminModulesPromise = null;
function ensureAdminModulesLoaded() {
  if (!adminModulesPromise) {
    adminModulesPromise = import("./adminBundle.js").then((bundle) => {
      ({ adminLogin, adminLogout, adminVerifyOtp, adminResendOtp, adminLogoutAllSessions, adminForgotPassword, adminResetPassword, activateAdminInvitation } = bundle.adminAuthApi);
      ({ inviteAdminUser, reissueAdminInvitation, changeAdminUserRole, setAdminUserActive } = bundle.adminUsersApi);
      ({ uploadWelcomeGiftAsset, previewWelcomeGiftBulkSend, runWelcomeGiftBulkSend } = bundle.adminWelcomeGiftApi);
      ({
        updateAdminOrderStatus,
        updateAdminShipping,
        createAdminProduct,
        updateAdminProduct,
        getAdminProducts,
        uploadProductImage,
        updateProductImage,
        deleteProductImage,
        uploadAdminDigitalAsset,
        deleteAdminDigitalAsset,
        approveAdminReview,
        rejectAdminReview,
        confirmAdminManualPayment,
        generateAdminProductVariations,
        updateAdminProductVariant,
        deleteAdminProductVariant,
        uploadVariantImage,
        updateVariantImage,
        deleteVariantImage,
      } = bundle.adminDashboardApi);
      ({
        createAdminAffiliateProduct,
        updateAdminAffiliateProduct,
        activateAdminAffiliateProduct,
        deactivateAdminAffiliateProduct,
        featureAdminAffiliateProduct,
        unfeatureAdminAffiliateProduct,
      } = bundle.adminAffiliateApi);
      ({
        createAdminAffiliate,
        updateAdminAffiliate,
        approveAdminAffiliate,
        rejectAdminAffiliate,
        suspendAdminAffiliate,
        reactivateAdminAffiliate,
        updateReferralSettings,
        approveAdminReferralCommission,
        reverseAdminReferralCommission,
        payAdminAffiliateCommissions,
        createAdminAffiliateProductSetting,
        updateAdminAffiliateProductSetting,
        deleteAdminAffiliateProductSetting,
      } = bundle.adminReferralsApi);
      ({ createAdminCoupon, updateAdminCoupon, activateAdminCoupon, deactivateAdminCoupon, deleteAdminCoupon } = bundle.adminCouponApi);
      ({ updateAdminDeliverySettings } = bundle.adminDeliveryApi);
      ({ setupAdminFulfilment } = bundle.adminFulfilment);
      ({ setupAdminCheckoutActions } = bundle.adminCheckoutActions);
      ({ setupAdminAnalyticsActions } = bundle.adminAnalyticsActions);
      ({ setupAdminChatgptActions } = bundle.adminChatgptActions);
      ({ createAdminOutreachContact, updateAdminOutreachContact, setAdminOutreachContactStatus, deleteAdminOutreachContact, previewAdminOutreachImport, commitAdminOutreachImport } = bundle.adminOutreachContactApi);
      ({ recordAdminOutreachActivity, setAdminOutreachFollowUp, completeAdminOutreachFollowUp, recordAdminOutreachCatalogueSent, linkAdminOutreachOrder, markAdminOutreachCustomer, markAdminOutreachRepeatCustomer, createAdminQuotation, updateAdminQuotation, duplicateAdminQuotation, sendAdminQuotation, transitionAdminQuotation, reconcileAdminQuotation } = bundle.adminOutreachCrmApi);
      ({ previewAdminFollowUp, sendAdminFollowUp, reconcileAdminFollowUp } = bundle.adminOutreachCrmApi);
      ({
        createAdminOutreachCampaign,
        updateAdminOutreachCampaign,
        deleteAdminOutreachCampaign,
        previewAdminOutreachAudience,
        buildAdminOutreachCampaignRecipients,
        sendAdminOutreachCampaignTest,
        sendAdminOutreachCampaignBatch,
        retryAdminOutreachCampaignFailed,
        cancelAdminOutreachCampaign,
        previewBulkOutreachSend,
        bulkStartAdminOutreachCampaigns,
      } = bundle.adminOutreachCampaignApi);
      ({ renderImportPreviewSummary, renderImportPreviewRows } = bundle.adminOutreachImport);
      ({ updatePreorderSettings } = bundle.adminPreorderApi);
      ({ renderProductSearchResults, renderSelectedProductPreview } = bundle.adminReferralAffiliateProductForm);
      ({
        createAdminBrandKnowledgeEntry,
        updateAdminBrandKnowledgeEntry,
        deactivateAdminBrandKnowledgeEntry,
        reactivateAdminBrandKnowledgeEntry,
        createAdminContentPillar,
        updateAdminContentPillar,
        deactivateAdminContentPillar,
        reactivateAdminContentPillar,
        createAdminAudience,
        updateAdminAudience,
        deactivateAdminAudience,
        reactivateAdminAudience,
        previewContentContext,
      } = bundle.contentStudioApi);
      ({ renderContextPreviewResult } = bundle.adminContentContextPreview);
      ({ buildMarketingLink } = bundle.marketingLinksModule);
      ({
        createAdminCampaignBrief,
        updateAdminCampaignBrief,
        regenerateAdminCampaignBrief,
        updateAdminCampaignBriefStatus,
        archiveAdminCampaignBrief,
        createAdminCampaignContentRecord,
        deleteAdminCampaignContentRecord,
      } = bundle.campaignBriefApi);
      ({
        requestAdminAffiliateApplicationCorrection,
        approveAdminAffiliateApplication,
        rejectAdminAffiliateApplication,
        revealAdminAffiliateApplicationIdentityNumber,
        getAdminAffiliateApplicationDocumentSignedUrl,
      } = bundle.adminAffiliateApplicationsApi);
      ({ isUnauthenticated, redirectToAdminLogin, setPendingAdminMessage } = bundle.adminGuard);
      ({ humanizeEnum } = bundle.adminFormat);
      ({ renderOptionGroupRow } = bundle.adminProductForm);
      ({ setupDescriptionEditors, getDescriptionVisibleCharacterCount, MAX_DESCRIPTION_VISIBLE_CHARACTERS } = bundle.descriptionEditor);
    });
  }
  return adminModulesPromise;
}

function mountApp() {
  const app = document.getElementById("app");
  if (!app) return;

  // Milestone 213: keep the prerendered page content when it belongs to
  // this address; the header and footer are rebuilt in the same step, so
  // the visitor sees no change.
  const prerenderedMain = adoptPrerenderedMain(app);
  app.replaceChildren(...(prerenderedMain ? [prerenderedMain] : []));
  app.insertAdjacentHTML("afterbegin", renderHeader());
  if (!prerenderedMain) app.insertAdjacentHTML("beforeend", '<main id="main-content"></main>');
  app.insertAdjacentHTML("beforeend", renderFooter());
  // Milestone 187: mounted once, hidden by default — setupChatWidget()
  // below shows it only on public routes, and only once
  // isChatbotConfigured() is true (VITE_CHATBOT_API_URL and
  // VITE_TURNSTILE_SITE_KEY both set) — see chatWidget.js/chatbot.js's
  // own header comments.
  app.insertAdjacentHTML("beforeend", renderChatWidget());

  // Version 7, Milestone 171H: initialized before initRouter() and
  // every other feature below — this is where an analytics/marketing
  // script first becomes able to check consent (see js/consent.js's
  // hasConsent()/subscribeToConsentChanges()), so it must run before
  // anything else has a chance to load one.
  // Milestone 183: js/analytics.js (Google Analytics 4) is that
  // script — initializeAnalytics() itself is a no-op whenever no
  // Measurement ID is configured, we're in Vite's dev server, or the
  // customer hasn't granted analytics consent (see its own header
  // comment for the exact gating), so this call is always safe to make
  // unconditionally.
  setupCookieConsent();
  initializeAnalytics();
  // Milestone 208: traffic source for order reporting (consent-gated).
  initializeAttribution();
  // Milestone 186: Metricool Web Analytics — additional site analytics
  // alongside GA4, same consent gate, same "safe to call unconditionally"
  // contract (see js/metricool.js's own header comment).
  initMetricoolTracking();
  setupChatWidget();
  initRouter();
  setupMobileMenu();
  setupNavMoreMenu();
  setupImageFallback();
  setupLazyLoadErrorRetry();
  setupHeaderSearch();
  setupFilterControls();
  setupCartQuantityInput();
  setupProductActions();
  setupProductImageLightbox();
  setupCheckoutForm();
  setupCheckoutLockerPicker();
  setupCheckoutCouponForm();
  setupTrackOrderForm();
  setupNewsletterForm();
  setupEnquiryForms();
  setupCustomerAccountForms();
  setupAffiliateApplicationForm();
  setupPasswordVisibilityToggles();

  // Milestone 190B, Part E: every admin-only setup function (including
  // Quill's setupDescriptionEditors) is deferred behind this one gate,
  // checked once against the page's initial URL — never linked from
  // any customer-facing page (confirmed repo-wide), so a customer
  // session can never reach this branch. Fire-and-forget: registering
  // these ~46 delegated listeners a network round trip after the page
  // paints is invisible to a real admin (who still has to see the page
  // and decide to interact with it), and every admin page render
  // itself already shows its own content immediately regardless of
  // whether these listeners have finished registering yet.
  if (window.location.pathname.startsWith("/admin")) {
    void ensureAdminModulesLoaded().then(() => {
      setupAdminLoginForm();
      setupAdminForgotPasswordForm();
      setupAdminResetPasswordForm();
      setupAdminActivateAccountForm();
      setupAdminUserInviteForm();
      setupAdminUserActions();
      setupAdminOrderStatusForm();
      setupAdminShippingForm();
      setupAdminFulfilment();
      setupAdminProductFilterForm();
      setupAdminProductForm();
      setupAdminProductImages();
      setupAdminProductVariants();
      setupAdminDigitalAsset();
      setupAdminWelcomeGiftAssets();
      setupAdminReviewModeration();
      setupAdminAffiliateFilterForm();
      setupAdminAffiliateForm();
      setupAdminAffiliateActions();
      setupAdminReferralAffiliateFilterForm();
      setupAdminReferralAffiliateForm();
      setupAdminReferralAffiliateActions();
      setupAdminCouponForm();
      setupAdminCouponActions();
      setupAdminOutreachContactFilterForm();
      setupAdminOutreachContactForm();
      setupAdminCrmWorkflow();
      setupAdminFollowUpWorkflow();
      setupAdminOutreachSuppressionFilterForm();
      setupAdminOutreachImport();
      setupAdminOutreachCampaignForm();
      setupAdminOutreachCampaignDetailActions();
      setupAdminOutreachBulkSend();
      setupAdminAffiliateProductSettingFilterForm();
      setupAdminAffiliateProductSettingForm();
      setupAdminAffiliateProductSettingActions();
      setupAdminAffiliateApplicationActions();
      setupAdminReferralSettingsForm();
      setupAdminDeliverySettingsForm();
      setupAdminPreorderSettingsForm();
      setupAdminCommissionFilterForm();
      setupAdminCommissionActions();
      setupAdminCommissionReverseForm();
      setupAdminPayoutActions();
      setupAdminPaymentConfirmation();
      setupDescriptionEditors();
      setupAdminBrandKnowledgeFilterForm();
      setupAdminBrandKnowledgeForm();
      setupAdminBrandKnowledgeActions();
      setupAdminContentPillarFilterForm();
      setupAdminContentPillarForm();
      setupAdminCampaignBriefFilterForm();
      setupAdminCampaignBriefForm();
      setupAdminCampaignBriefActions();
      setupAdminContentRecordForm();
      setupAdminContentPillarActions();
      setupAdminAudienceFilterForm();
      setupAdminAudienceForm();
      setupAdminAudienceActions();
      setupAdminContextPreviewForm();
      setupMarketingLinkBuilder();
      // Milestone 207: checkout lifecycle admin actions.
      setupAdminCheckoutActions();
      // Milestone 208: analytics period filter, CSV export, advertising spend.
      setupAdminAnalyticsActions();
      // Milestone 209: ChatGPT connection (keys, approvals).
      setupAdminChatgptActions();
    });
  }

  window.addEventListener("popstate", onRouteChange);
  keepHistoryPrivate(); // must stay after the app's last popstate listener
  // Milestone 207: see restoreCheckoutAfterPayment().
  window.addEventListener("seasonedz:navigation", (event) => {
    if (event.detail?.path === "/checkout") restoreCheckoutAfterPayment();
  });
  onRouteChange();
  updateHeaderCounters();
}

// The header is only rendered once at mount time (it never gets
// replaced like #main-content does), so it needs to be kept in sync
// with the route by hand: pre-fill the search box with the current
// ?q= term, and close the mobile menu after any navigation. Fires on
// "popstate" (Back/Forward, and every navigateTo() call — see
// js/navigation.js) as well as once directly at mount, matching the
// old hashchange-based behaviour.
function onRouteChange() {
  const input = document.querySelector(".site-header__search input[type=search]");
  if (input) {
    const params = new URLSearchParams(window.location.search);
    input.value = params.get("q") || "";
  }

  document.querySelector(".site-header__collapsible")?.classList.remove("is-open");
  document.querySelector(".site-header__mobile-toggle")?.setAttribute("aria-expanded", "false");
  closeNavMoreMenu();
}

// Version 7, Milestone 168C: the desktop "More" nav dropdown (see
// components/header.js's renderMoreMenu()). Closing on navigation
// mirrors the mobile panel's own onRouteChange() behaviour above — a
// selected destination should never leave a stale open dropdown behind.
function closeNavMoreMenu() {
  const trigger = document.getElementById("nav-more-trigger");
  const panel = document.getElementById("nav-more-panel");
  if (!trigger || !panel || panel.hidden) return;
  panel.hidden = true;
  trigger.setAttribute("aria-expanded", "false");
}

// Click-outside-to-close and Escape-to-close (with focus return to the
// trigger, matching setupMobileMenu()'s own Escape behaviour) — the
// open/close-on-click-of-the-trigger-itself behaviour instead reuses
// the existing generic aria-expanded/hidden toggle idiom via
// data-action="toggle-nav-more" (see handleToggleNavMore, wired
// through setupProductActions()'s delegated click handler below).
function setupNavMoreMenu() {
  document.addEventListener("click", (event) => {
    const trigger = document.getElementById("nav-more-trigger");
    const panel = document.getElementById("nav-more-panel");
    if (!trigger || !panel || panel.hidden) return;
    if (trigger.contains(event.target) || panel.contains(event.target)) return;
    closeNavMoreMenu();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const trigger = document.getElementById("nav-more-trigger");
    const panel = document.getElementById("nav-more-panel");
    if (!trigger || !panel || panel.hidden) return;
    closeNavMoreMenu();
    trigger.focus();
  });
}

// Version 7, Milestone 150: aria-expanded now tracks open state (was
// previously just a visual class toggle with no accessible state),
// and Escape closes the menu and returns focus to the toggle button —
// the standard expected behaviour for any disclosure/menu widget.
function setupMobileMenu() {
  const toggle = document.querySelector(".site-header__mobile-toggle");
  const panel = document.querySelector(".site-header__collapsible");
  if (!toggle || !panel) return;

  const setOpen = (isOpen) => {
    panel.classList.toggle("is-open", isOpen);
    toggle.setAttribute("aria-expanded", String(isOpen));
  };

  toggle.addEventListener("click", () => {
    setOpen(!panel.classList.contains("is-open"));
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!panel.classList.contains("is-open")) return;
    setOpen(false);
    toggle.focus();
  });
}

// Version 7, Milestone 97: falls back to the original, untouched image
// URL if a Supabase transform URL (see js/imageTransforms.js) ever
// fails to load, so a transform-endpoint hiccup never shows a broken
// image. "error" doesn't bubble, so this listens on the capture phase
// at the document level instead of delegating the usual bubbling way
// — the only way to catch it from every <img> across every page
// without attaching a listener per-image. Checking `img.src ===
// original` before swapping avoids an infinite loop if the original
// URL also fails to load.
function setupImageFallback() {
  const useOriginal = (img) => {
    const original = img.dataset.originalSrc;
    if (!original || img.src === original) return;
    img.src = original;
  };
  document.addEventListener(
    "error",
    (event) => {
      if (event.target instanceof HTMLImageElement) useOriginal(event.target);
    },
    true
  );
  // Milestone 213: prerendered images can fail before this listener exists.
  document.querySelectorAll("img[data-original-src]").forEach((img) => {
    if (img.complete && img.naturalWidth === 0 && img.currentSrc) useOriginal(img);
  });
}

// Milestone 190B, Part AS: the one action on pages/lazyLoadError.js's
// safe fallback state (shown when a lazy-loaded route's dynamic
// import() fails — see router.js's lazyPage()). A plain reload is the
// correct fix specifically for the stale-chunk-after-a-redeploy case,
// since it re-fetches the current index.html and its current chunk
// hashes.
function setupLazyLoadErrorRetry() {
  document.addEventListener("click", (event) => {
    if (event.target.closest('[data-action="reload-page"]')) window.location.reload();
  });
}

// Delegated so it keeps working no matter which page is currently
// rendered inside #main-content.
function setupHeaderSearch() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest(".site-header__search");
    if (!form) return;

    event.preventDefault();

    const input = form.querySelector("input[type=search]");
    const term = (input?.value || "").trim();
    if (!term) return; // ignore empty/whitespace-only searches

    navigateTo(`/search?q=${encodeURIComponent(term)}`);
  });
}

// Any <select data-filter="..."> (category/price/age/stock/tag/sort on
// the shop and search results pages) updates the URL query string in
// place, which re-triggers the router via navigateTo()'s popstate event.
function setupFilterControls() {
  document.addEventListener("change", (event) => {
    const filterEl = event.target.closest("[data-filter]");
    if (!filterEl) return;

    navigateTo(buildHref(window.location.pathname, window.location.search, {
      [filterEl.dataset.filter]: filterEl.value,
    }));
  });
}

// Mobile "Show/Hide Filters" toggle (Version 7, Milestone 93B). Desktop
// never renders this button at all (see .filter-toggle in
// components.css), so this only ever runs on mobile/tablet widths.
// Purely a visibility toggle — no filter/sort logic here, that's still
// entirely setupFilterControls() above, unchanged.
function handleToggleMobileFilters(button) {
  const panelId = button.getAttribute("aria-controls");
  const panel = panelId ? document.getElementById(panelId) : null;
  if (!panel) return;

  const isOpen = panel.classList.toggle("is-open");
  button.setAttribute("aria-expanded", String(isOpen));

  const label = button.querySelector("[data-filter-toggle-label]");
  if (label) label.textContent = isOpen ? "Hide Filters" : "Show Filters";
}

// The cart page's quantity input (data-action="cart-update") is typed
// into directly, so it needs its own "change" handler rather than the
// click-based one below.
function setupCartQuantityInput() {
  document.addEventListener("change", (event) => {
    const input = event.target.closest('[data-action="cart-update"]');
    if (!input) return;

    const quantity = Math.max(1, parseInt(input.value, 10) || 1);
    // Version 7, Milestone 159: keyed by lineId, not productId — see
    // cart.js's own computeLineId comment. Identical to productId for
    // an unwrapped line, so this is a no-op change for every existing
    // (non-gift-wrapped) cart entry.
    updateCartQuantity(input.dataset.lineId, quantity);
    rerenderCurrentRoute();
    updateHeaderCounters();
  });
}

// Reads the product fields a card/details/wishlist button carries in
// its data-* attributes, in the shape cart.js/wishlist.js expect.
function readProductFromButton(buttonEl) {
  return {
    productId: buttonEl.dataset.productId,
    slug: buttonEl.dataset.slug,
    name: buttonEl.dataset.name,
    price: parseFloat(buttonEl.dataset.price),
    image: buttonEl.dataset.image,
    category: buttonEl.dataset.category,
    productType: buttonEl.dataset.productType || "PHYSICAL",
    // Milestone 181, Part K: a display-only snapshot carried onto the
    // cart line at add-time (cart.js's addToCart()) so the cart page can
    // show a "Preorder" badge/release date without re-fetching the live
    // catalogue on every render — the backend independently re-derives
    // the real preorder status from the live Product at checkout time
    // regardless (see order.service.ts's verifyItems()), so a stale
    // snapshot here can never affect what's actually charged.
    isPreorder: buttonEl.dataset.isPreorder === "true",
    preorderReleaseAt: buttonEl.dataset.preorderReleaseAt || null,
    // Milestone 188: absent for every card/wishlist button and every
    // simple-product detail page — only productDetails.js's Add to
    // Cart button ever carries these, and only once a variant is
    // actually resolved (see updateVariantSelectionUI() below).
    variantId: buttonEl.dataset.variantId || null,
    variantLabel: buttonEl.dataset.variantLabel || null,
  };
}

// One delegated listener handles every cart/wishlist/quantity action
// across every page, since #main-content is replaced on every route
// change and per-render listeners would need re-binding.
function setupProductActions() {
  document.addEventListener("click", (event) => {
    const actionEl = event.target.closest("[data-action]");
    if (!actionEl) return;

    const action = actionEl.dataset.action;

    if (action === "add-to-cart") {
      handleAddToCart(actionEl);
    } else if (action === "toggle-wishlist") {
      handleToggleWishlist(actionEl);
    } else if (action === "notify-when-in-stock") {
      handleNotifyWhenInStock(actionEl);
    } else if (action === "cart-increase") {
      increaseCartQuantity(actionEl.dataset.lineId);
      rerenderCurrentRoute();
      updateHeaderCounters();
    } else if (action === "cart-decrease") {
      decreaseCartQuantity(actionEl.dataset.lineId);
      rerenderCurrentRoute();
      updateHeaderCounters();
    } else if (action === "cart-remove") {
      // Captured before removal — removeFromCart() only takes a
      // lineId, so the real name/price/quantity being removed has to
      // be read here for trackRemoveFromCart() (js/analytics.js).
      const removedItem = getCart().find((item) => item.lineId === actionEl.dataset.lineId);
      removeFromCart(actionEl.dataset.lineId);
      if (removedItem) trackRemoveFromCart(removedItem);
      rerenderCurrentRoute();
      updateHeaderCounters();
      showToast("Item removed from cart.");
    } else if (action === "toggle-gift-wrap") {
      handleToggleGiftWrap(actionEl);
    } else if (action === "clear-cart") {
      clearCart();
      rerenderCurrentRoute();
      updateHeaderCounters();
      showToast("Cart cleared.");
    } else if (action === "wishlist-remove") {
      removeFromWishlist(actionEl.dataset.productId);
      rerenderCurrentRoute();
      updateHeaderCounters();
      showToast("Item removed from wishlist.");
    } else if (action === "clear-wishlist") {
      clearWishlist();
      rerenderCurrentRoute();
      updateHeaderCounters();
      showToast("Wishlist cleared.");
    } else if (action === "qty-increase" || action === "qty-decrease") {
      adjustQuantity(actionEl, action === "qty-increase" ? 1 : -1);
    } else if (action === "retry-payfast") {
      handleRetryPayfast(actionEl);
    } else if (action === "provisional-try-again") {
      handleProvisionalTryAgain(actionEl);
    } else if (action === "admin-logout") {
      handleAdminLogout();
    } else if (action === "admin-logout-all") {
      handleAdminLogoutAllSessions();
    } else if (action === "toggle-mobile-filters") {
      handleToggleMobileFilters(actionEl);
    } else if (action === "toggle-faq") {
      handleToggleFaq(actionEl);
    } else if (action === "toggle-nav-more") {
      handleToggleNavMore(actionEl);
    } else if (action === "toggle-gift-view-more") {
      handleToggleGiftViewMore(actionEl);
    } else if (action === "toggle-view-more") {
      handleToggleViewMore(actionEl);
    } else if (action === "start-enquiry") {
      document.querySelector('form[data-enquiry-type] input[name="name"]')?.focus();
    } else if (action === "scroll-to-newsletter") {
      handleScrollToNewsletter();
    } else if (action === "request-download") {
      handleRequestDownload(actionEl);
    } else if (action === "select-variant-option") {
      handleSelectVariantOption(actionEl);
    }
  });
}

// Version 7, Milestone 150: homepage FAQ accordion (see
// components/homeFaqAccordion.js) — toggles this one item's own
// panel/aria-expanded state without touching any other item, so
// multiple can be open at once (a simple, predictable behaviour that
// needs no extra "close others" bookkeeping).
function handleToggleFaq(triggerEl) {
  const panel = document.getElementById(triggerEl.getAttribute("aria-controls"));
  if (!panel) return;

  const isOpen = triggerEl.getAttribute("aria-expanded") === "true";
  triggerEl.setAttribute("aria-expanded", String(!isOpen));
  panel.hidden = isOpen;
}

// Version 7, Milestone 168C: desktop header "More" nav dropdown — same
// generic aria-expanded/hidden toggle idiom as handleToggleFaq above,
// kept as its own small function (rather than reused directly) so its
// name stays clear about what it's for; see setupNavMoreMenu() for the
// outside-click/Escape-close behaviour this alone doesn't cover.
function handleToggleNavMore(triggerEl) {
  const panel = document.getElementById(triggerEl.getAttribute("aria-controls"));
  if (!panel) return;

  const isOpen = triggerEl.getAttribute("aria-expanded") === "true";
  triggerEl.setAttribute("aria-expanded", String(!isOpen));
  panel.hidden = isOpen;
}

// Version 7, Milestone 159: shows/hides the optional gift-message field
// when the "Make it a gift" checkbox is toggled (see
// pages/productDetails.js's renderGiftWrapOption()). Never clears
// whatever the customer already typed when unchecking — the field is
// just hidden, and handleAddToCart() only reads it at all when the
// checkbox is checked, so a hidden, previously-typed message can never
// leak into an unwrapped line.
function handleToggleGiftWrap(checkboxEl) {
  const field = document.getElementById(checkboxEl.getAttribute("aria-controls"));
  if (!field) return;

  checkboxEl.setAttribute("aria-expanded", String(checkboxEl.checked));
  field.hidden = !checkboxEl.checked;
}

// Version 7, Milestone 158: "Thoughtful Gifts" View More/View Less (see
// pages/home.js's renderGiftingSection()). Only ever toggles the plain
// `hidden` attribute on cards already marked data-gift-card-extra="true"
// at render time — never adds/removes cards, never re-fetches, never
// auto-selects anything. Collapsing returns focus/scroll to the section
// heading rather than leaving the customer stranded below a grid that
// just shrank out from under them. No animation is used either way, so
// there's nothing that needs a separate prefers-reduced-motion branch
// for the show/hide itself — only the scroll-into-view on collapse
// checks it, since "smooth" scrolling is real motion.
function handleToggleGiftViewMore(buttonEl) {
  const grid = document.getElementById(buttonEl.getAttribute("aria-controls"));
  if (!grid) return;

  const isExpanded = buttonEl.getAttribute("aria-expanded") === "true";
  const extraCards = grid.querySelectorAll('[data-gift-card-extra="true"]');

  if (isExpanded) {
    extraCards.forEach((card) => {
      card.hidden = true;
    });
    buttonEl.setAttribute("aria-expanded", "false");
    buttonEl.textContent = "View More";

    const heading = document.getElementById("gifting-section-heading");
    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    heading?.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
  } else {
    extraCards.forEach((card) => {
      card.hidden = false;
    });
    buttonEl.setAttribute("aria-expanded", "true");
    buttonEl.textContent = "View Less";
  }
}

// "Notify Me" on a not-yet-available digital product (see
// pages/home.js's Digital Colouring Books section) scrolls to the
// real newsletter form on the same page rather than linking to it —
// an in-page <a href="#..."> would be intercepted by router.js's own
// click handling (every internal link goes through navigateTo(), see
// its own comment on why) and trigger a full route re-render instead
// of a smooth scroll, so this is a plain DOM scroll + focus instead.
function handleScrollToNewsletter() {
  const form = document.querySelector("[data-newsletter-form]");
  if (!form) return;

  form.scrollIntoView({ behavior: "smooth", block: "center" });
  form.querySelector("#newsletter-email")?.focus();
}

// Version 7, Milestone 167: generic "View More"/"View Less" for any
// homepage grid built with components/expandableGrid.js's
// renderExpandableGrid() — currently Digital Colouring Books. A
// separate implementation from Thoughtful Gifts' own
// handleToggleGiftViewMore (untouched, already shipped) — see that
// function's own comment for why this isn't a refactor of it. Reads
// which cards to reveal via the generic data-extra-card="true"
// attribute (not gift-specific), and an optional data-scroll-target on
// the button itself for where to scroll on collapse, rather than a
// hardcoded element id.
function handleToggleViewMore(buttonEl) {
  const grid = document.getElementById(buttonEl.getAttribute("aria-controls"));
  if (!grid) return;

  const isExpanded = buttonEl.getAttribute("aria-expanded") === "true";
  const extraCards = grid.querySelectorAll('[data-extra-card="true"]');

  if (isExpanded) {
    extraCards.forEach((card) => {
      card.hidden = true;
    });
    buttonEl.setAttribute("aria-expanded", "false");
    buttonEl.textContent = "View More";

    const scrollTargetId = buttonEl.dataset.scrollTarget;
    const target = scrollTargetId ? document.getElementById(scrollTargetId) : null;
    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target?.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
  } else {
    extraCards.forEach((card) => {
      card.hidden = false;
    });
    buttonEl.setAttribute("aria-expanded", "true");
    buttonEl.textContent = "View Less";
  }
}

// Version 7, Milestone 159: reads the optional gift-wrap checkbox/
// message from the same .product-details container, if present (the
// section only renders at all for a PHYSICAL product — see
// pages/productDetails.js's renderGiftWrapOption()). Returns
// giftWrap:false with no message read at all when the checkbox isn't
// checked, or doesn't exist (shop-grid/homepage quick-add, wishlist —
// none of those have this section), so every non-detail-page Add to
// Cart button keeps adding a plain, unwrapped line exactly as before.
function readGiftOptionsFromProductDetails(buttonEl) {
  const container = buttonEl.closest(".product-details");
  const checkbox = container?.querySelector("#giftWrapCheckbox");
  if (!checkbox?.checked) return { giftWrap: false, giftMessage: null };

  const messageInput = container.querySelector("#giftMessageInput");
  return { giftWrap: true, giftMessage: messageInput?.value.trim() || null };
}

// Add to Cart on the product details page must use the selected
// quantity; everywhere else (product cards, wishlist page) there's no
// quantity selector nearby, so it defaults to 1.
// Version 7, Milestone 171E: a disabled HTML button never dispatches a
// click at all — this `disabled` check is defense in depth, not the
// real gate (every out-of-stock Add to Cart button this milestone adds
// is rendered with the `disabled` attribute in the first place; see
// productCard.js/productDetails.js/wishlistItem.js).
function handleAddToCart(buttonEl) {
  if (buttonEl.disabled) return;

  const quantityInput = buttonEl.closest(".product-details")?.querySelector(".quantity-selector__input");
  const quantity = quantityInput ? Math.max(1, parseInt(quantityInput.value, 10) || 1) : 1;

  const product = readProductFromButton(buttonEl);
  const giftOptions = readGiftOptionsFromProductDetails(buttonEl);
  addToCart(product, quantity, giftOptions);
  trackAddToCart(product, quantity);

  updateHeaderCounters();
  showToast(giftOptions.giftWrap ? `${product.name} (gift wrapped) added to cart.` : `${product.name} added to cart.`);
}

// Milestone 188: updates the whole purchase area in place — price,
// availability text, quantity max, main gallery image, and the Add to
// Cart button's own data-* attributes — as the customer picks option
// values, without a full page re-render (matching this file's existing
// gallery-slider precedent). Also keeps the ?variant= URL query
// parameter in sync via history.replaceState (no navigation, so this
// never triggers the router or a component re-render) — the same
// canonical page, deep-linkable to a specific variant (the Merchant
// Center feed and shared cart/order links use this same parameter; see
// scripts/generate-static-routes.mjs and cartItem.js).
function handleSelectVariantOption(buttonEl) {
  if (buttonEl.disabled) return;

  const container = buttonEl.closest("[data-variant-selector]");
  const root = buttonEl.closest(".product-details");
  if (!container || !root) return;

  let groups, variants;
  try {
    groups = JSON.parse(container.dataset.variantOptions);
    variants = JSON.parse(container.dataset.variants);
  } catch {
    return;
  }

  const selection = {};
  container.querySelectorAll("[data-variant-group]").forEach((groupEl) => {
    const activeBtn = groupEl.querySelector(".variant-option-btn.is-active");
    if (activeBtn) selection[groupEl.dataset.variantGroup] = activeBtn.dataset.value;
  });
  selection[buttonEl.dataset.group] = buttonEl.dataset.value;

  const groupNames = groups.map((group) => group.name);
  const selectedVariant = findVariantForSelection(variants, groupNames, selection);

  // Re-render every option button's selected/selectable state — a
  // choice in one group can make values in ANOTHER group newly valid
  // or newly invalid, not just the group that was just clicked.
  container.querySelectorAll("[data-variant-group]").forEach((groupEl) => {
    const groupName = groupEl.dataset.variantGroup;
    groupEl.querySelectorAll(".variant-option-btn").forEach((btn) => {
      const value = btn.dataset.value;
      const isSelected = selection[groupName] === value;
      const isSelectable = isValueSelectable(variants, groupName, value, selection);
      btn.classList.toggle("is-active", isSelected);
      btn.classList.toggle("is-disabled", !isSelectable);
      btn.disabled = !isSelectable;
      btn.setAttribute("aria-pressed", String(isSelected));
    });
  });

  const priceRow = root.querySelector("[data-variant-price-row]");
  if (priceRow) {
    if (selectedVariant) {
      priceRow.innerHTML = `<span class="product-details__price">R${selectedVariant.price.toFixed(2)}</span>`;
    } else {
      const min = variants.length ? Math.min(...variants.map((v) => v.price)) : null;
      priceRow.innerHTML = min !== null ? `<span class="product-details__price">From R${min.toFixed(2)}</span>` : `<span class="product-details__price">Select options</span>`;
    }
  }

  const stockLabelEl = root.querySelector("[data-variant-stock-label]");
  if (stockLabelEl) {
    const label = selectedVariant ? (selectedVariant.stockQuantity > 0 ? "In Stock" : "Out of Stock") : "Select options to see availability";
    stockLabelEl.textContent = label;
    stockLabelEl.classList.toggle("product-details__stock--out", label === "Out of Stock");
  }

  // Milestone 188A, Part L: only this specific selected variant's own
  // ISBN — hidden entirely whenever the selected variant (or no
  // variant at all) has none.
  const isbnEl = root.querySelector("[data-variant-isbn-display]");
  if (isbnEl) {
    if (selectedVariant?.isbn) {
      isbnEl.textContent = `ISBN: ${selectedVariant.isbn}`;
      isbnEl.hidden = false;
    } else {
      isbnEl.textContent = "";
      isbnEl.hidden = true;
    }
  }

  const quantitySelector = root.querySelector(".quantity-selector");
  const quantityInput = quantitySelector?.querySelector(".quantity-selector__input");
  if (quantitySelector && quantitySelector.hasAttribute("data-max-quantity")) {
    const max = selectedVariant ? selectedVariant.stockQuantity : 0;
    quantitySelector.dataset.maxQuantity = String(max);
    if (quantityInput) {
      quantityInput.value = String(Math.max(1, Math.min(max || 1, parseInt(quantityInput.value, 10) || 1)));
    }
  }

  const addToCartBtn = root.querySelector("[data-variant-add-to-cart]");
  if (addToCartBtn) {
    const isPreorder = container.dataset.isPreorder === "true";
    const outOfStock = !selectedVariant || selectedVariant.stockQuantity <= 0;
    addToCartBtn.disabled = outOfStock;
    addToCartBtn.setAttribute("aria-disabled", String(outOfStock));
    if (!selectedVariant) {
      addToCartBtn.textContent = "Select Options";
    } else if (outOfStock) {
      addToCartBtn.textContent = "Out of Stock";
    } else {
      addToCartBtn.textContent = isPreorder ? "Add Preorder to Cart" : "Add to Cart";
      addToCartBtn.dataset.action = "add-to-cart";
      addToCartBtn.dataset.productId = container.dataset.productId;
      addToCartBtn.dataset.slug = container.dataset.productSlug;
      addToCartBtn.dataset.name = container.dataset.productName;
      addToCartBtn.dataset.price = String(selectedVariant.price);
      addToCartBtn.dataset.image = selectedVariant.imageUrl || container.dataset.productImage;
      addToCartBtn.dataset.productType = container.dataset.productType;
      addToCartBtn.dataset.isPreorder = container.dataset.isPreorder;
      addToCartBtn.dataset.preorderReleaseAt = container.dataset.preorderReleaseAt || "";
      addToCartBtn.dataset.variantId = selectedVariant.id;
      addToCartBtn.dataset.variantLabel = buildVariantLabel(selectedVariant.optionValues, groups);
    }

    // Milestone 198.2 pre-launch audit fix: the "Notify Me When
    // Available" button/banner are only ever rendered once, at page
    // load, based on whichever variant was selected then (see
    // productDetails.js). Without this, switching to an in-stock
    // variant left a stale, still-clickable Notify Me button sitting
    // right alongside the now-active Add to Cart button — hide it the
    // instant the selected variant is no longer out of stock.
    const notifyBtn = root.querySelector('[data-action="notify-when-in-stock"]');
    if (notifyBtn) {
      notifyBtn.hidden = !outOfStock;
      const stockAlertBanner = root.querySelector("[data-stock-alert-banner]");
      if (stockAlertBanner) stockAlertBanner.hidden = true;
    }
  }

  // Milestone 197: rebuilds the ENTIRE gallery — main image, thumbnail
  // strip, prev/next state and the data-images blob the lightbox/slider
  // reads from — not just mainImage.src, so a variant's own thumbnails
  // actually appear and switching back to a variant (or "no selection")
  // with no dedicated images correctly restores the full product-level
  // gallery rather than leaving a stale single image behind. Uses the
  // exact same resolveGalleryImages()/buildGalleryInner() helpers as
  // the initial page render (pages/productDetails.js's renderGallery())
  // so the two can never disagree on which images should be showing.
  const galleryEl = root.querySelector("[data-gallery]");
  if (galleryEl) {
    let baseGallery;
    try {
      baseGallery = JSON.parse(container.dataset.productGallery);
    } catch {
      baseGallery = [container.dataset.productImage];
    }
    const productName = container.dataset.productName;
    const images = resolveGalleryImages(baseGallery, selectedVariant?.images);
    const { innerHtml, galleryData } = buildGalleryInner(images, productName);
    galleryEl.innerHTML = innerHtml;
    galleryEl.dataset.currentIndex = "0";
    galleryEl.dataset.images = JSON.stringify(galleryData);
  }

  try {
    const url = new URL(window.location.href);
    if (selectedVariant) {
      url.searchParams.set("variant", selectedVariant.id);
    } else {
      url.searchParams.delete("variant");
    }
    replaceAddress(url.pathname + url.search, window.history.state);
  } catch {
    // URL/history unavailable in this environment — never fatal, the
    // selector still works, it just won't deep-link.
  }
}

// Version 7, Milestone 152: secure digital downloads. One handler
// covers both the logged-in customer path (accountOrderDetail.js) and
// the guest secure-token path (guestDownloadPage.js) — the button's own
// data-guest-token attribute (present only on the guest page) decides
// which API call to make. Every click generates a fresh, short-lived
// signed URL server-side; nothing here caches or reuses one.
async function handleRequestDownload(buttonEl) {
  const orderItemId = buttonEl.dataset.orderItemId;
  const guestToken = buttonEl.dataset.guestToken;
  if (!orderItemId) return;

  const card = buttonEl.closest("[data-digital-downloads-banner-host]");
  const banner = card?.querySelector("[data-digital-download-banner]");
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const originalText = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = "Generating link...";

  try {
    const response = guestToken ? await requestGuestDownload(guestToken, orderItemId) : await requestCustomerDownload(orderItemId);
    const url = response?.data?.url;
    if (url) {
      // Opens in a new tab, same as every other external/download link
      // in this app (marketplace links, tracking URLs) — never
      // navigates the current SPA page away from the order/downloads
      // view the customer is looking at.
      window.open(url, "_blank", "noopener,noreferrer");
    }
  } catch (error) {
    const message =
      error instanceof ApiError
        ? error.message
        : "We could not generate a download link right now. Please try again shortly.";
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    } else {
      window.alert(message);
    }
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = originalText;
  }
}

// Toggling wishlist state only needs to update the button that was
// clicked (see patchWishlistButton) — the product card grid it lives in
// doesn't otherwise depend on wishlist state, so a full page re-render
// isn't needed and would just reset scroll/focus for no reason.
function handleToggleWishlist(buttonEl) {
  const product = readProductFromButton(buttonEl);
  const isActive = toggleWishlist(product);

  patchWishlistButton(buttonEl, isActive);
  updateHeaderCounters();
  showToast(isActive ? `${product.name} added to wishlist.` : `${product.name} removed from wishlist.`);

  // Version 7, Milestone 174C: best-effort server sync — the guest,
  // Local-Storage wishlist above is the source of truth either way, so
  // a failure here (401 for a guest, or any network error) is silently
  // ignored rather than shown to the visitor. See wishlist.service.ts's
  // own header comment.
  const syncCall = isActive ? addToServerWishlist(product.productId) : removeFromServerWishlist(product.productId);
  syncCall.catch(() => {});
}

// Version 7, Milestone 174C: back-in-stock — logged-in only (see
// stockAlert.service.ts's own header comment). A 401 here means the
// visitor isn't logged in; shown as a clear, actionable message rather
// than a generic error, since "please log in" is genuinely the fix.
async function handleNotifyWhenInStock(buttonEl) {
  const productId = buttonEl.dataset.productId;
  const banner = document.querySelector("[data-stock-alert-banner]");
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
  buttonEl.disabled = true;

  try {
    await subscribeToStockAlert(productId);
    buttonEl.textContent = "We'll Email You";
    if (banner) {
      banner.className = "form-banner form-banner--success";
      banner.textContent = "You're on the list. We'll email you as soon as this is back in stock.";
      banner.hidden = false;
    }
  } catch (error) {
    buttonEl.disabled = false;
    if (banner) {
      banner.className = "form-banner form-banner--error";
      banner.textContent = error instanceof ApiError && error.status === 401 ? "Please log in to get a back-in-stock alert." : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// Updates a wishlist button's visual state in place. Product cards use
// an icon-only circular button (product-card__wishlist); the product
// details page uses a full-width heart-icon-plus-label button instead
// (product-details__wishlist-btn, Version 7, Milestone 168C).
function patchWishlistButton(buttonEl, isActive) {
  const name = buttonEl.dataset.name || "product";

  buttonEl.classList.toggle("is-active", isActive);
  buttonEl.setAttribute("aria-pressed", String(isActive));

  if (buttonEl.classList.contains("product-card__wishlist")) {
    buttonEl.innerHTML = isActive ? "&#9829;" : "&#9825;";
    buttonEl.setAttribute("aria-label", isActive ? `Remove ${name} from wishlist` : `Add ${name} to wishlist`);
  } else if (buttonEl.classList.contains("product-details__wishlist-btn")) {
    const icon = isActive ? "&#9829;" : "&#9825;";
    const label = isActive ? "Remove from Wishlist" : "Add to Wishlist";
    buttonEl.innerHTML = `<span aria-hidden="true">${icon}</span> ${label}`;
  } else {
    buttonEl.textContent = isActive ? "Remove from Wishlist" : "Add to Wishlist";
  }
}

// Version 7, Milestone 171E: clamps against the selector's own
// data-max-quantity (product detail page only — see productDetails.js —
// set to the product's real stockQuantity) so the customer can never
// select more than is actually in stock. Absent on any other quantity
// selector (e.g. the cart page's own +/- controls), which keeps this
// unbounded exactly as before — the backend independently re-validates
// requested quantity against live stock at order-creation time either
// way (see order.service.ts's verifyItems()), so this is a UX guard,
// never the actual limit's enforcement point.
function adjustQuantity(buttonEl, delta) {
  const selector = buttonEl.closest(".quantity-selector");
  const input = selector?.querySelector(".quantity-selector__input");
  if (!input) return;

  const maxRaw = selector.dataset.maxQuantity;
  const max = maxRaw ? parseInt(maxRaw, 10) : Infinity;
  const current = parseInt(input.value, 10) || 1;
  input.value = Math.min(max, Math.max(1, current + delta));
}

// Guest checkout form: validate on submit, show field-level errors,
// clear a field's error as soon as the customer edits it, and create a
// demo order on success. Delegated (like everything else here) since
// the form only exists while #main-content is showing the checkout page.
// Milestone 206: checkout locker picker. The list itself is drawn by
// lockerChoice.js (shared with the owner's preview since 206.9). Results come from the server
// (which cleans them); they are still escaped here. Picking a result fills
// the hidden lockerId/lockerName/lockerProvider/lockerAddress inputs.
// Milestone 206.10: five results first ("Show more lockers" adds five at a
// time), the search folds into a summary once a locker is picked, and the
// pick is kept for this browser tab (see lockerChoice.js).
async function runLockerSearch(picker) {
  const input = picker.querySelector("[data-locker-search]");
  const status = picker.querySelector("[data-locker-status]");
  const results = picker.querySelector("[data-locker-results]");
  const more = picker.querySelector('[data-action="show-more-lockers"]');
  const query = (input?.value || "").trim();
  if (query.length < 2) {
    if (status) status.textContent = "Type at least 2 characters of a suburb, town, postal code or locker name.";
    return;
  }
  // Milestone 206.11: the same search already shown (or still loading) is
  // not run again: a second identical answer would redraw the list and
  // undo a locker the customer had just picked. A failed search can be
  // retried.
  if (picker.dataset.lockerQuery === query && picker.dataset.lockerSearchState !== "failed") return;
  picker.dataset.lockerQuery = query;
  picker.dataset.lockerSearchState = "loading";
  // Only the latest search may draw its results (a slow earlier answer
  // must not replace a newer one).
  const searchId = String(Number(picker.dataset.lockerSearchId || "0") + 1);
  picker.dataset.lockerSearchId = searchId;
  if (status) status.textContent = "Searching lockers...";
  try {
    const response = await searchLockers(query);
    if (picker.dataset.lockerSearchId !== searchId) return;
    picker.dataset.lockerSearchState = "done";
    const lockers = response?.data?.lockers || [];
    if (results) results.innerHTML = renderLockerChoices(lockers, { visible: LOCKER_RESULTS_FIRST });
    if (more) more.hidden = lockers.length <= LOCKER_RESULTS_FIRST;
    if (status) {
      status.textContent = !lockers.length
        ? "No lockers found. Try a nearby suburb, town or postal code."
        : lockers.length > LOCKER_RESULTS_FIRST
          ? `${lockers.length} lockers found. Showing the closest ${LOCKER_RESULTS_FIRST}. Pick one.`
          : `${lockers.length} locker${lockers.length === 1 ? "" : "s"} found. Pick one.`;
    }
  } catch (error) {
    if (picker.dataset.lockerSearchId !== searchId) return;
    picker.dataset.lockerSearchState = "failed";
    if (results) results.innerHTML = "";
    if (more) more.hidden = true;
    if (status) status.textContent = error instanceof ApiError && error.status === 429 ? "Too many searches. Please wait a minute and try again." : "Locker search isn't working right now. Please try again shortly, or choose another delivery option.";
  }
}

function showMoreLockers(picker) {
  const hiddenItems = [...picker.querySelectorAll("[data-locker-results] > li[hidden]")];
  hiddenItems.slice(0, LOCKER_RESULTS_STEP).forEach((item) => {
    item.hidden = false;
  });
  const more = picker.querySelector('[data-action="show-more-lockers"]');
  if (more) more.hidden = hiddenItems.length <= LOCKER_RESULTS_STEP;
  const shown = picker.querySelectorAll("[data-locker-results] > li:not([hidden])").length;
  const total = picker.querySelectorAll("[data-locker-results] > li").length;
  const status = picker.querySelector("[data-locker-status]");
  if (status) status.textContent = shown < total ? `Showing ${shown} of ${total} lockers. Pick one.` : `Showing all ${total} lockers. Pick one.`;
  // Keyboard users land on the first newly shown locker.
  hiddenItems[0]?.querySelector('input[name="lockerChoice"]')?.focus();
}

function setLockerFields(form, fields) {
  for (const [name, value] of Object.entries(fields)) {
    const input = form.querySelector(`[name="${name}"]`);
    if (input) input.value = value;
  }
}

// Fold the search away and show the picked locker with "Change locker".
function collapseLockerPicker(picker, fields, { focus = true } = {}) {
  const selected = picker.querySelector("[data-locker-selected]");
  const panel = picker.querySelector("[data-locker-search-panel]");
  const nameEl = picker.querySelector("[data-locker-selected-name]");
  const addressEl = picker.querySelector("[data-locker-selected-address]");
  if (nameEl) nameEl.textContent = fields.lockerName;
  if (addressEl) addressEl.textContent = fields.lockerAddress;
  if (selected) selected.hidden = false;
  if (panel) panel.hidden = true;
  if (focus) picker.querySelector('[data-action="change-locker"]')?.focus();
}

// Back to searching, with nothing picked (the server needs a fresh pick).
function reopenLockerSearch(form, { focus = true } = {}) {
  const picker = form.querySelector("[data-locker-picker]");
  if (!picker) return;
  clearCheckoutLocker();
  setLockerFields(form, { lockerId: "", lockerName: "", lockerProvider: "", lockerAddress: "", lockerToken: "" });
  picker.querySelectorAll('input[name="lockerChoice"]').forEach((radio) => {
    radio.checked = false;
  });
  const selected = picker.querySelector("[data-locker-selected]");
  const panel = picker.querySelector("[data-locker-search-panel]");
  if (selected) selected.hidden = true;
  if (panel) panel.hidden = false;
  if (focus) picker.querySelector("[data-locker-search]")?.focus();
}

function chooseLocker(radio, { collapse }) {
  const form = radio.closest("#checkout-form");
  const picker = radio.closest("[data-locker-picker]");
  if (!form || !picker) return;
  const fields = lockerFieldsFromChoice(radio);
  setLockerFields(form, fields);
  saveCheckoutLocker(fields);
  clearFieldError(form, "lockerId");
  if (collapse) collapseLockerPicker(picker, fields);
}

function setupCheckoutLockerPicker() {
  let timer = null;
  // Arrow keys move through a radio list and pick as they go; folding the
  // list on every arrow press would stop a keyboard user reaching the
  // third locker. So an arrow pick waits for Enter or Space to fold.
  let arrowPick = false;

  document.addEventListener("click", (event) => {
    const button = event.target.closest('[data-action="search-lockers"], [data-action="show-more-lockers"], [data-action="change-locker"]');
    if (!button) return;
    const picker = button.closest("[data-locker-picker]");
    if (!picker) return;
    const action = button.dataset.action;
    if (action === "search-lockers") {
      // The typing search may still be pending; this search replaces it.
      clearTimeout(timer);
      runLockerSearch(picker);
    }
    else if (action === "show-more-lockers") showMoreLockers(picker);
    else {
      const form = picker.closest("#checkout-form");
      if (form) reopenLockerSearch(form);
    }
  });

  document.addEventListener("keydown", (event) => {
    const radio = event.target.closest?.('input[name="lockerChoice"]');
    if (radio && radio.closest("#checkout-form")) {
      if (event.key.startsWith("Arrow")) {
        arrowPick = true;
      } else if (event.key === "Enter" || (event.key === " " && radio.checked)) {
        // Enter on a radio would otherwise submit the whole order.
        event.preventDefault();
        if (!radio.checked) radio.checked = true;
        chooseLocker(radio, { collapse: true });
      }
      return;
    }
    const input = event.target.closest?.("[data-locker-search]");
    if (!input || event.key !== "Enter") return;
    // Enter here searches; it must never submit the checkout form.
    event.preventDefault();
    clearTimeout(timer);
    runLockerSearch(input.closest("[data-locker-picker]"));
  });

  document.addEventListener("input", (event) => {
    const input = event.target.closest?.("[data-locker-search]");
    if (!input) return;
    clearTimeout(timer);
    if (input.value.trim().length >= 3) timer = setTimeout(() => runLockerSearch(input.closest("[data-locker-picker]")), 600);
  });

  document.addEventListener("change", (event) => {
    if (event.target.name !== "lockerChoice") return;
    if (!event.target.closest("#checkout-form")) return;
    chooseLocker(event.target, { collapse: !arrowPick });
    arrowPick = false;
  });
}

function setupCheckoutForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("#checkout-form");
    if (!form) return;

    event.preventDefault();
    handleCheckoutSubmit(form);
  });

  document.addEventListener("input", (event) => {
    const form = event.target.closest("#checkout-form");
    if (!form || !event.target.name) return;
    clearFieldError(form, event.target.name);
    saveCheckoutDraftFromForm(form);
  });

  document.addEventListener("change", (event) => {
    const form = event.target.closest("#checkout-form");
    if (form && event.target.name) saveCheckoutDraftFromForm(form);
  });

  document.addEventListener("change", (event) => {
    const form = event.target.closest("#checkout-form");
    if (!form || event.target.name !== "paymentMethod") return;
    clearFieldError(form, "paymentMethod");
    updateCheckoutSubmitLabel(form);
    trackPaymentInfoOnce(form, event.target.value);
  });

  document.addEventListener("change", (event) => {
    const form = event.target.closest("#checkout-form");
    if (!form || event.target.name !== "collectionCity") return;
    clearFieldError(form, "collectionCity");
  });

  document.addEventListener("change", (event) => {
    const form = event.target.closest("#checkout-form");
    if (!form || event.target.name !== "deliveryMethod") return;
    clearFieldError(form, "deliveryMethod");
    updateCheckoutDeliveryMethodUI(form, event.target.value);
    trackAddShippingInfo(event.target.value);
  });

  // Version 7, Milestone 174C, brief section 31: captures a checkout-
  // recovery intent once the customer has typed a plausible email and
  // has real items in cart — debounced so this never fires on every
  // keystroke. Deliberately silent either way (success or failure);
  // see checkoutIntent.controller.ts's own comment for why this must
  // never surface an error banner mid-checkout.
  let checkoutIntentTimer = null;
  document.addEventListener("blur", (event) => {
    const form = event.target.closest("#checkout-form");
    if (!form || event.target.name !== "email") return;

    const email = event.target.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;

    const items = getCart().map((item) => ({ productSlug: item.slug, quantity: item.quantity }));
    if (items.length === 0) return;

    clearTimeout(checkoutIntentTimer);
    checkoutIntentTimer = setTimeout(() => {
      captureCheckoutIntent(email, items).catch(() => {});
    }, 800);
  }, true);
}

// Version 7, Milestone 168C: switching delivery method toggles the
// address vs. collection-city fields (and their `required` attributes,
// so browser-native validation and validateCheckoutForm() agree with
// what's actually visible) and recomputes the displayed delivery fee/
// total/note in place — without a full page re-render, since only
// this one section of the page actually needs to change. Mirrors the
// exact same fee rule config/delivery.js's calculateDeliveryFee() uses
// (kept as a small local copy so this file doesn't need a new import
// for one calculation used in exactly one place).
function updateCheckoutDeliveryMethodUI(form, method) {
  const addressFields = form.querySelector("[data-delivery-address-fields]");
  const collectionFields = form.querySelector("[data-collection-fields]");
  // Version 7, Milestone 168C.1: COURIER_DOOR needs the full address;
  // COURIER_LOCKER (no real locker-picker yet) needs only city/
  // province — see checkoutPage.js's own comment on why a full street
  // address would be misleading for a method that doesn't actually
  // deliver to one.
  const requiresFullAddress = method === "COURIER_DOOR";
  const lockerPickerOn = form.dataset.lockerPickerOn === "true";
  const requiresAreaOnly = method === "COURIER_LOCKER" && !lockerPickerOn;
  const requiresAddressFields = requiresFullAddress || requiresAreaOnly;

  const lockerPicker = form.querySelector("[data-locker-picker]");
  if (lockerPicker) {
    lockerPicker.hidden = method !== "COURIER_LOCKER";
    if (method !== "COURIER_LOCKER") clearFieldError(form, "lockerId");
  }

  if (addressFields) {
    addressFields.hidden = !requiresAddressFields;

    ["city", "province"].forEach((name) => {
      const field = addressFields.querySelector(`[name="${name}"]`);
      if (field) field.required = requiresAddressFields;
      if (!requiresAddressFields) clearFieldError(form, name);
    });

    // Two separate wrappers share this attribute (street/suburb, and
    // postal code further down) — querySelectorAll, not querySelector,
    // or the second one (postal code) would stay hidden for COURIER_DOOR
    // forever, even though its own field inside is live and required.
    addressFields.querySelectorAll("[data-address-full-only]").forEach((wrapper) => {
      wrapper.hidden = !requiresFullAddress;
    });
    ["street", "suburb", "postalCode"].forEach((name) => {
      const field = addressFields.querySelector(`[name="${name}"]`);
      if (field) field.required = requiresFullAddress;
      if (!requiresFullAddress) clearFieldError(form, name);
    });

    const lockerNote = addressFields.querySelector("[data-locker-area-note]");
    if (lockerNote) lockerNote.hidden = !requiresAreaOnly;
  }

  if (collectionFields) {
    collectionFields.hidden = method !== "COLLECTION";
    collectionFields.querySelectorAll("[name=collectionCity]").forEach((cityField) => {
      cityField.required = method === "COLLECTION";
    });
    if (method !== "COLLECTION") clearFieldError(form, "collectionCity");
  }

  const physicalSubtotal = parseFloat(form.dataset.physicalSubtotal || "0");
  const hasPhysicalItems = form.dataset.hasPhysicalItems === "true";
  const subtotal = parseFloat(form.dataset.subtotal || "0");
  const giftWrapTotal = parseFloat(form.dataset.giftWrapTotal || "0");
  // Version 7, Milestone 172B.4: the checkout page's own referral/preorder
  // discount PREVIEW (see checkoutPage.js's getReferralDiscountPreview())
  // — never recomputed here on a delivery-method change, since the
  // discount is based on the qualifying product subtotal, which a
  // delivery method choice never affects. Milestone 197: kept in sync by
  // refreshCheckoutDiscountDisplay() whenever a coupon is applied/
  // removed, so this always reads the current, correct combined amount
  // regardless of which changed most recently.
  const discountTotal = parseFloat(form.dataset.discountTotal || "0");
  // Version 7, Milestone 180, Part A: read straight off the form's own
  // data attribute (set once at render time from the actual logged-in-
  // customer lookup — see checkoutPage.js), never re-guessed here.
  const isRegisteredCustomer = form.dataset.isRegisteredCustomer === "true";

  // Milestone 197.1: a display-only mirror of order.service.ts's own
  // authoritative chargedDeliveryFee override — never trusted as the
  // real charge (the backend re-resolves the coupon and recalculates
  // this fresh at actual order creation), only shown here so the
  // customer sees the correct total BEFORE submitting. Read from the
  // same dataset flag handleCouponApply()/handleCouponRemove() set,
  // never a second, independently-guessed "is a coupon active" check.
  const couponGrantsFreeDelivery = form.dataset.couponFreeDelivery === "true";

  // Milestone 205: one universal threshold now — isRegisteredCustomer
  // no longer changes this (kept above only because
  // handleCouponApply()/handleCouponRemove() still read it for
  // unrelated reasons elsewhere in this function).
  const feeForMethod = (candidateMethod) => {
    if (!hasPhysicalItems) return 0;
    if (candidateMethod !== "COURIER_LOCKER" && candidateMethod !== "COURIER_DOOR") return 0;
    if (couponGrantsFreeDelivery) return 0;
    // Live admin-configured rates, rendered onto the form by checkoutPage.js.
    const threshold = parseFloat(form.dataset.freeDeliveryThreshold ?? FREE_DELIVERY_THRESHOLD);
    const qualifiesForFree = physicalSubtotal >= threshold;
    if (qualifiesForFree) return 0;
    return candidateMethod === "COURIER_LOCKER"
      ? parseFloat(form.dataset.lockerFee ?? COURIER_LOCKER_FEE)
      : parseFloat(form.dataset.doorFee ?? COURIER_DOOR_FEE);
  };

  const deliveryFee = feeForMethod(method);
  // Milestone 197, Part 7: read back by refreshCheckoutDiscountDisplay()
  // so a coupon applied/removed AFTER a delivery method is already
  // chosen recomputes the same total this function would — never a
  // second, independently-guessed delivery fee.
  form.dataset.deliveryFee = deliveryFee;

  form.querySelectorAll("[data-delivery-method-fee]").forEach((el) => {
    const fee = feeForMethod(el.dataset.deliveryMethodFee);
    el.textContent = fee === 0 ? "FREE" : `R${fee.toFixed(2)}`;
  });

  const summary = document.querySelector(".order-summary");
  if (!summary) return;

  const labelEl = summary.querySelector("[data-order-summary-delivery-label]");
  if (labelEl) labelEl.textContent = hasPhysicalItems ? getDeliveryMethodLabel(method) : "Delivery";

  const valueEl = summary.querySelector("[data-order-summary-delivery-value]");
  if (valueEl) valueEl.textContent = deliveryFee === 0 ? "FREE" : `R${deliveryFee.toFixed(2)}`;
  // Version 7, Milestone 171E: a real delivery method has now been
  // picked — the row's own "no selection yet" styling (italic/muted,
  // see components.css) no longer applies. Selecting a radio is a
  // one-way transition (there's no UI affordance to un-check every
  // option back to none — see checkoutPage.js's own comment), so this
  // only ever needs to remove the class, never re-add it.
  valueEl?.closest(".order-summary__row")?.classList.remove("order-summary__row--delivery-pending");

  const totalEl = summary.querySelector("[data-order-summary-total-value]");
  if (totalEl) totalEl.textContent = `R${(subtotal + giftWrapTotal + deliveryFee - discountTotal).toFixed(2)}`;
  syncCheckoutFormTotal(form);

  const noteEl = summary.querySelector("[data-order-summary-delivery-note]");
  if (noteEl) {
    noteEl.textContent = getDeliveryNote(deliveryFee, hasPhysicalItems, {
      isRegisteredCustomer,
      deliveryMethod: method,
      couponFreeDelivery: couponGrantsFreeDelivery,
      couponCode: form.dataset.couponCode || null,
    }).trim();
  }
}

// Milestone 197, Part 7: recomputes the order summary's discount row and
// total after a coupon is applied/removed. Deliberately narrow — this
// never touches the delivery-method display (updateCheckoutDeliveryMethodUI's
// own job), only the discount row and the final total, both of which a
// coupon change (and only a coupon change) can affect. Coupon beats
// referral (Milestone 197's own documented stacking policy, mirrored
// exactly from order.service.ts's real createOrder() logic): whenever a
// coupon is currently applied, the referral preview amount is simply not
// used, never added on top.
// Mirrors the order summary's total next to the submit button, so a
// mobile customer sees what they will pay without scrolling past it.
function syncCheckoutFormTotal(form) {
  const target = form.querySelector("[data-checkout-total]");
  const source = document.querySelector(".order-summary [data-order-summary-total-value]");
  if (target && source && form.querySelector('input[name="deliveryMethod"]:checked')) target.textContent = source.textContent;
  updateCheckoutSubmitLabel(form);
}

// Milestone 207: one clear action, "Pay securely with PayFast", or "Place
// order" for bank transfer and for an order the discounts bring to R0.
function updateCheckoutSubmitLabel(form) {
  const button = form.querySelector("[data-checkout-submit]");
  if (!button) return;
  const method = form.querySelector('input[name="paymentMethod"]:checked')?.value || "";
  const totalText = form.querySelector('input[name="deliveryMethod"]:checked') ? form.querySelector("[data-checkout-total]")?.textContent || "" : "";
  const total = Number.parseFloat(totalText.replace(/[^0-9.]/g, ""));
  button.textContent = checkoutSubmitLabel(method, Number.isFinite(total) ? total : null);
}

// This session's draft (see js/provisionalCheckout.js). While a restored
// coupon is still being checked, its code is kept rather than dropped.
function saveCheckoutDraftFromForm(form) {
  if (form.dataset.restoringDraft === "true") return;
  const data = Object.fromEntries(new FormData(form).entries());
  saveCheckoutDraft(data, form.dataset.couponCode || form.dataset.pendingCouponCode || null);
}

function trackPaymentInfoOnce(form, method) {
  if (form.dataset.paymentInfoTracked === method) return;
  form.dataset.paymentInfoTracked = method;
  trackAddPaymentInfo(method);
}

// "Thandiwe van der Merwe" -> first "Thandiwe", last "van der Merwe".
// Validation has already made sure there are at least two words.
function splitFullName(fullName) {
  const words = String(fullName || "").trim().split(/\s+/);
  return { firstName: words[0] || "", lastName: words.slice(1).join(" ") };
}

function refreshCheckoutDiscountDisplay(form) {
  const subtotal = parseFloat(form.dataset.subtotal || "0");
  const giftWrapTotal = parseFloat(form.dataset.giftWrapTotal || "0");
  const deliveryFee = parseFloat(form.dataset.deliveryFee || "0");
  const preorderDiscountTotal = parseFloat(form.dataset.preorderDiscountTotal || "0");
  const referralDiscountTotal = parseFloat(form.dataset.referralDiscountTotal || "0");
  const couponCode = form.dataset.couponCode || "";
  const couponDiscountTotal = parseFloat(form.dataset.couponDiscountTotal || "0");

  const remainderDiscountTotal = couponCode ? couponDiscountTotal : referralDiscountTotal;
  const discountTotal = preorderDiscountTotal + remainderDiscountTotal;
  form.dataset.discountTotal = discountTotal;

  const summary = document.querySelector(".order-summary");
  if (!summary) return;

  const row = summary.querySelector("[data-order-summary-discount-row]");
  if (row) {
    row.hidden = remainderDiscountTotal <= 0;
    const labelEl = row.querySelector("[data-order-summary-discount-label]");
    if (labelEl) labelEl.textContent = couponCode ? `Coupon discount (${couponCode})` : "Referral discount";
    const valueEl = row.querySelector("[data-order-summary-discount-value]");
    if (valueEl) valueEl.textContent = `-R${remainderDiscountTotal.toFixed(2)}`;
  }

  const totalEl = summary.querySelector("[data-order-summary-total-value]");
  if (totalEl) totalEl.textContent = `R${(subtotal + giftWrapTotal + deliveryFee - discountTotal).toFixed(2)}`;
  syncCheckoutFormTotal(form);
}

// Milestone 197, Part 7/9: mirrors order.service.ts's own
// couponEligibleLines filter exactly — a line the preorder discount will
// actually cover at real order creation must never also be offered to
// this preview, or the preview could show a bigger coupon discount than
// the real, authoritative order-creation calculation will actually grant.
function getCheckoutCouponEligibleItems(form) {
  const excludedIds = new Set((form.dataset.preorderExcludedProductIds || "").split(",").filter(Boolean));
  return getCart()
    .filter((item) => !excludedIds.has(item.productId))
    .map((item) => ({
      // item.productId is the cart's own internal id, which is really
      // the product SLUG (see mappers.js's mapApiProductToFrontendShape)
      // — the backend's /api/coupons/preview never had the real database
      // id to match against, which silently zeroed every real coupon
      // application. productSlug is what order creation already sends
      // and already resolves correctly server-side.
      productSlug: item.slug,
      quantity: item.quantity,
      ...(item.variantId ? { variantId: item.variantId } : {}),
    }));
}

function setupCheckoutCouponForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-coupon-apply-form]");
    if (!form) return;
    event.preventDefault();
    handleCouponApply(form);
  });

  document.addEventListener("click", (event) => {
    const button = event.target.closest('[data-action="remove-coupon"]');
    if (!button) return;
    handleCouponRemove();
  });
}

async function handleCouponApply(applyForm) {
  const checkoutForm = document.getElementById("checkout-form");
  if (!checkoutForm) return;

  const errorEl = document.querySelector("[data-coupon-error]");
  if (errorEl) errorEl.textContent = "";

  const codeInput = applyForm.querySelector("#couponCodeInput");
  const code = codeInput?.value.trim() || "";
  if (!code) {
    if (errorEl) errorEl.textContent = "Enter a coupon code.";
    return;
  }

  const submitButton = applyForm.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    const items = getCheckoutCouponEligibleItems(checkoutForm);
    const response = await previewCouponCode(code, items);
    const result = response.data;

    if (!result.valid) {
      if (errorEl) errorEl.textContent = result.message;
      return;
    }

    checkoutForm.dataset.couponCode = result.code;
    checkoutForm.dataset.couponDiscountTotal = result.discountAmount;
    // Milestone 197.1: set BEFORE updateCheckoutDeliveryMethodUI() below,
    // which reads this exact flag to decide whether the delivery row
    // shows FREE — never a second, independently-guessed "is free
    // delivery active" check.
    checkoutForm.dataset.couponFreeDelivery = result.freeDelivery ? "true" : "false";
    const selectedMethod = checkoutForm.querySelector('input[name="deliveryMethod"]:checked')?.value;
    if (selectedMethod) updateCheckoutDeliveryMethodUI(checkoutForm, selectedMethod);
    refreshCheckoutDiscountDisplay(checkoutForm);

    applyForm.hidden = true;
    const couponToggle = applyForm.closest("[data-coupon-toggle]");
    if (couponToggle) couponToggle.hidden = true;
    const appliedBlock = document.querySelector("[data-coupon-applied-block]");
    if (appliedBlock) {
      appliedBlock.hidden = false;
      const codeEl = appliedBlock.querySelector("[data-coupon-applied-code]");
      if (codeEl) codeEl.textContent = result.code;
      // Milestone 197.1, Part 12: names the coupon's ACTUAL configured
      // benefits — never claims free delivery unless result.freeDelivery
      // is genuinely true for this coupon.
      const benefitsEl = appliedBlock.querySelector("[data-coupon-applied-benefits]");
      if (benefitsEl) {
        const discountAmount = Number(result.discountAmount) || 0;
        const parts = [];
        if (discountAmount > 0) parts.push(`R${discountAmount.toFixed(2)} discount`);
        if (result.freeDelivery) parts.push("free delivery");
        benefitsEl.textContent = parts.join(" + ");
      }
    }
  } catch (error) {
    if (errorEl) {
      errorEl.textContent = error instanceof ApiError ? error.message : "Could not check that coupon right now. Please try again shortly.";
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
    delete checkoutForm.dataset.pendingCouponCode;
    saveCheckoutDraftFromForm(checkoutForm);
  }
}

function handleCouponRemove() {
  const checkoutForm = document.getElementById("checkout-form");
  if (!checkoutForm) return;

  checkoutForm.dataset.couponCode = "";
  checkoutForm.dataset.couponDiscountTotal = "0";
  // Milestone 197.1: both benefits disappear together — removing the
  // coupon restores normal delivery calculation (or leaves it FREE if
  // the order independently qualifies via the ordinary threshold,
  // since updateCheckoutDeliveryMethodUI() below re-runs the exact same
  // threshold check it always has, now simply without this override).
  checkoutForm.dataset.couponFreeDelivery = "false";
  delete checkoutForm.dataset.pendingCouponCode;
  const selectedMethod = checkoutForm.querySelector('input[name="deliveryMethod"]:checked')?.value;
  if (selectedMethod) updateCheckoutDeliveryMethodUI(checkoutForm, selectedMethod);
  refreshCheckoutDiscountDisplay(checkoutForm);
  saveCheckoutDraftFromForm(checkoutForm);

  const errorEl = document.querySelector("[data-coupon-error]");
  if (errorEl) errorEl.textContent = "";

  const appliedBlock = document.querySelector("[data-coupon-applied-block]");
  if (appliedBlock) appliedBlock.hidden = true;
  const applyForm = document.querySelector("[data-coupon-apply-form]");
  if (applyForm) {
    applyForm.hidden = false;
    const couponToggle = applyForm.closest("[data-coupon-toggle]");
    if (couponToggle) couponToggle.hidden = false;
    const codeInput = applyForm.querySelector("#couponCodeInput");
    if (codeInput) codeInput.value = "";
  }
}

function clearFieldError(form, fieldName) {
  const errorEl = form.querySelector(`[data-error-for="${fieldName}"]`);
  if (errorEl) errorEl.textContent = "";

  const groupEl = form.querySelector(`[data-field-group="${fieldName}"]`);
  if (groupEl) {
    groupEl.classList.remove("has-error");
    return;
  }

  const inputEl = form.querySelector(`[name="${fieldName}"]`);
  if (inputEl) {
    inputEl.classList.remove("has-error");
    inputEl.removeAttribute("aria-invalid");
  }
}

function clearAllCheckoutErrors(form) {
  form.querySelectorAll(".form-field__error").forEach((el) => (el.textContent = ""));
  form.querySelectorAll(".has-error").forEach((el) => el.classList.remove("has-error"));
  form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
  clearCheckoutFormBanner(form);
}

function showCheckoutErrors(form, errors) {
  Object.entries(errors).forEach(([field, message]) => {
    const errorEl = form.querySelector(`[data-error-for="${field}"]`);
    if (errorEl) errorEl.textContent = message;

    const groupEl = form.querySelector(`[data-field-group="${field}"]`);
    if (groupEl) {
      groupEl.classList.add("has-error");
      return;
    }

    const inputEl = form.querySelector(`[name="${field}"]`);
    if (inputEl) {
      inputEl.classList.add("has-error");
      inputEl.setAttribute("aria-invalid", "true");
    }
  });
}

function focusFirstCheckoutError(form) {
  const firstErrorEl = form.querySelector(".form-field__input.has-error, .payment-methods.has-error, .delivery-methods.has-error, .collection-cities.has-error, .locker-picker.has-error");
  if (!firstErrorEl) return;

  const focusTarget = firstErrorEl.matches(".locker-picker")
    ? firstErrorEl.querySelector("[data-locker-search]")
    : firstErrorEl.matches(".payment-methods, .delivery-methods, .collection-cities")
      ? firstErrorEl.querySelector("input[type=radio]")
      : firstErrorEl;

  focusTarget?.focus();
  firstErrorEl.scrollIntoView({ behavior: "smooth", block: "center" });
}

function showCheckoutFormBanner(form, message) {
  const bannerEl = form.querySelector("[data-checkout-banner]");
  if (!bannerEl) return;

  bannerEl.textContent = message;
  bannerEl.hidden = false;
  bannerEl.scrollIntoView({ behavior: "smooth", block: "center" });
}

function clearCheckoutFormBanner(form) {
  const bannerEl = form.querySelector("[data-checkout-banner]");
  if (!bannerEl) return;

  bannerEl.textContent = "";
  bannerEl.hidden = true;
}

// Maps the backend's dotted/indexed field names (customer.email,
// deliveryAddress.postalCode, ...) onto this form's actual input
// `name` attributes, so a backend validation error can highlight the
// same field a matching client-side error would have.
const BACKEND_TO_CHECKOUT_FIELD = {
  "customer.firstName": "fullName",
  "customer.lastName": "fullName",
  "customer.email": "email",
  "customer.phone": "phone",
  deliveryMethod: "deliveryMethod",
  collectionCity: "collectionCity",
  lockerPickupPoint: "lockerId",
  "deliveryAddress.streetAddress": "street",
  "deliveryAddress.suburb": "suburb",
  "deliveryAddress.city": "city",
  "deliveryAddress.province": "province",
  "deliveryAddress.postalCode": "postalCode",
  paymentMethod: "paymentMethod",
};

// Backend errors come back as [{ field, message }]; showCheckoutErrors
// (shared with the client-side validator above) expects a
// { fieldName: message } map — any error for a field this form doesn't
// have (e.g. an `items[...]` stock problem) has nowhere to attach, so
// it's collected into the form-level banner instead.
function mapBackendErrorsToCheckoutForm(form, backendErrors) {
  const fieldErrors = {};
  const unmatched = [];

  backendErrors.forEach(({ field, message }) => {
    const formField = BACKEND_TO_CHECKOUT_FIELD[field];
    if (formField) {
      fieldErrors[formField] = message;
    } else {
      unmatched.push(message);
    }
  });

  if (Object.keys(fieldErrors).length > 0) {
    showCheckoutErrors(form, fieldErrors);
    focusFirstCheckoutError(form);
  }

  if (unmatched.length > 0) {
    showCheckoutFormBanner(form, unmatched.join(" "));
  }
}

async function handleCheckoutSubmit(form) {
  clearAllCheckoutErrors(form);

  const data = Object.fromEntries(new FormData(form).entries());
  // The payment method is pre-selected, so a customer who keeps it never
  // fires a change event. Record it here instead, once per method.
  if (data.paymentMethod) trackPaymentInfoOnce(form, data.paymentMethod);
  const { isValid, errors } = validateCheckoutForm(data);

  if (!isValid) {
    showCheckoutErrors(form, errors);
    focusFirstCheckoutError(form);
    trackCheckoutValidationError(Object.keys(errors), data.deliveryMethod);
    return;
  }

  const items = getCart();
  // Version 7, Milestone 168C.1: COURIER_DOOR sends the full address;
  // COURIER_LOCKER sends only city/province (no real locker-picker
  // exists yet — see checkoutPage.js's own comment); COLLECTION sends
  // neither.
  const requiresFullAddress = data.deliveryMethod === "COURIER_DOOR";
  const lockerChosen = data.deliveryMethod === "COURIER_LOCKER" && data.lockerPickerAvailable === "true" && Boolean(data.lockerId);
  const requiresAreaOnly = data.deliveryMethod === "COURIER_LOCKER" && !lockerChosen;
  const { firstName, lastName } = splitFullName(data.fullName);
  const payload = buildOrderPayload({
    customer: {
      firstName,
      lastName,
      email: data.email.trim(),
      phone: data.phone.trim(),
    },
    deliveryMethod: data.deliveryMethod,
    deliveryAddress: requiresFullAddress
      ? {
          street: data.street.trim(),
          suburb: data.suburb.trim(),
          city: data.city.trim(),
          province: data.province,
          postalCode: data.postalCode.trim(),
        }
      : requiresAreaOnly
        ? {
            city: data.city.trim(),
            province: data.province,
          }
        : undefined,
    collectionCity: data.deliveryMethod === "COLLECTION" ? data.collectionCity : undefined,
    lockerPickupPoint: lockerChosen
      ? lockerPickupPointFromFields(data)
      : undefined,
    deliveryNotes: (data.deliveryNotes || "").trim(),
    paymentMethod: data.paymentMethod,
    items,
    couponCode: form.dataset.couponCode || null,
  });

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    const response = await createOrder(payload);
    const orderNumber = response.data.orderNumber;
    // Milestone 207: kept for this session, so a failed or cancelled
    // payment never means typing everything again; kept on the device only
    // if the customer ticked "Remember my details".
    saveCheckoutDraft(data, form.dataset.couponCode || null);
    applyRememberChoice(data);

    // Milestone 207: a provisional PayFast checkout keeps the cart, the
    // locker and the form details until the backend confirms payment (see
    // js/provisionalCheckout.js). Only the purchased quantities are taken
    // out of the cart then, on the payment result page.
    const checkout = response.data.checkout;
    if (checkout?.provisional && checkout.token) {
      saveProvisionalCheckout({ orderNumber, token: checkout.token, reservationExpiresAt: checkout.reservationExpiresAt });
      markReferralAttributionPendingOrder(orderNumber);
      await redirectToPayfast(orderNumber, form, { provisional: true });
      return;
    }

    clearCart();
    clearCheckoutDraft();
    // Milestone 206.10: the order holds the locker now; a later checkout
    // in this tab starts fresh.
    clearCheckoutLocker();
    updateHeaderCounters();

    // Milestone 197.1B: the server, not this form's own selection,
    // decides whether an order actually needs PayFast — a fully
    // discounted (R0) order is created already paid (see
    // order.service.ts's own isZeroTotalOrder), with paymentMethod
    // overridden server-side regardless of what was submitted here.
    // Checking the response (not `data.paymentMethod`) means a R0
    // LUTENDO01-style order goes straight to its confirmation, never
    // attempting (and failing) a PayFast initiation call first.
    // POST /api/orders responds with { orderNumber, order }, so the
    // server-decided payment method lives on response.data.order.
    if (data.paymentMethod === "payfast" && response.data.order?.paymentMethod === "PAYFAST") {
      // Version 7, Milestone 172B.4: deliberately NOT cleared here — a
      // PayFast order is only PENDING at this point, not yet a
      // genuinely successful/confirmed order (payment could still fail
      // or be cancelled on PayFast's own page). Flagged as pending
      // instead, so pages/paymentSuccess.js can clear it once (and
      // only once) this exact order is confirmed PAID.
      markReferralAttributionPendingOrder(orderNumber);
      await redirectToPayfast(orderNumber, form);
      return;
    }

    // Version 7, Milestone 172B.4: Bank Transfer / Cash on Delivery have
    // no separate payment-confirmation step in this business model —
    // order creation IS the final, accepted state (matches this exact
    // moment already being when the cart itself clears, two lines up).
    clearReferralAttribution();

    navigateTo(`/order-confirmation?order=${encodeURIComponent(orderNumber)}`);
  } catch (error) {
    if (error instanceof ApiUnavailableError) {
      showCheckoutFormBanner(form, "We could not connect to the order system right now. Please try again shortly.");
    } else if (error instanceof ApiError && error.errors?.length) {
      if (payload.lockerPickupPoint && error.errors.some((item) => item.field === "lockerPickupPoint")) reopenLockerSearch(form, { focus: false });
      mapBackendErrorsToCheckoutForm(form, error.errors);
    } else if (error instanceof ApiError && payload.lockerPickupPoint && error.status === 400 && /locker/i.test(error.message)) {
      // Milestone 206.10: the server refused the picked locker (its
      // search signature is missing, altered or out of date). Reopen the
      // search so the customer picks again; nothing was ordered.
      reopenLockerSearch(form, { focus: false });
      showCheckoutErrors(form, { lockerId: error.message });
      focusFirstCheckoutError(form);
    } else if (error instanceof ApiError) {
      showCheckoutFormBanner(form, error.message);
    } else {
      showCheckoutFormBanner(form, "Something went wrong placing your order. Please try again.");
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// The order already exists (created above) by the time this runs —
// only the backend ever builds PayFast's fields/signature
// (POST /api/payments/payfast/initiate); this just submits exactly
// what it returns (see js/payfastRetry.js). If initiation fails, the
// order already exists and the cart is cleared, so the form is replaced
// with a visible error whose retry button re-initiates this same order
// rather than letting a resubmit create a duplicate.
async function redirectToPayfast(orderNumber, form, { provisional = false } = {}) {
  try {
    await retryPayfastPayment(orderNumber, "checkout");
  } catch (error) {
    if (provisional) {
      // Milestone 207: nothing was charged and the cart is still saved.
      trackPaymentInitiationFailed(error instanceof ApiError ? error.status : null);
      const message = error instanceof ApiError ? error.message : "We could not connect to PayFast right now.";
      showCheckoutFormBanner(form, `We could not open PayFast. ${message} You have not been charged and your cart is still saved. Please try again.`);
      return;
    }
    trackPaymentInitiationFailed(error instanceof ApiError ? error.status : null);
    const message =
      error instanceof ApiError
        ? error.message
        : "We could not connect to PayFast right now.";
    const safeOrder = escapeHtml(orderNumber);
    const panel = document.createElement("div");
    panel.className = "checkout-payfast-error";
    panel.setAttribute("data-checkout-payfast-error", "");
    panel.innerHTML = `
      <p class="form-banner form-banner--error" role="alert">Your order ${safeOrder} was created, but we could not open PayFast. ${escapeHtml(message)} You have not been charged.</p>
      <p>
        <button type="button" class="btn btn--primary" data-action="retry-payfast" data-payfast-context="checkout" data-order-number="${safeOrder}">Try PayFast Again</button>
        <span class="form-banner form-banner--error" data-retry-error hidden></span>
      </p>
      <p><a href="/order-confirmation?order=${encodeURIComponent(orderNumber)}">View order ${safeOrder}</a></p>
    `;
    form.replaceWith(panel);
    panel.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

// "Try PayFast Again" on payment-success/cancelled/failed (Version 4,
// Milestone 31). Unlike checkout's first-attempt redirectToPayfast
// above, a retry failure shouldn't silently redirect anywhere — the
// customer is already looking at a status page, so the clearest thing
// is an inline error right next to the button they just clicked (see
// components/payfastRetry.js's error span), never marking anything as
// failed/cancelled itself — only the backend's notify route can ever
// do that.
// Milestone 207: "Try again" after a payment attempt the backend has
// settled as not paid. The old checkout is released (its stock and coupon
// go back) and the customer returns to checkout with the cart, delivery
// choice and details still saved, so everything is checked again there.
async function handleProvisionalTryAgain(buttonEl) {
  const orderNumber = buttonEl.dataset.orderNumber;
  const record = orderNumber ? getProvisionalCheckout(orderNumber) : null;
  const errorEl = document.querySelector("[data-try-again-error]");
  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = "";
  }
  if (!record) {
    navigateTo("/checkout");
    return;
  }
  buttonEl.disabled = true;
  try {
    await releaseCheckout(orderNumber, record.token);
    clearProvisionalCheckout(orderNumber);
    navigateTo("/checkout");
  } catch (error) {
    buttonEl.disabled = false;
    if (error instanceof ApiError && error.status === 404) {
      clearProvisionalCheckout(orderNumber);
      navigateTo("/checkout");
      return;
    }
    if (errorEl) {
      errorEl.hidden = false;
      errorEl.textContent = error instanceof ApiError ? error.message : "We could not reach the order system. Please try again in a moment.";
    }
  }
}

// Milestone 207: on the checkout page, bring back this session's details
// (and any the customer asked this device to remember), and point out a
// payment that is still in progress so the customer checks it before
// paying again. Fields already filled (for example from a signed-in
// account) are never overwritten.
function restoreCheckoutAfterPayment() {
  const form = document.getElementById("checkout-form");
  if (!form) return;

  const pending = getProvisionalCheckout();
  if (pending && !form.querySelector("[data-provisional-banner]")) {
    const banner = document.createElement("div");
    banner.className = "demo-notice";
    banner.setAttribute("data-provisional-banner", "");
    banner.setAttribute("role", "status");
    const safeOrder = escapeHtml(pending.orderNumber);
    banner.innerHTML = `<span class="demo-notice__icon" aria-hidden="true">&#8505;</span><div><strong>You have a payment in progress</strong><p>You started paying for order ${safeOrder}. Please <a href="/payment-success?orderNumber=${encodeURIComponent(pending.orderNumber)}">check its status</a> before paying again, so you are never charged twice.</p></div>`;
    form.prepend(banner);
  }

  const draft = loadCheckoutDraft();
  if (!draft) return;
  form.dataset.restoringDraft = "true";
  if (draft.couponCode) form.dataset.pendingCouponCode = draft.couponCode;
  for (const field of CHECKOUT_DRAFT_FIELDS) {
    const value = draft[field];
    if (!value) continue;
    const inputs = form.querySelectorAll(`[name="${field}"]`);
    if (!inputs.length) continue;
    const first = inputs[0];
    if (first.type === "checkbox") {
      first.checked = value === first.value;
    } else if (first.type === "radio") {
      const radio = [...inputs].find((input) => input.value === value);
      if (radio && !radio.checked) {
        radio.checked = true;
        radio.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } else if (!first.value) {
      first.value = value;
      first.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  const notesToggle = form.querySelector("[data-delivery-notes-toggle]");
  if (notesToggle && form.querySelector("#deliveryNotes")?.value) notesToggle.open = true;
  delete form.dataset.restoringDraft;
  saveCheckoutDraftFromForm(form);
  if (draft.couponCode && !form.dataset.couponCode) {
    const applyForm = document.querySelector("[data-coupon-apply-form]");
    const codeInput = applyForm?.querySelector("#couponCodeInput");
    if (applyForm && codeInput) {
      codeInput.value = draft.couponCode;
      handleCouponApply(applyForm);
    }
  }
}

async function handleRetryPayfast(buttonEl) {
  const orderNumber = buttonEl.dataset.orderNumber;
  if (!orderNumber) return;

  const errorEl = buttonEl.parentElement?.querySelector("[data-retry-error]");
  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = "";
  }

  const originalText = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = "Redirecting to PayFast…";

  try {
    // "checkout" only for the first-attempt failure panel above, whose
    // order is still PENDING with no PayFast attempt ever opened.
    await retryPayfastPayment(orderNumber, buttonEl.dataset.payfastContext === "checkout" ? "checkout" : "retry");
    // On success the browser navigates away to PayFast — nothing left
    // to update here.
  } catch (error) {
    buttonEl.disabled = false;
    buttonEl.textContent = originalText;
    if (errorEl) {
      errorEl.hidden = false;
      errorEl.textContent =
        error instanceof ApiError
          ? error.message
          : "We couldn't start PayFast again right now. Please contact Seasonedz Group.";
    }
  }
}

// Order tracking form: submitting a non-empty order number navigates
// to "#/track-order?order=..." — the page itself (a pure function of
// the URL, like search) does the actual lookup and rendering. An empty
// submission never navigates; it shows an inline error instead, the
// same pattern the checkout form uses.
function setupTrackOrderForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("#track-order-form");
    if (!form) return;

    event.preventDefault();

    const input = form.querySelector("#orderNumber");
    const value = (input?.value || "").trim();
    const errorEl = form.querySelector('[data-error-for="orderNumber"]');

    if (!value) {
      if (errorEl) errorEl.textContent = "Please enter an order number.";
      input?.classList.add("has-error");
      input?.focus();
      return;
    }

    navigateTo(`/track-order?order=${encodeURIComponent(value)}`);
  });

  document.addEventListener("input", (event) => {
    const form = event.target.closest("#track-order-form");
    if (!form || event.target.id !== "orderNumber") return;

    const errorEl = form.querySelector('[data-error-for="orderNumber"]');
    if (errorEl) errorEl.textContent = "";
    event.target.classList.remove("has-error");
  });
}

// Version 7, Milestone 150: homepage newsletter form (see
// components/newsletterSignup.js).
// Version 7, Milestone 168F: connected to a real subscriber endpoint
// (js/api/newsletterApi.js) — client-side validation still runs first
// (same rules as before), then the real backend call decides success.
// The submit button is disabled for the whole round trip so a
// customer can't fire off repeated submissions while one is already
// in flight, and stays disabled after a genuine success so the same
// successful submission can't be repeated; on any error it's
// re-enabled so they can correct something and try again.
function setupNewsletterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-newsletter-form]");
    if (!form) return;

    event.preventDefault();
    handleNewsletterSubmit(form);
  });
}

async function handleNewsletterSubmit(form) {
  const nameInput = form.querySelector("#newsletter-name");
  const emailInput = form.querySelector("#newsletter-email");
  const websiteInput = form.querySelector("#newsletter-website");
  const messageEl = form.querySelector("[data-newsletter-message]");
  const submitButton = form.querySelector('button[type="submit"]');

  const name = (nameInput?.value || "").trim();
  const email = (emailInput?.value || "").trim();
  const website = (websiteInput?.value || "").trim();

  function showMessage(text, variant) {
    if (!messageEl) return;
    messageEl.textContent = text;
    messageEl.classList.toggle("newsletter-form__message--success", variant === "success");
    messageEl.classList.toggle("newsletter-form__message--error", variant === "error");
    messageEl.hidden = false;
  }

  if (!name || !email || !isValidEmail(email)) {
    showMessage(!name ? "Please enter your name." : "Please enter a valid email address.", "error");
    (!name ? nameInput : emailInput)?.focus();
    return;
  }

  const originalButtonText = submitButton?.textContent;
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = "Sending...";
  }

  try {
    const response = await subscribeToNewsletter({ name, email, website });
    showMessage(
      response?.message ||
        "Thank you. You're now signed up for Seasonedz Group updates and free printable colouring pages.",
      "success"
    );
    trackNewsletterSignUp();
    form.reset();
    // Left disabled deliberately — a successful subscription shouldn't
    // be resubmittable from the same form state. The button text must
    // still be updated off "Sending..." though, or it looks stuck
    // processing forever even though the request already finished.
    if (submitButton) {
      submitButton.textContent = "Subscribed";
    }
  } catch (error) {
    if (submitButton) {
      submitButton.disabled = false;
      submitButton.textContent = originalButtonText;
    }

    if (error instanceof ApiUnavailableError) {
      showMessage("We could not sign you up right now. Please try again shortly.", "error");
    } else if (error instanceof ApiError && error.errors?.length) {
      showMessage(error.errors[0].message, "error");
    } else if (error instanceof ApiError) {
      showMessage(error.message, "error");
    } else {
      showMessage("We could not sign you up right now. Please try again shortly.", "error");
    }
  }
}

// Admin login form (Version 7, Milestone 58 — foundation only).
//
// Milestone 179: now a two-step flow — email/password, then an email
// OTP code (see adminLogin.js's own header comment for why both steps
// live in this one page's markup). adminLogin() only ever returns a
// challengeToken; the backend has NOT created a session yet at that
// point (brief: "do NOT create the authenticated admin session before
// OTP succeeds"). Only adminVerifyOtp() succeeding actually sets the
// session cookie — that's the only point this navigates to /admin.
function setupAdminLoginForm() {
  document.addEventListener("submit", (event) => {
    const passwordForm = event.target.closest("#admin-login-form");
    if (passwordForm) {
      event.preventDefault();
      handleAdminLoginSubmit(passwordForm);
      return;
    }

    const otpForm = event.target.closest("#admin-otp-form");
    if (otpForm) {
      event.preventDefault();
      handleAdminOtpSubmit(otpForm);
    }
  });

  document.addEventListener("click", (event) => {
    const resendButton = event.target.closest('[data-action="admin-otp-resend"]');
    if (resendButton) {
      handleAdminOtpResend(resendButton);
      return;
    }

    const backButton = event.target.closest('[data-action="admin-otp-back"]');
    if (backButton) {
      handleAdminOtpBack(backButton);
    }
  });
}

async function handleAdminLoginSubmit(form) {
  const email = form.querySelector("#adminEmail")?.value.trim() || "";
  const password = form.querySelector("#adminPassword")?.value || "";
  const banner = form.querySelector("[data-admin-login-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  if (!email || !password) {
    if (banner) {
      banner.textContent = "Please enter your email and password.";
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    const response = await adminLogin(email, password);
    showAdminOtpStep(form, response.data.challengeToken, response.data.maskedEmail);
  } catch (error) {
    // Deliberately the same generic message regardless of the real
    // cause (wrong email, wrong password, rate limited) — never hints
    // at which part of the input was wrong. See
    // VERSION_7_ADMIN_AUTH_FOUNDATION_RESULT.md.
    const message =
      error instanceof ApiUnavailableError
        ? "We could not connect to the admin system right now. Please try again shortly."
        : "Invalid email or password.";

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// `.checkout-form` sets `display: flex` (see css/pages.css), which
// beats the browser's default `[hidden] { display: none }` at equal
// specificity — form.hidden alone would leave a form visually in
// place, same note as handleCustomerForgotPasswordSubmit elsewhere in
// this file. Every hide/show of admin-login-form/admin-otp-form below
// sets the inline style alongside .hidden for exactly this reason.
function showAdminOtpStep(passwordForm, challengeToken, maskedEmail) {
  const otpForm = document.getElementById("admin-otp-form");
  if (!otpForm) return;

  passwordForm.hidden = true;
  passwordForm.style.display = "none";

  otpForm.dataset.challengeToken = challengeToken;
  otpForm.hidden = false;
  otpForm.style.display = "";

  const description = otpForm.querySelector("[data-admin-otp-description]");
  if (description) description.textContent = `Enter the 6-digit code sent to ${maskedEmail}.`;

  const codeInput = otpForm.querySelector("#adminOtpCode");
  if (codeInput) {
    codeInput.value = "";
    codeInput.focus();
  }

  const resendButton = otpForm.querySelector('[data-action="admin-otp-resend"]');
  if (resendButton) startAdminOtpResendCooldown(resendButton);
}

async function handleAdminOtpSubmit(form) {
  const code = form.querySelector("#adminOtpCode")?.value.trim() || "";
  const challengeToken = form.dataset.challengeToken || "";
  const banner = form.querySelector("[data-admin-otp-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  if (!/^\d{6}$/.test(code)) {
    if (banner) {
      banner.textContent = "Enter the 6-digit code from your email.";
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await adminVerifyOtp(challengeToken, code);
    navigateTo("/admin");
  } catch (error) {
    // Unlike the password step above, the OTP step's own errors
    // (wrong code, too many attempts, expired) never leak whether an
    // email exists — that risk is already behind the password step
    // that got the visitor here — so the backend's specific message is
    // shown directly rather than flattened to one generic string.
    const message =
      error instanceof ApiUnavailableError
        ? "We could not connect to the admin system right now. Please try again shortly."
        : error instanceof ApiError
          ? error.message
          : "Something went wrong. Please try again.";

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Cosmetic only — the server is the real enforcement of the 60 second
// cooldown (adminOtp.service.ts's secondsUntilOtpResendAllowed); this
// just keeps the button disabled for the same duration so a visitor
// isn't tempted to click it before the server would accept it anyway.
function startAdminOtpResendCooldown(button) {
  const cooldownSeconds = 60;
  const originalLabel = "Resend Code";
  let remaining = cooldownSeconds;

  button.disabled = true;
  button.textContent = `Resend Code (${remaining}s)`;

  const interval = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(interval);
      button.textContent = originalLabel;
      button.disabled = false;
      return;
    }
    button.textContent = `Resend Code (${remaining}s)`;
  }, 1000);
}

async function handleAdminOtpResend(button) {
  const form = button.closest("#admin-otp-form");
  if (!form) return;

  const challengeToken = form.dataset.challengeToken || "";
  const banner = form.querySelector("[data-admin-otp-banner]");

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
  button.disabled = true;

  try {
    const response = await adminResendOtp(challengeToken);
    form.dataset.challengeToken = response.data.challengeToken;

    const description = form.querySelector("[data-admin-otp-description]");
    if (description) description.textContent = `Enter the 6-digit code sent to ${response.data.maskedEmail}.`;

    startAdminOtpResendCooldown(button);
  } catch (error) {
    // A 429 (still within the server's own cooldown) leaves the button
    // disabled — clicking again immediately would just fail the same
    // way. Any other error re-enables it so a genuine retry is possible.
    const isRateLimited = error instanceof ApiError && error.status === 429;
    if (!isRateLimited) button.disabled = false;

    const message =
      error instanceof ApiUnavailableError
        ? "We could not connect to the admin system right now. Please try again shortly."
        : error instanceof ApiError
          ? error.message
          : "Something went wrong. Please try again.";

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  }
}

function handleAdminOtpBack(button) {
  const otpForm = button.closest("#admin-otp-form");
  const passwordForm = document.getElementById("admin-login-form");
  if (!otpForm || !passwordForm) return;

  otpForm.hidden = true;
  otpForm.style.display = "none";
  otpForm.dataset.challengeToken = "";

  const codeInput = otpForm.querySelector("#adminOtpCode");
  if (codeInput) codeInput.value = "";
  const otpBanner = otpForm.querySelector("[data-admin-otp-banner]");
  if (otpBanner) {
    otpBanner.hidden = true;
    otpBanner.textContent = "";
  }

  passwordForm.hidden = false;
  passwordForm.style.display = "";

  const passwordInput = passwordForm.querySelector("#adminPassword");
  if (passwordInput) passwordInput.value = "";
}

// Admin sign out (Version 7, Milestone 58). Clears the session
// server-side and locally, then returns to the login page regardless
// of whether the API call succeeded — there is nothing useful to show
// the visitor if logout itself fails, and staying on a page that
// requires auth would just immediately redirect back to login anyway.
async function handleAdminLogout() {
  try {
    await adminLogout();
  } catch {
    // Ignored deliberately — see comment above.
  }
  navigateTo("/admin/login");
}

// Milestone 179, brief section 32: "Log Out All Sessions" self-service
// action — sensitive (signs this admin out of every device, not just
// this browser), so it asks for confirmation first, same discipline as
// every other sensitive admin action in this codebase (window.confirm).
async function handleAdminLogoutAllSessions() {
  const confirmed = window.confirm("Sign out of all sessions?\nThis signs you out on every device, not just this one.");
  if (!confirmed) return;

  try {
    await adminLogoutAllSessions();
  } catch {
    // Ignored deliberately — same reasoning as handleAdminLogout above.
  }
  navigateTo("/admin/login");
}

// Milestone 179: shared form-error/banner helpers scoped to admin
// forms only — deliberately NOT a shared function with
// clearAccountFormErrors/showAccountFormErrors/showAccountFormBanner
// below (those hardcode a selector list of customer-only banner
// attribute names), so admin forms can never accidentally depend on or
// be affected by a change made for customer forms, or vice versa.
function clearAdminFormErrors(form) {
  form.querySelectorAll(".form-field__error").forEach((el) => (el.textContent = ""));
  form.querySelectorAll(".has-error").forEach((el) => el.classList.remove("has-error"));
  form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));

  const bannerEl = form.querySelector(
    "[data-admin-forgot-password-banner], [data-admin-reset-password-banner], [data-admin-activate-account-banner], [data-admin-user-invite-banner]"
  );
  if (bannerEl) {
    bannerEl.textContent = "";
    bannerEl.hidden = true;
  }
}

function showAdminFormErrors(form, errors) {
  Object.entries(errors).forEach(([field, message]) => {
    const errorEl = form.querySelector(`[data-error-for="${field}"]`);
    if (errorEl) errorEl.textContent = message;

    const inputEl = form.querySelector(`[name="${field}"]`);
    if (inputEl) {
      inputEl.classList.add("has-error");
      inputEl.setAttribute("aria-invalid", "true");
    }
  });
}

function showAdminFormBanner(form, message) {
  const bannerEl = form.querySelector(
    "[data-admin-forgot-password-banner], [data-admin-reset-password-banner], [data-admin-activate-account-banner], [data-admin-user-invite-banner]"
  );
  if (bannerEl) {
    bannerEl.textContent = message;
    bannerEl.hidden = false;
  }
}

// Milestone 179, Part D: admin forgot password — /admin/forgot-password.
// Same shape as handleCustomerForgotPasswordSubmit below, on the
// separate admin-only endpoint (never the customer one).
function setupAdminForgotPasswordForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("#admin-forgot-password-form");
    if (!form) return;

    event.preventDefault();
    handleAdminForgotPasswordSubmit(form);
  });
}

async function handleAdminForgotPasswordSubmit(form) {
  clearAdminFormErrors(form);

  const email = form.querySelector("#adminForgotPasswordEmail")?.value.trim() || "";
  const { isValid, errors } = validateForgotPasswordForm({ email });
  if (!isValid) {
    showAdminFormErrors(form, errors);
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    await adminForgotPassword(email);
    form.hidden = true;
    form.style.display = "none";
    const successEl = form.closest(".account-page")?.querySelector("[data-admin-forgot-password-success]");
    if (successEl) successEl.hidden = false;
  } catch (error) {
    showAdminFormBanner(form, unavailableOrGenericMessage(error, "We could not process your request right now. Please try again."));
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 179, Part D: admin reset password — /admin/reset-password.
// The reset token never touches localStorage/sessionStorage — read
// straight off the form's data-reset-token attribute, same discipline
// as handleCustomerResetPasswordSubmit below.
function setupAdminResetPasswordForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("#admin-reset-password-form");
    if (!form) return;

    event.preventDefault();
    handleAdminResetPasswordSubmit(form);
  });
}

async function handleAdminResetPasswordSubmit(form) {
  clearAdminFormErrors(form);

  const data = {
    password: form.querySelector("#adminResetPasswordNew")?.value || "",
    confirmPassword: form.querySelector("#adminResetPasswordConfirm")?.value || "",
  };
  const { isValid, errors } = validateAdminSetPasswordForm(data);
  if (!isValid) {
    showAdminFormErrors(form, errors);
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    const token = form.dataset.resetToken || "";
    await adminResetPassword(token, data.password, data.confirmPassword);
    form.hidden = true;
    form.style.display = "none";
    const successEl = form.closest(".account-page")?.querySelector("[data-admin-reset-password-success]");
    if (successEl) successEl.hidden = false;
  } catch (error) {
    showAdminFormBanner(form, unavailableOrGenericMessage(error, "This reset link is invalid or has expired."));
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 179, Part B: admin invitation activation — /admin/activate.
// The activation token never touches localStorage/sessionStorage,
// same discipline as the reset-password token above.
function setupAdminActivateAccountForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("#admin-activate-account-form");
    if (!form) return;

    event.preventDefault();
    handleAdminActivateAccountSubmit(form);
  });
}

async function handleAdminActivateAccountSubmit(form) {
  clearAdminFormErrors(form);

  const data = {
    password: form.querySelector("#adminActivatePassword")?.value || "",
    confirmPassword: form.querySelector("#adminActivateConfirm")?.value || "",
  };
  const { isValid, errors } = validateAdminSetPasswordForm(data);
  if (!isValid) {
    showAdminFormErrors(form, errors);
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    const token = form.dataset.activationToken || "";
    await activateAdminInvitation(token, data.password, data.confirmPassword);
    form.hidden = true;
    form.style.display = "none";
    const successEl = form.closest(".account-page")?.querySelector("[data-admin-activate-account-success]");
    if (successEl) successEl.hidden = false;
  } catch (error) {
    showAdminFormBanner(form, unavailableOrGenericMessage(error, "This invitation link is invalid or has expired."));
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 179, Part B/G: invite a new admin user — /admin/users/invite.
// ADMIN-only server-side (requireAdminRole); a STAFF session reaching
// this form gets the backend's own 403 message shown in the banner.
function setupAdminUserInviteForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-user-invite-form]");
    if (!form) return;

    event.preventDefault();
    handleAdminUserInviteSubmit(form);
  });
}

async function handleAdminUserInviteSubmit(form) {
  clearAdminFormErrors(form);

  const name = form.querySelector("#adminInviteName")?.value.trim() || "";
  const email = form.querySelector("#adminInviteEmail")?.value.trim() || "";
  const role = form.querySelector("#adminInviteRole")?.value || "STAFF";

  const errors = {};
  if (!name) errors.name = "Full name is required.";
  if (!email) {
    errors.email = "Email is required.";
  } else if (!isValidEmail(email)) {
    errors.email = "Please enter a valid email address.";
  }
  if (Object.keys(errors).length > 0) {
    showAdminFormErrors(form, errors);
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    await inviteAdminUser(name, email, role);
    setPendingAdminMessage(`Invitation sent to ${email}.`);
    navigateTo("/admin/users");
  } catch (error) {
    showAdminFormBanner(form, unavailableOrGenericMessage(error, error instanceof ApiError ? error.message : "Something went wrong. Please try again."));
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 179, Part G: admin-users list actions (resend invitation,
// activate/deactivate, change role) — same delegated-click,
// disable-row-then-rerender shape as
// setupAdminReferralAffiliateActions elsewhere in this file.
// Deactivating and changing role are both treated as sensitive (brief
// section 32/39: confirmation required) — resending an invitation or
// reactivating an already-inactive account is not destructive enough
// to need one.
function setupAdminUserActions() {
  document.addEventListener("click", (event) => {
    const resendButton = event.target.closest('[data-action="resend-admin-invitation"]');
    if (resendButton) {
      handleAdminUserAction(resendButton, () => reissueAdminInvitation(resendButton.dataset.adminId), "Invitation resent.");
      return;
    }

    const activateButton = event.target.closest('[data-action="activate-admin-user"]');
    if (activateButton) {
      handleAdminUserAction(activateButton, () => setAdminUserActive(activateButton.dataset.adminId, true), "Account activated.");
      return;
    }

    const deactivateButton = event.target.closest('[data-action="deactivate-admin-user"]');
    if (deactivateButton) {
      const confirmed = window.confirm("Deactivate this admin account?\nThis immediately blocks their login and signs them out of every device.");
      if (!confirmed) return;
      handleAdminUserAction(deactivateButton, () => setAdminUserActive(deactivateButton.dataset.adminId, false), "Account deactivated.");
      return;
    }

    const roleButton = event.target.closest('[data-action="change-admin-user-role"]');
    if (roleButton) {
      const newRole = roleButton.dataset.newRole;
      const confirmed = window.confirm(`Change this account's role to ${newRole}?`);
      if (!confirmed) return;
      handleAdminUserAction(roleButton, () => changeAdminUserRole(roleButton.dataset.adminId, newRole), `Role changed to ${newRole}.`);
    }
  });
}

async function handleAdminUserAction(button, apiCall, successMessage) {
  const row = button.closest("[data-admin-user-row]");
  const banner = document.querySelector("[data-admin-users-banner]");
  const rowButtons = row?.querySelectorAll("button") || [];

  rowButtons.forEach((btn) => (btn.disabled = true));
  if (banner) banner.hidden = true;

  try {
    await apiCall();
    setPendingAdminMessage(successMessage);
    rerenderCurrentRoute();
  } catch (error) {
    rowButtons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// Customer account forms (Version 7, Milestone 128) — /account's
// login/register toggle, form submission, and logout. Deliberately no
// order history wiring here yet — see accountPage.js's own comment.
// The customer_session cookie is HttpOnly and set entirely by the
// backend; nothing here ever reads, stores, or logs a password or
// session token.
function clearAccountFormErrors(form) {
  form.querySelectorAll(".form-field__error").forEach((el) => (el.textContent = ""));
  form.querySelectorAll(".has-error").forEach((el) => el.classList.remove("has-error"));
  form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));

  const bannerEl = form.querySelector(
    "[data-customer-login-banner], [data-customer-register-banner], [data-customer-forgot-password-banner], [data-customer-reset-password-banner]"
  );
  if (bannerEl) {
    bannerEl.textContent = "";
    bannerEl.hidden = true;
  }
}

function showAccountFormErrors(form, errors) {
  Object.entries(errors).forEach(([field, message]) => {
    const errorEl = form.querySelector(`[data-error-for="${field}"]`);
    if (errorEl) errorEl.textContent = message;

    const inputEl = form.querySelector(`[name="${field}"]`);
    if (inputEl) {
      inputEl.classList.add("has-error");
      inputEl.setAttribute("aria-invalid", "true");
    }
  });
}

function showAccountFormBanner(form, message) {
  const bannerEl = form.querySelector(
    "[data-customer-login-banner], [data-customer-register-banner], [data-customer-forgot-password-banner], [data-customer-reset-password-banner]"
  );
  if (bannerEl) {
    bannerEl.textContent = message;
    bannerEl.hidden = false;
  }
}

function unavailableOrGenericMessage(error, genericMessage) {
  return error instanceof ApiUnavailableError ? "We could not connect right now. Please try again." : genericMessage;
}

function setupCustomerAccountForms() {
  document.addEventListener("click", (event) => {
    const tabButton = event.target.closest("[data-account-tab]");
    if (tabButton) {
      const targetTab = tabButton.dataset.accountTab;
      const container = tabButton.closest(".account-page");
      if (!container) return;

      container.querySelectorAll("[data-account-tab]").forEach((btn) => {
        const isActive = btn.dataset.accountTab === targetTab;
        btn.classList.toggle("is-active", isActive);
        btn.setAttribute("aria-selected", String(isActive));
      });
      container.querySelectorAll("[data-account-panel]").forEach((panel) => {
        panel.hidden = panel.dataset.accountPanel !== targetTab;
      });
      return;
    }

    if (event.target.closest("#customer-logout-button")) {
      handleCustomerLogout();
      return;
    }

    // Version 7, Milestone 171F: Account Settings -> Connected Accounts
    // -> Disconnect. "Connect" buttons need no handler here at all —
    // they're plain links to the backend's OAuth start route (a real
    // page navigation), see socialAuthButtons.js/accountPage.js.
    const disconnectButton = event.target.closest('[data-action="disconnect-provider"]');
    if (disconnectButton) {
      handleDisconnectProvider(disconnectButton);
      return;
    }

    // Version 7, Milestone 172B.6: affiliate portal — Copy referral
    // link / Apply.
    const copyLinkButton = event.target.closest('[data-action="copy-referral-link"]');
    if (copyLinkButton) {
      handleCopyReferralLink(copyLinkButton);
      return;
    }

    const applyAffiliateButton = event.target.closest('[data-action="apply-for-affiliate"]');
    if (applyAffiliateButton) {
      handleApplyForAffiliate(applyAffiliateButton);
      return;
    }

    // Version 7, Milestone 171F: purely cosmetic immediate feedback —
    // the actual navigation to the provider's own login page is already
    // underway by the time this runs (a plain <a href>, see
    // socialAuthButtons.js's own header comment on why this can never
    // be "double submitted" the way a form can).
    const socialAuthButton = event.target.closest("[data-social-auth-button]");
    if (socialAuthButton) {
      socialAuthButton.classList.add("is-loading");
    }

    // Version 7, Milestone 171C: expands/collapses the review form next
    // to a "Write a Review" prompt on the customer's own Order Detail
    // page (components/reviewPrompt.js) — purely a visibility toggle,
    // no data is read or sent until the form itself is submitted.
    const reviewToggle = event.target.closest('[data-action="toggle-review-form"]');
    if (reviewToggle) {
      const form = document.getElementById(reviewToggle.getAttribute("aria-controls"));
      if (!form) return;
      const nowExpanded = form.hidden;
      form.hidden = !nowExpanded;
      reviewToggle.setAttribute("aria-expanded", String(nowExpanded));
      reviewToggle.textContent = nowExpanded ? "Cancel" : "Write a Review";
      return;
    }

    // Version 7, Milestone 174C: the Customer Notification Centre.
    const markReadButton = event.target.closest('[data-action="mark-notification-read"]');
    if (markReadButton) {
      handleMarkNotificationRead(markReadButton);
      return;
    }

    const markAllReadButton = event.target.closest('[data-action="mark-all-notifications-read"]');
    if (markAllReadButton) {
      handleMarkAllNotificationsRead(markAllReadButton);
    }
  });

  document.addEventListener("submit", (event) => {
    const registerForm = event.target.closest("#customer-register-form");
    if (registerForm) {
      event.preventDefault();
      handleCustomerRegisterSubmit(registerForm);
      return;
    }

    const loginForm = event.target.closest("#customer-login-form");
    if (loginForm) {
      event.preventDefault();
      handleCustomerLoginSubmit(loginForm);
      return;
    }

    const forgotPasswordForm = event.target.closest("#customer-forgot-password-form");
    if (forgotPasswordForm) {
      event.preventDefault();
      handleCustomerForgotPasswordSubmit(forgotPasswordForm);
      return;
    }

    const resetPasswordForm = event.target.closest("#customer-reset-password-form");
    if (resetPasswordForm) {
      event.preventDefault();
      handleCustomerResetPasswordSubmit(resetPasswordForm);
      return;
    }

    const reviewForm = event.target.closest("[data-review-form]");
    if (reviewForm) {
      event.preventDefault();
      handleProductReviewSubmit(reviewForm);
      return;
    }

    const preferencesForm = event.target.closest("[data-notification-preferences-form]");
    if (preferencesForm) {
      event.preventDefault();
      handleNotificationPreferencesSubmit(preferencesForm);
    }
  });
}

// Version 7, Milestone 174C: the Customer Notification Centre — mark
// one notification read, or all of them. Both re-render the account
// page so the unread badge/list stay accurate; a failure is silently
// swallowed (never worth interrupting the page for) since the worst
// outcome is just "still shows as unread," not a lost action.
async function handleMarkNotificationRead(button) {
  const id = button.dataset.notificationId;
  if (!id) return;
  button.disabled = true;
  try {
    await markNotificationRead(id);
    rerenderCurrentRoute();
  } catch {
    button.disabled = false;
  }
}

async function handleMarkAllNotificationsRead(button) {
  button.disabled = true;
  try {
    await markAllNotificationsRead();
    rerenderCurrentRoute();
  } catch {
    button.disabled = false;
  }
}

// Version 7, Milestone 174C: engagement preferences — see
// accountPage.js's own PREFERENCE_FIELDS for the checkbox meaning
// (checked = "I want to receive this", i.e. the inverse of each
// backend *OptOut boolean).
async function handleNotificationPreferencesSubmit(form) {
  const banner = form.querySelector("[data-preferences-banner]");
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  const formData = new FormData(form);
  const preferences = {
    reviewRequestsOptOut: !formData.has("reviewRequestsOptOut"),
    stockAlertsOptOut: !formData.has("stockAlertsOptOut"),
    wishlistAlertsOptOut: !formData.has("wishlistAlertsOptOut"),
    abandonedCheckoutOptOut: !formData.has("abandonedCheckoutOptOut"),
  };

  try {
    await updateMyNotificationPreferences(preferences);
    if (banner) {
      banner.textContent = "Preferences saved.";
      banner.hidden = false;
    }
  } catch (error) {
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Version 7, Milestone 171C: submits a genuine product review for one
// specific purchased order item (components/reviewPrompt.js). The
// backend independently re-verifies this is a real PAID purchase
// belonging to the logged-in customer — nothing here is trusted beyond
// "which order item and what the customer typed".
async function handleProductReviewSubmit(form) {
  const orderItemId = form.dataset.orderItemId;
  const ratingInput = form.querySelector('[name="rating"]');
  const reviewTextInput = form.querySelector('[name="reviewText"]');
  const banner = form.querySelector("[data-review-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  const rating = Number(ratingInput?.value);
  const reviewText = (reviewTextInput?.value || "").trim();

  function showBanner(text, variant) {
    if (!banner) return;
    banner.textContent = text;
    banner.classList.toggle("form-banner--error", variant === "error");
    banner.classList.toggle("form-banner--success", variant === "success");
    banner.hidden = false;
  }

  if (!ratingInput?.value) {
    showBanner("Please select a rating.", "error");
    ratingInput?.focus();
    return;
  }
  if (reviewText.length < 10) {
    showBanner("Please write at least 10 characters.", "error");
    reviewTextInput?.focus();
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await submitProductReview({ orderItemId, rating, reviewText });
    const prompt = form.closest("[data-review-prompt]");
    if (prompt) {
      prompt.outerHTML = `
        <div class="review-prompt review-prompt--submitted">
          <p class="review-prompt__product">${escapeHtml(prompt.querySelector(".review-prompt__product")?.textContent || "")}</p>
          <span class="badge">Your review: Pending approval</span>
        </div>
      `;
    }
  } catch (error) {
    if (submitButton) submitButton.disabled = false;
    if (error instanceof ApiError && error.status === 409) {
      showBanner("You have already reviewed this product.", "error");
    } else if (error instanceof ApiError && error.errors?.length) {
      showBanner(error.errors[0].message, "error");
    } else if (error instanceof ApiError) {
      showBanner(error.message, "error");
    } else {
      showBanner("We could not submit your review right now. Please try again shortly.", "error");
    }
  }
}

async function handleCustomerRegisterSubmit(form) {
  clearAccountFormErrors(form);

  const data = {
    firstName: form.querySelector("#registerFirstName")?.value.trim() || "",
    lastName: form.querySelector("#registerLastName")?.value.trim() || "",
    email: form.querySelector("#registerEmail")?.value.trim() || "",
    phone: form.querySelector("#registerPhone")?.value.trim() || "",
    password: form.querySelector("#registerPassword")?.value || "",
    confirmPassword: form.querySelector("#registerConfirmPassword")?.value || "",
  };

  const { isValid, errors } = validateCustomerRegisterForm(data);
  if (!isValid) {
    showAccountFormErrors(form, errors);
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    await registerCustomer(data);
    // Registration also signs the customer in (see
    // customerAuth.controller.ts's registerHandler) — re-rendering
    // /account now correctly shows the logged-in overview.
    rerenderCurrentRoute();
  } catch (error) {
    const message =
      error instanceof ApiError && error.status === 409
        ? "An account with this email already exists. Please log in."
        : unavailableOrGenericMessage(error, "We could not create your account right now. Please try again.");
    showAccountFormBanner(form, message);
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

async function handleCustomerLoginSubmit(form) {
  clearAccountFormErrors(form);

  const data = {
    email: form.querySelector("#loginEmail")?.value.trim() || "",
    password: form.querySelector("#loginPassword")?.value || "",
  };

  const { isValid, errors } = validateCustomerLoginForm(data);
  if (!isValid) {
    showAccountFormErrors(form, errors);
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    await loginCustomer(data.email, data.password);
    // Version 7, Milestone 174C, brief section 27: merges this
    // browser's guest wishlist into the account's server-side one —
    // best-effort, never blocks/fails the login itself. The guest
    // Local-Storage wishlist is left untouched afterwards (still the
    // source of truth for this page's own display) — see
    // wishlist.service.ts's own header comment.
    const guestProductIds = getWishlist().map((item) => item.productId);
    if (guestProductIds.length > 0) {
      mergeGuestWishlist(guestProductIds).catch(() => {});
    }
    rerenderCurrentRoute();
  } catch (error) {
    // Deliberately the same generic message regardless of the real
    // cause (wrong email, wrong password) — never hints at which part
    // of the input was wrong, same discipline as admin login.
    const message = unavailableOrGenericMessage(error, "Invalid email or password.");
    showAccountFormBanner(form, message);
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Version 7, Milestone 132: always shows the same generic success
// message on a successful call, whatever the entered email actually
// was — the backend already guarantees an identical response for
// every case, so this never tries to infer anything beyond "the
// request went through". A connection failure is the only thing shown
// differently (via unavailableOrGenericMessage), since that's a real,
// visible problem distinct from the generic response.
async function handleCustomerForgotPasswordSubmit(form) {
  clearAccountFormErrors(form);

  const data = { email: form.querySelector("#forgotPasswordEmail")?.value.trim() || "" };

  const { isValid, errors } = validateForgotPasswordForm(data);
  if (!isValid) {
    showAccountFormErrors(form, errors);
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    await forgotPassword(data.email);
    // `.checkout-form` sets `display: flex` (see css/pages.css), which
    // beats the browser's default `[hidden] { display: none }` at equal
    // specificity — setting form.hidden alone would leave the form
    // visually in place. The inline style guarantees it actually hides.
    form.hidden = true;
    form.style.display = "none";
    const successEl = form.closest(".account-page")?.querySelector("[data-customer-forgot-password-success]");
    if (successEl) successEl.hidden = false;
  } catch (error) {
    const message = unavailableOrGenericMessage(error, "We could not process your request right now. Please try again.");
    showAccountFormBanner(form, message);
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Version 7, Milestone 132: the reset token itself never touches
// localStorage/sessionStorage — it's read straight off the form's
// data-reset-token attribute (set once at render time from the query
// string, see resetPasswordPage.js) and sent directly in the API call.
async function handleCustomerResetPasswordSubmit(form) {
  clearAccountFormErrors(form);

  const data = {
    password: form.querySelector("#resetPasswordNew")?.value || "",
    confirmPassword: form.querySelector("#resetPasswordConfirm")?.value || "",
  };

  const { isValid, errors } = validateResetPasswordForm(data);
  if (!isValid) {
    showAccountFormErrors(form, errors);
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    const token = form.dataset.resetToken || "";
    await resetPassword(token, data.password, data.confirmPassword);
    // See the same note in handleCustomerForgotPasswordSubmit above —
    // form.hidden alone doesn't visually hide a `.checkout-form`.
    form.hidden = true;
    form.style.display = "none";
    const successEl = form.closest(".account-page")?.querySelector("[data-customer-reset-password-success]");
    if (successEl) successEl.hidden = false;
  } catch (error) {
    const message = unavailableOrGenericMessage(error, "This reset link is invalid or has expired.");
    showAccountFormBanner(form, message);
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

async function handleCustomerLogout() {
  try {
    await logoutCustomer();
  } catch {
    // Ignored deliberately — same reasoning as admin logout above:
    // nothing useful to show if logout itself fails.
  }
  rerenderCurrentRoute();
}

// Version 7, Milestone 171F: disconnects a connected social provider
// from Account Settings -> Connected Accounts. The backend independently
// re-enforces "never remove the last usable sign-in method" (see
// socialAuth.service.ts's unlinkProviderFromCustomer) — a 409 here is a
// real, expected outcome, not just a defensive client-side check, so
// its message is shown exactly as the backend sent it (the same
// friendly, non-technical text the OAuth callback's own ?authError=
// last_login_method banner uses).
async function handleDisconnectProvider(button) {
  const provider = button.getAttribute("data-provider");
  if (!provider) return;

  button.disabled = true;
  try {
    await disconnectProvider(provider);
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    window.alert(error?.message || "Could not disconnect that provider. Please try again.");
  }
}

// Version 7, Milestone 172B.6: purely client-side — the link itself
// was already rendered from the real backend response, this just puts
// it on the clipboard. navigator.clipboard can be unavailable (very
// old browser, non-HTTPS context) — falls back to a visible "select
// the text" hint rather than a silent failure.
async function handleCopyReferralLink(button) {
  const link = button.dataset.link;
  if (!link) return;

  try {
    await navigator.clipboard.writeText(link);
    const originalText = button.textContent;
    button.textContent = "Copied!";
    setTimeout(() => {
      button.textContent = originalText;
    }, 2000);
  } catch {
    const input = document.getElementById("affiliateReferralLink");
    if (input) {
      input.select();
    }
    window.alert("Could not copy automatically. The link is selected, copy it manually (Ctrl/Cmd+C).");
  }
}

async function handleApplyForAffiliate(button) {
  const banner = document.querySelector("[data-affiliate-apply-banner]");
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
  button.disabled = true;

  try {
    await applyForAffiliateProgramme();
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// Version 7, Milestone 176: affiliate application/document
// verification — one long form (not a wizard, see
// affiliateApplicationPage.js's own header comment), one delegated
// listener set covering save-draft/submit/document-upload/the two
// conditional-field toggles (identity type, applicant type).
const AFFILIATE_APPLICATION_TEXT_FIELD_IDS = [
  "firstName", "middleName", "surname", "dateOfBirth", "nationality", "idNumber", "passportNumber",
  "contactEmail", "mobileNumber", "whatsappNumber", "preferredContactMethod",
  "addressLine1", "addressLine2", "suburb", "city", "province", "postalCode", "country",
  "businessName", "businessRegistrationNumber", "businessWebsite",
  "promotionPlan", "websiteUrl", "facebookUrl", "instagramUrl", "tiktokUrl", "youtubeUrl", "otherPlatform", "audienceSize", "motivation",
];

function collectAffiliateApplicationFormValues(form) {
  const values = {};
  for (const id of AFFILIATE_APPLICATION_TEXT_FIELD_IDS) {
    const field = form.querySelector(`#${id}`);
    if (field) values[id] = field.value.trim() || null;
  }
  const identityType = form.querySelector("#identityType");
  if (identityType) values.identityType = identityType.value || null;
  const applicantType = form.querySelector("#applicantType");
  if (applicantType) values.applicantType = applicantType.value || null;
  const infoAccurateConfirmed = form.querySelector("#infoAccurateConfirmed");
  if (infoAccurateConfirmed) values.infoAccurateConfirmed = infoAccurateConfirmed.checked;
  const termsAccepted = form.querySelector("#termsAccepted");
  if (termsAccepted) values.termsAccepted = termsAccepted.checked;
  return values;
}

function showAffiliateApplicationBanner(message, isSuccess = false) {
  const errorBanner = document.querySelector("[data-affiliate-application-banner]");
  const successBanner = document.querySelector("[data-affiliate-application-success]");
  if (errorBanner) {
    errorBanner.hidden = isSuccess;
    errorBanner.textContent = isSuccess ? "" : message;
  }
  if (successBanner) {
    successBanner.hidden = !isSuccess;
    successBanner.textContent = isSuccess ? message : "";
  }
}

async function handleSaveAffiliateApplicationDraft(button) {
  const form = document.getElementById("affiliate-application-form");
  if (!form) return;
  button.disabled = true;

  try {
    await updateMyAffiliateApplication(collectAffiliateApplicationFormValues(form));
    showAffiliateApplicationBanner("Draft saved.", true);
  } catch (error) {
    showAffiliateApplicationBanner(error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.");
  } finally {
    button.disabled = false;
  }
}

async function handleSubmitAffiliateApplication(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    // Save every current field first — submit itself only validates
    // what's already stored server-side, it never reads the form body.
    await updateMyAffiliateApplication(collectAffiliateApplicationFormValues(form));
    await submitMyAffiliateApplication();
    rerenderCurrentRoute();
  } catch (error) {
    showAffiliateApplicationBanner(error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.");
    if (submitButton) submitButton.disabled = false;
  }
}

async function handleUploadAffiliateDocument(button) {
  const slot = button.dataset.slot;
  const fileInput = document.querySelector(`[data-document-file-input][data-slot="${slot}"]`);
  const typeSelect = document.querySelector(`[data-document-type-select][data-slot="${slot}"]`);
  const banner = document.querySelector(`[data-document-upload-banner="${slot}"]`);
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const file = fileInput?.files?.[0];
  if (!file) {
    if (banner) {
      banner.textContent = "Please choose a file first.";
      banner.hidden = false;
    }
    return;
  }
  // Only IDENTITY (SA ID vs Passport) and PROOF_OF_RESIDENCE (bank
  // statement vs municipal letter vs other) have a document-type
  // choice — BANKING_CONFIRMATION_LETTER's slot renders no type select
  // at all (see renderDocumentSlot() in affiliateApplicationPage.js),
  // since the slot itself is the document type.
  const requiresTypeSelect = slot === "IDENTITY" || slot === "PROOF_OF_RESIDENCE";
  if (requiresTypeSelect && !typeSelect?.value) {
    if (banner) {
      banner.textContent = "Please select a document type first.";
      banner.hidden = false;
    }
    return;
  }

  button.disabled = true;
  try {
    await uploadMyAffiliateDocument({
      file,
      slot,
      identityDocumentType: slot === "IDENTITY" ? typeSelect.value : undefined,
      proofOfResidenceType: slot === "PROOF_OF_RESIDENCE" ? typeSelect.value : undefined,
    });
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

function setupAffiliateApplicationForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("#affiliate-application-form");
    if (!form) return;
    event.preventDefault();
    handleSubmitAffiliateApplication(form);
  });

  document.addEventListener("click", (event) => {
    const saveDraftButton = event.target.closest('[data-action="save-affiliate-application-draft"]');
    if (saveDraftButton) {
      handleSaveAffiliateApplicationDraft(saveDraftButton);
      return;
    }
    const uploadButton = event.target.closest('[data-action="upload-affiliate-document"]');
    if (uploadButton) {
      handleUploadAffiliateDocument(uploadButton);
    }
  });

  // Conditional fields — never hidden fields that still submit stale
  // values, since collectAffiliateApplicationFormValues() reads every
  // field's current DOM value regardless of visibility; hiding is pure
  // UX, the backend is the real authority on what's required.
  document.addEventListener("change", (event) => {
    if (event.target.id === "identityType") {
      const idField = document.querySelector("[data-id-number-field]");
      const passportField = document.querySelector("[data-passport-number-field]");
      if (idField) idField.hidden = event.target.value !== "SA_ID";
      if (passportField) passportField.hidden = event.target.value !== "PASSPORT";
    }
    if (event.target.id === "applicantType") {
      const businessFields = document.querySelector("[data-business-fields]");
      if (businessFields) businessFields.hidden = event.target.value !== "BUSINESS";
    }
  });
}

// Admin order status update (Version 7, Milestone 64). Delegated
// listeners so the controls keep working no matter how many times the
// order detail page re-renders (each status change triggers a
// rerenderCurrentRoute(), which replaces the whole page markup).
// adminSelectedNextStatus tracks the status the admin picked between
// clicking a "Move to X" button and confirming the change — cleared
// again as soon as the confirmation form is dismissed or submitted.
const ADMIN_STATUS_NOTE_MAX_LENGTH = 500;
let adminSelectedNextStatus = null;

function setupAdminOrderStatusForm() {
  document.addEventListener("click", (event) => {
    const selectButton = event.target.closest('[data-action="admin-select-next-status"]');
    if (selectButton) {
      handleAdminSelectNextStatus(selectButton);
      return;
    }

    const cancelButton = event.target.closest('[data-action="admin-cancel-status-update"]');
    if (cancelButton) {
      handleAdminCancelStatusSelection(cancelButton);
    }
  });

  document.addEventListener("input", (event) => {
    const textarea = event.target.closest("#adminStatusNote");
    if (!textarea) return;
    updateAdminStatusNoteCount(textarea);
  });

  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-status-confirm]");
    if (!form) return;

    event.preventDefault();
    handleAdminStatusUpdateSubmit(form);
  });
}

function handleAdminSelectNextStatus(button) {
  const container = button.closest(".admin-status-update");
  if (!container) return;

  const currentStatus = container.dataset.currentStatus;
  const nextStatus = button.dataset.status;
  adminSelectedNextStatus = nextStatus;

  const confirmForm = container.querySelector("[data-admin-status-confirm]");
  const confirmText = container.querySelector("[data-admin-status-confirm-text]");
  const cancelWarning = container.querySelector("[data-admin-status-cancel-warning]");
  const noteRequiredHint = container.querySelector("[data-admin-status-note-required]");
  const banner = container.querySelector("[data-admin-status-banner]");
  const textarea = container.querySelector("#adminStatusNote");

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
  if (textarea) textarea.value = "";
  updateAdminStatusNoteCount(textarea);

  if (confirmText) {
    confirmText.textContent = `Confirm that you want to change this order from ${humanizeEnum(currentStatus)} to ${humanizeEnum(nextStatus)}.`;
  }

  const isCancellation = nextStatus === "CANCELLED";
  if (cancelWarning) cancelWarning.hidden = !isCancellation;
  if (noteRequiredHint) noteRequiredHint.hidden = !isCancellation;

  if (confirmForm) {
    confirmForm.hidden = false;
    confirmForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function handleAdminCancelStatusSelection(button) {
  const container = button.closest(".admin-status-update");
  const confirmForm = container?.querySelector("[data-admin-status-confirm]");
  if (confirmForm) confirmForm.hidden = true;
  adminSelectedNextStatus = null;
}

function updateAdminStatusNoteCount(textarea) {
  if (!textarea) return;
  const container = textarea.closest(".admin-status-update");
  const countEl = container?.querySelector("[data-admin-status-note-count]");
  if (!countEl) return;
  countEl.textContent = String(ADMIN_STATUS_NOTE_MAX_LENGTH - textarea.value.length);
}

async function handleAdminStatusUpdateSubmit(form) {
  const container = form.closest(".admin-status-update");
  const orderNumber = container?.dataset.orderNumber;
  if (!container || !orderNumber || !adminSelectedNextStatus) return;

  const textarea = form.querySelector("#adminStatusNote");
  const banner = form.querySelector("[data-admin-status-banner]");
  const submitButton = form.querySelector('button[type="submit"]');
  const note = textarea ? textarea.value.trim() : "";

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  if (adminSelectedNextStatus === "CANCELLED" && !note) {
    if (banner) {
      banner.textContent = "A note is required when cancelling an order.";
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await updateAdminOrderStatus(orderNumber, adminSelectedNextStatus, note || undefined);
    setPendingAdminMessage(`Order status updated to ${humanizeEnum(adminSelectedNextStatus)}.`);
    adminSelectedNextStatus = null;
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }

    // 400 (invalid status/transition/note) carries a specific,
    // already-safe message from the backend; anything else (404,
    // unreachable backend, unexpected 500) gets a generic message —
    // never a raw stack trace or internal error string.
    const message =
      error instanceof ApiError && error.status === 400
        ? error.message
        : error instanceof ApiError && error.status === 404
          ? "Order not found."
          : "Something went wrong. Please try again shortly.";

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
    if (submitButton) submitButton.disabled = false;
  }
}

// Admin manual shipping update (Version 7, Milestone 106). Delegated
// the same way as the order status form above — the order detail page
// can re-render (rerenderCurrentRoute()) after a successful save, so a
// direct listener bound once at render time wouldn't survive that.
// Every field is always sent, even blank — an intentionally-blanked
// optional field means "clear it" server-side (adminShipping.service.
// ts's parseOptionalText/parseOptionalDate).
function setupAdminShippingForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest(".admin-shipping-form");
    if (!form) return;

    event.preventDefault();
    handleAdminShippingUpdateSubmit(form);
  });
}

async function handleAdminShippingUpdateSubmit(form) {
  const orderNumber = form.dataset.orderNumber;
  if (!orderNumber) return;

  const banner = form.querySelector("[data-admin-shipping-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const formData = new FormData(form);
  const fields = {
    status: formData.get("status"),
    courierName: formData.get("courierName") || "",
    trackingNumber: formData.get("trackingNumber") || "",
    trackingUrl: formData.get("trackingUrl") || "",
    estimatedDelivery: formData.get("estimatedDelivery") || "",
  };

  if (submitButton) submitButton.disabled = true;

  try {
    await updateAdminShipping(orderNumber, fields);
    setPendingAdminMessage("Shipping details updated.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }

    // 400 (invalid status/URL/date) carries a specific, already-safe
    // message from the backend; anything else (404, unreachable
    // backend, unexpected 500) gets a generic message.
    const message =
      error instanceof ApiError && error.status === 400
        ? error.message
        : error instanceof ApiError && error.status === 404
          ? "Order not found."
          : "Something went wrong. Please try again shortly.";

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
    if (submitButton) submitButton.disabled = false;
  }
}

// Admin product filters (Version 7, Milestone 67). The filter form
// doesn't submit to an API directly — it just rebuilds the URL hash
// with the chosen search/status/category values (page reset to 1) and
// lets the router's own re-render pick them up, same as every other
// query-string-driven admin list.
function setupAdminProductFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-product-filter-form]");
    if (!form) return;

    event.preventDefault();

    const search = form.querySelector('input[name="search"]')?.value.trim() || "";
    const status = form.querySelector('select[name="status"]')?.value || "";
    const categoryId = form.querySelector('select[name="categoryId"]')?.value || "";

    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (status) params.set("status", status);
    if (categoryId) params.set("categoryId", categoryId);
    params.set("page", "1");

    navigateTo(`/admin/products?${params.toString()}`);
  });
}

// Admin product create/edit form (Version 7, Milestone 67). One
// delegated submit handler for both pages — data-mode on the form
// (set by adminProductForm.js) decides whether this calls
// createAdminProduct or updateAdminProduct. SKU/slug are never read
// from the edit form at all (they're rendered as read-only text, not
// inputs, on that page) — the payload sent on edit simply never
// contains those keys, matching the backend's own restricted-fields
// enforcement rather than relying on it alone.
function setupAdminProductForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-product-form]");
    if (!form) return;

    event.preventDefault();
    handleAdminProductFormSubmit(form);
  });

  // Version 7, Milestone 152: shows/hides the Digital Terms Note +
  // Download Enabled fields as the owner switches Product Type —
  // purely a display convenience; the actual create/update payload
  // already reads productType directly from the select regardless of
  // which fields are currently visible.
  document.addEventListener("change", (event) => {
    if (!event.target.matches("[data-admin-product-type-select]")) return;
    const form = event.target.closest("[data-admin-product-form]");
    const digitalFields = form?.querySelector("[data-admin-digital-fields]");
    if (digitalFields) digitalFields.hidden = event.target.value !== "DIGITAL";
  });

  // Milestone 181, Part C: shows/hides the preorder date/discount
  // fields as the owner toggles Preorder Enabled — purely a display
  // convenience, same pattern as the Product Type toggle above. The
  // actual submit payload always reads isPreorderEnabled directly from
  // the checkbox regardless of which fields are currently visible.
  document.addEventListener("change", (event) => {
    if (!event.target.matches("[data-admin-preorder-enabled-toggle]")) return;
    const form = event.target.closest("[data-admin-product-form]");
    const preorderFields = form?.querySelector("[data-admin-preorder-fields]");
    if (preorderFields) preorderFields.hidden = !event.target.checked;
  });

  // Milestone 188: shows/hides the option-group editor as "This product
  // has variations" is toggled — purely a display convenience, same
  // pattern as Product Type/Preorder Enabled above. Once a product
  // already hasVariants, this checkbox itself is rendered disabled (see
  // adminProductForm.js's renderVariationOptionsSection()) so it can
  // never actually be unchecked in the UI — reversing a variable
  // product is a deliberate, documented limitation (Part O), enforced
  // for real on the backend regardless of anything here.
  document.addEventListener("change", (event) => {
    if (!event.target.matches("[data-admin-has-variants-toggle]")) return;
    const form = event.target.closest("[data-admin-product-form]");
    const editor = form?.querySelector("[data-admin-variant-options-editor]");
    if (editor) editor.hidden = !event.target.checked;
  });

  document.addEventListener("click", (event) => {
    const addButton = event.target.closest('[data-action="add-variant-option-group"]');
    if (addButton) {
      const form = addButton.closest("[data-admin-product-form]");
      const groupsContainer = form?.querySelector("[data-variant-option-groups]");
      if (groupsContainer) {
        const index = groupsContainer.querySelectorAll("[data-variant-option-group-row]").length;
        groupsContainer.insertAdjacentHTML("beforeend", renderOptionGroupRow({ name: "", values: [] }, index));
      }
      return;
    }

    const removeButton = event.target.closest('[data-action="remove-variant-option-group"]');
    if (removeButton) {
      removeButton.closest("[data-variant-option-group-row]")?.remove();
      return;
    }

    // Milestone 188A, Part C: fills the Values field with the 11 South
    // African written languages (never South African Sign Language —
    // the brief's own explicit exclusion). A plain overwrite, not a
    // merge, so re-clicking after editing simply re-fills the preset;
    // the owner can still freely remove any language before saving.
    const presetButton = event.target.closest('[data-action="add-south-african-languages"]');
    if (presetButton) {
      const row = presetButton.closest("[data-variant-option-group-row]");
      const valuesInput = row?.querySelector("[data-variant-option-values]");
      if (valuesInput) valuesInput.value = SOUTH_AFRICAN_LANGUAGES.join(", ");
    }
  });

  // Milestone 188A, Part C: "Add South African Languages" only ever
  // shows next to an option group actually named "Language" (case-
  // insensitive) — same live-toggle pattern as Product Type/Preorder
  // Enabled above, just keyed off free text instead of a select/
  // checkbox.
  document.addEventListener("input", (event) => {
    if (!event.target.matches("[data-variant-option-name]")) return;
    const row = event.target.closest("[data-variant-option-group-row]");
    const presetButton = row?.querySelector('[data-action="add-south-african-languages"]');
    if (presetButton) presetButton.hidden = event.target.value.trim().toLowerCase() !== "language";
  });
}

// Milestone 181, Part T: a datetime-local input's value has no
// timezone of its own — `new Date(value)` on a "YYYY-MM-DDTHH:mm"
// string (no offset) is parsed as the browser's own local wall-clock
// time per the ES2015+ Date-parsing spec, which for this dashboard
// (used from South Africa) is SAST. Returns null for an empty/blank
// input so an optional date field submits null rather than an
// "Invalid Date" ISO string.
function readAdminDatetimeLocalField(form, id) {
  const raw = form.querySelector(`#${id}`)?.value;
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseAdminProductFeatures(rawText) {
  return rawText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 20);
}

function readAdminProductFormValues(form) {
  const name = form.querySelector("#productName")?.value.trim() || "";
  const categoryId = form.querySelector("#productCategory")?.value || "";
  const shortDescription = form.querySelector("#productShortDescription")?.value.trim() || "";
  const description = form.querySelector("#productDescription")?.value.trim() || "";
  const priceRaw = form.querySelector("#productPrice")?.value;
  const oldPriceRaw = form.querySelector("#productOldPrice")?.value;
  const stockRaw = form.querySelector("#productStock")?.value;
  const lowStockThresholdRaw = form.querySelector("#productLowStockThreshold")?.value;
  const status = form.querySelector("#productStatus")?.value || "DRAFT";
  const ageRange = form.querySelector("#productAgeRange")?.value.trim() || "";
  const featuresText = form.querySelector("#productFeatures")?.value || "";
  const discountLabel = form.querySelector("#productDiscountLabel")?.value.trim() || "";
  const isFeatured = form.querySelector("#productIsFeatured")?.checked || false;
  const isBestSeller = form.querySelector("#productIsBestSeller")?.checked || false;
  const isNewArrival = form.querySelector("#productIsNewArrival")?.checked || false;
  const productType = form.querySelector("#productType")?.value || "PHYSICAL";
  const digitalTermsNote = form.querySelector("#productDigitalTermsNote")?.value.trim() || "";
  const downloadEnabled = form.querySelector("#productDownloadEnabled")?.checked ?? true;
  const isPreorderEnabled = form.querySelector("#productPreorderEnabled")?.checked || false;
  const preorderStartAt = readAdminDatetimeLocalField(form, "productPreorderStartAt");
  const preorderEndAt = readAdminDatetimeLocalField(form, "productPreorderEndAt");
  const preorderReleaseAt = readAdminDatetimeLocalField(form, "productPreorderReleaseAt");
  const isPreorderDiscountEligible = form.querySelector("#productPreorderDiscountEligible")?.checked || false;
  const hasVariants = form.querySelector("#productHasVariants")?.checked || false;
  const variantOptions = Array.from(form.querySelectorAll("[data-variant-option-group-row]"))
    .map((row) => {
      const groupName = row.querySelector("[data-variant-option-name]")?.value.trim() || "";
      const valuesRaw = row.querySelector("[data-variant-option-values]")?.value || "";
      const values = valuesRaw
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      return { name: groupName, values };
    })
    .filter((group) => group.name.length > 0 && group.values.length > 0);

  return {
    name,
    categoryId,
    shortDescription: shortDescription || null,
    description: description || null,
    price: priceRaw ? Number(priceRaw) : NaN,
    oldPrice: oldPriceRaw ? Number(oldPriceRaw) : null,
    stockQuantity: stockRaw === "" ? NaN : Number(stockRaw),
    lowStockThreshold: lowStockThresholdRaw === "" ? 5 : Number(lowStockThresholdRaw),
    status,
    ageRange: ageRange || null,
    features: parseAdminProductFeatures(featuresText),
    discountLabel: discountLabel || null,
    isFeatured,
    isBestSeller,
    isNewArrival,
    productType,
    digitalTermsNote: digitalTermsNote || null,
    downloadEnabled,
    isPreorderEnabled,
    preorderStartAt,
    preorderEndAt,
    preorderReleaseAt,
    isPreorderDiscountEligible,
    hasVariants,
    variantOptions,
  };
}

// Client-side validation is a UX convenience only — the backend
// (adminProduct.service.ts) independently re-validates every field
// regardless and remains the final authority.
function validateAdminProductForm(values, mode) {
  if (!values.name) return "Name is required.";
  if (!values.categoryId) return "Category is required.";
  if (!Number.isFinite(values.price) || values.price <= 0) return "Price must be a number greater than 0.";
  if (!Number.isInteger(values.stockQuantity) || values.stockQuantity < 0) return "Stock quantity must be a whole number of 0 or more.";
  if (!Number.isInteger(values.lowStockThreshold) || values.lowStockThreshold < 0) return "Low stock threshold must be a whole number of 0 or more.";
  if (values.oldPrice !== null && (!Number.isFinite(values.oldPrice) || values.oldPrice <= 0)) return "Old price must be a number greater than 0.";
  if (values.hasVariants && values.variantOptions.length === 0) {
    return 'At least one option group (a name and at least one comma-separated value) is required when "This product has variations" is checked.';
  }

  if (mode === "create") {
    const sku = document.getElementById("productSku")?.value.trim();
    if (!sku) return "SKU is required.";
  }

  // Version 7, Milestone 152: UX convenience only, mirroring
  // adminProduct.service.ts's own assertDigitalProductHasFileIfActive()
  // — the backend remains the final authority regardless of what
  // passes here.
  if (values.productType === "DIGITAL" && values.status === "ACTIVE") {
    const hasFile = Boolean(document.querySelector("[data-admin-digital-asset-card]"));
    if (mode === "create" || !hasFile) {
      return "A digital product cannot be Active until a digital file has been uploaded. Save as Draft first, then upload the file.";
    }
  }

  const descriptionCharacterCount = getDescriptionVisibleCharacterCount("productDescription");
  if (descriptionCharacterCount > MAX_DESCRIPTION_VISIBLE_CHARACTERS) {
    return `Full Description must be ${MAX_DESCRIPTION_VISIBLE_CHARACTERS} visible characters or fewer (currently ${descriptionCharacterCount}).`;
  }

  // Milestone 181, Part C: UX convenience only, mirroring
  // preorder.service.ts's own validatePreorderConfig() — the backend
  // remains the final authority regardless of what passes here.
  if (values.isPreorderEnabled) {
    if (!values.preorderReleaseAt) return "Release Date is required while Preorder Enabled is checked.";
    if (values.preorderStartAt && values.preorderEndAt && new Date(values.preorderEndAt) < new Date(values.preorderStartAt)) {
      return "Preorder End Date cannot be before Preorder Start Date.";
    }
    if (values.preorderStartAt && new Date(values.preorderReleaseAt) < new Date(values.preorderStartAt)) {
      return "Release Date cannot be before Preorder Start Date.";
    }
  }

  return null;
}

async function handleAdminProductFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-product-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminProductFormValues(form);
  const validationError = validateAdminProductForm(values, mode);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const sku = document.getElementById("productSku")?.value.trim();
      const slug = document.getElementById("productSlug")?.value.trim();

      const payload = { ...values, sku };
      if (slug) payload.slug = slug;

      const response = await createAdminProduct(payload);
      setPendingAdminMessage(`Product "${response.data.name}" created successfully.`);
      navigateTo(`/admin/products/${encodeURIComponent(response.data.id)}/edit`);
    } else {
      const productId = form.dataset.productId;
      // sku/slug are never included here at all — the edit page never
      // renders them as inputs, so there is nothing to read.
      await updateAdminProduct(productId, values);
      setPendingAdminMessage("Product updated successfully.");
      rerenderCurrentRoute();
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiError && error.status === 404) {
      message = "Product not found.";
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Admin product images (Version 7, Milestone 70). Uses the protected
// image routes already live from Milestone 69 — this file only adds
// the UI wiring, no new backend behaviour. No delete/remove action
// exists here by design (see VERSION_7_PRODUCT_IMAGE_UPLOAD_PLAN.md
// Section 10) — only upload, set-primary, and alt-text edit.
const MAX_ADMIN_IMAGE_FILE_SIZE_BYTES = 5 * 1024 * 1024; // kept in sync with adminProductImage.service.ts
const ALLOWED_ADMIN_IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

function setupAdminProductImages() {
  document.addEventListener("submit", (event) => {
    const uploadForm = event.target.closest("[data-admin-image-upload-form]");
    if (uploadForm) {
      event.preventDefault();
      handleAdminImageUploadSubmit(uploadForm);
      return;
    }

    const altForm = event.target.closest("[data-admin-image-alt-form]");
    if (altForm) {
      event.preventDefault();
      handleAdminImageAltSubmit(altForm);
    }
  });

  document.addEventListener("click", (event) => {
    const setPrimaryButton = event.target.closest("[data-admin-image-set-primary]");
    if (setPrimaryButton) {
      handleAdminImageSetPrimary(setPrimaryButton);
      return;
    }

    const altToggleButton = event.target.closest("[data-admin-image-alt-toggle]");
    if (altToggleButton) {
      const card = altToggleButton.closest("[data-admin-image-card]");
      const form = card?.querySelector("[data-admin-image-alt-form]");
      if (form) form.hidden = !form.hidden;
      return;
    }

    const altCancelButton = event.target.closest("[data-admin-image-alt-cancel]");
    if (altCancelButton) {
      const card = altCancelButton.closest("[data-admin-image-card]");
      const form = card?.querySelector("[data-admin-image-alt-form]");
      const input = form?.querySelector("[data-admin-image-alt-input]");
      if (input) input.value = input.defaultValue;
      if (form) form.hidden = true;
      return;
    }

    const removeButton = event.target.closest("[data-admin-image-remove]");
    if (removeButton) {
      handleAdminImageRemove(removeButton);
    }
  });
}

// Version 7, Milestone 171C: review moderation only — approve/reject an
// existing PENDING review. Neither button creates a review; both just
// call the matching backend endpoint (which itself only accepts a
// review that's currently PENDING — see adminProductReview.service.ts).
function setupAdminReviewModeration() {
  document.addEventListener("click", (event) => {
    const approveButton = event.target.closest('[data-action="approve-review"]');
    if (approveButton) {
      handleAdminReviewModeration(approveButton, approveAdminReview, "approved");
      return;
    }

    const rejectButton = event.target.closest('[data-action="reject-review"]');
    if (rejectButton) {
      handleAdminReviewModeration(rejectButton, rejectAdminReview, "rejected");
    }
  });
}

async function handleAdminReviewModeration(button, apiCall, verb) {
  const reviewId = button.dataset.reviewId;
  const row = button.closest("[data-review-row]");
  const banner = document.querySelector("[data-admin-reviews-banner]");
  const rowButtons = row?.querySelectorAll("button") || [];

  rowButtons.forEach((btn) => (btn.disabled = true));

  try {
    await apiCall(reviewId);
    if (row) {
      row.remove();
    }
    if (banner) {
      banner.textContent = `Review ${verb}.`;
      banner.classList.remove("form-banner--error");
      banner.classList.add("form-banner--success");
      banner.hidden = false;
    }
  } catch (error) {
    rowButtons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.classList.remove("form-banner--success");
      banner.classList.add("form-banner--error");
      banner.hidden = false;
    }
  }
}

// Admin affiliate products (Version 7, Milestone 172B). Same filter/
// form/action wiring shape as the product management functions above,
// applied to the new, fully separate AffiliateProduct admin surface.
// Nothing here is public — no cart/checkout/Merchant-feed code is
// imported or touched anywhere in this section.
function setupAdminAffiliateFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-affiliate-filter-form]");
    if (!form) return;

    event.preventDefault();

    const search = form.querySelector('input[name="search"]')?.value.trim() || "";
    const isActive = form.querySelector('select[name="isActive"]')?.value || "";

    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (isActive) params.set("isActive", isActive);
    params.set("page", "1");

    navigateTo(`/admin/affiliate?${params.toString()}`);
  });
}

function setupAdminAffiliateForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-affiliate-form]");
    if (!form) return;

    event.preventDefault();
    handleAdminAffiliateFormSubmit(form);
  });
}

function readAdminAffiliateFormValues(form) {
  const title = form.querySelector("#affiliateTitle")?.value.trim() || "";
  const author = form.querySelector("#affiliateAuthor")?.value.trim() || "";
  const slug = form.querySelector("#affiliateSlug")?.value.trim() || "";
  const trackingSlug = form.querySelector("#affiliateTrackingSlug")?.value.trim() || "";
  const description = form.querySelector("#affiliateDescription")?.value.trim() || "";
  const imageUrl = form.querySelector("#affiliateImageUrl")?.value.trim() || "";
  const category = form.querySelector("#affiliateCategory")?.value.trim() || "";
  const merchantName = form.querySelector("#affiliateMerchantName")?.value.trim() || "";
  const affiliateNetwork = form.querySelector("#affiliateNetwork")?.value.trim() || "";
  const affiliateUrl = form.querySelector("#affiliateUrl")?.value.trim() || "";
  const priceRaw = form.querySelector("#affiliatePrice")?.value;
  const currency = form.querySelector("#affiliateCurrency")?.value.trim() || "ZAR";
  const discountText = form.querySelector("#affiliateDiscountText")?.value.trim() || "";
  const ratingRaw = form.querySelector("#affiliateRating")?.value;
  const isFeatured = form.querySelector("#affiliateIsFeatured")?.checked || false;
  const isActive = form.querySelector("#affiliateIsActive")?.checked ?? true;

  return {
    title,
    author: author || null,
    slug: slug || undefined,
    trackingSlug: trackingSlug || undefined,
    description: description || null,
    imageUrl: imageUrl || null,
    category: category || null,
    merchantName,
    affiliateNetwork: affiliateNetwork || null,
    affiliateUrl,
    price: priceRaw ? Number(priceRaw) : null,
    currency,
    discountText: discountText || null,
    rating: ratingRaw ? Number(ratingRaw) : null,
    isFeatured,
    isActive,
  };
}

// Client-side validation is a UX convenience only — the backend
// (adminAffiliateProduct.service.ts, including affiliateUrl.validator.ts)
// independently re-validates every field regardless and remains the
// final authority, same discipline as validateAdminProductForm() above.
function validateAdminAffiliateForm(values) {
  if (!values.title) return "Title is required.";
  if (!values.merchantName) return "Merchant is required.";
  if (!values.affiliateUrl) return "Affiliate URL is required.";
  try {
    const parsed = new URL(values.affiliateUrl);
    if (parsed.protocol !== "https:") return "Affiliate URL must start with https://.";
  } catch {
    return "Affiliate URL must be a valid, absolute URL.";
  }
  if (values.price !== null && (!Number.isFinite(values.price) || values.price < 0)) return "Price must be a non-negative number.";
  if (values.rating !== null && (!Number.isFinite(values.rating) || values.rating < 0 || values.rating > 5)) return "Rating must be a number between 0 and 5.";
  return null;
}

async function handleAdminAffiliateFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-affiliate-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminAffiliateFormValues(form);
  const validationError = validateAdminAffiliateForm(values);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const response = await createAdminAffiliateProduct(values);
      setPendingAdminMessage(`Affiliate product "${response.data.title}" created successfully.`);
      navigateTo(`/admin/affiliate/${encodeURIComponent(response.data.id)}/edit`);
    } else {
      const affiliateProductId = form.dataset.affiliateProductId;
      // slug/trackingSlug are only included when the field actually
      // changed from what was rendered — readAdminAffiliateFormValues()
      // always reads the current input value, so an untouched field
      // round-trips as the same value it was loaded with, never
      // silently cleared or regenerated by an unrelated edit.
      await updateAdminAffiliateProduct(affiliateProductId, values);
      setPendingAdminMessage("Affiliate product updated successfully.");
      rerenderCurrentRoute();
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiError && error.status === 404) {
      message = "Affiliate product not found.";
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 190B: `apiCall` is a closure, not a direct function
// reference — activateAdminAffiliateProduct etc. are the lazy-loaded
// `let` bindings populated by ensureAdminModulesLoaded() (see that
// function's own header comment). This object literal itself still
// evaluates once, at module load, well before that promise resolves;
// a direct reference (`apiCall: activateAdminAffiliateProduct`) would
// permanently capture whatever that variable held at THAT instant —
// always `undefined` — since object-literal property values are
// copied once, not re-read later, unlike a function body's own
// variable references. A closure defers the lookup to call time
// instead, by which point the real function is in scope. Confirmed
// this was a genuine bug, not just a theoretical one: an isolated
// Playwright investigation caught the un-wrapped version of this exact
// pattern (ADMIN_REFERRAL_AFFILIATE_ACTIONS below) silently no-op'ing
// approve/reject/suspend/reactivate site-wide.
const ADMIN_AFFILIATE_ACTIONS = {
  "activate-affiliate-product": { apiCall: (id) => activateAdminAffiliateProduct(id), verb: "activated" },
  "deactivate-affiliate-product": { apiCall: (id) => deactivateAdminAffiliateProduct(id), verb: "deactivated" },
  "feature-affiliate-product": { apiCall: (id) => featureAdminAffiliateProduct(id), verb: "featured" },
  "unfeature-affiliate-product": { apiCall: (id) => unfeatureAdminAffiliateProduct(id), verb: "unfeatured" },
};

function setupAdminAffiliateActions() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = ADMIN_AFFILIATE_ACTIONS[button.dataset.action];
    if (!action) return;

    handleAdminAffiliateAction(button, action.apiCall, action.verb);
  });
}

async function handleAdminAffiliateAction(button, apiCall, verb) {
  const affiliateProductId = button.dataset.affiliateProductId;
  const row = button.closest("[data-affiliate-product-row]");
  const banner = document.querySelector("[data-admin-affiliate-banner]");
  const rowButtons = row?.querySelectorAll("button") || [];

  rowButtons.forEach((btn) => (btn.disabled = true));
  if (banner) banner.hidden = true;

  try {
    await apiCall(affiliateProductId);
    setPendingAdminMessage(`Affiliate product ${verb}.`);
    rerenderCurrentRoute();
  } catch (error) {
    rowButtons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// Seasonedz's own affiliate/referral programme admin (Version 7,
// Milestone 172B.3). Same filter/form/action wiring shape as the
// affiliate-product functions above, applied to the new, fully
// separate Referrals admin surface. No checkout/discount/commission
// code is touched anywhere in this section — creating or editing an
// Affiliate here has no effect on the live storefront.
function setupAdminReferralAffiliateFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-referral-affiliate-filter-form]");
    if (!form) return;

    event.preventDefault();

    const search = form.querySelector('input[name="search"]')?.value.trim() || "";
    const status = form.querySelector('select[name="status"]')?.value || "";

    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (status) params.set("status", status);
    params.set("page", "1");

    navigateTo(`/admin/referrals/affiliates?${params.toString()}`);
  });
}

function setupAdminReferralAffiliateForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-referral-affiliate-form]");
    if (!form) return;

    event.preventDefault();
    handleAdminReferralAffiliateFormSubmit(form);
  });
}

function readAdminReferralAffiliateFormValues(form) {
  const name = form.querySelector("#referralAffiliateName")?.value.trim() || "";
  const email = form.querySelector("#referralAffiliateEmail")?.value.trim() || "";
  const phone = form.querySelector("#referralAffiliatePhone")?.value.trim() || "";
  const referralCode = form.querySelector("#referralAffiliateCode")?.value.trim() || "";
  const commissionRateOverrideRaw = form.querySelector("#referralAffiliateCommissionOverride")?.value;
  const discountRateOverrideRaw = form.querySelector("#referralAffiliateDiscountOverride")?.value;
  const customerId = form.querySelector("#referralAffiliateCustomerId")?.value.trim() || "";
  const notes = form.querySelector("#referralAffiliateNotes")?.value.trim() || "";

  return {
    name,
    email,
    phone: phone || null,
    referralCode: referralCode || undefined,
    commissionRateOverride: commissionRateOverrideRaw ? Number(commissionRateOverrideRaw) : null,
    discountRateOverride: discountRateOverrideRaw ? Number(discountRateOverrideRaw) : null,
    customerId: customerId || null,
    notes: notes || null,
  };
}

// Client-side validation is a UX convenience only — the backend
// (referralAffiliate.service.ts) independently re-validates every
// field regardless and remains the final authority.
function validateAdminReferralAffiliateForm(values) {
  if (!values.name) return "Name is required.";
  if (!values.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) return "A valid email is required.";
  if (values.commissionRateOverride !== null && (!Number.isFinite(values.commissionRateOverride) || values.commissionRateOverride < 0 || values.commissionRateOverride > 50)) {
    return "Commission rate override must be a number between 0 and 50.";
  }
  if (values.discountRateOverride !== null && (!Number.isFinite(values.discountRateOverride) || values.discountRateOverride < 0 || values.discountRateOverride > 50)) {
    return "Referral discount override must be a number between 0 and 50.";
  }
  return null;
}

async function handleAdminReferralAffiliateFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-referral-affiliate-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminReferralAffiliateFormValues(form);
  const validationError = validateAdminReferralAffiliateForm(values);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const response = await createAdminAffiliate(values);
      setPendingAdminMessage(`Affiliate "${response.data.name}" created successfully.`);
      navigateTo(`/admin/referrals/affiliates/${encodeURIComponent(response.data.id)}/edit`);
    } else {
      const affiliateId = form.dataset.affiliateId;
      // email/customerId/referralCode/notes/overrides are only ever
      // read from this form's current input values — an untouched
      // field round-trips as the same value it was loaded with, never
      // silently cleared by an unrelated edit.
      await updateAdminAffiliate(affiliateId, values);
      setPendingAdminMessage("Affiliate updated successfully.");
      rerenderCurrentRoute();
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiError && error.status === 404) {
      message = "Affiliate not found.";
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 190B: closures, not direct references — see
// ADMIN_AFFILIATE_ACTIONS's own comment above for why (this is the
// exact pattern an isolated Playwright investigation caught actually
// broken in production behaviour: every one of these four actions
// silently no-op'd, never calling their real endpoint, with no visible
// error beyond the handler's own generic catch-block banner).
const ADMIN_REFERRAL_AFFILIATE_ACTIONS = {
  "approve-affiliate": { apiCall: (id) => approveAdminAffiliate(id), verb: "approved" },
  "reject-affiliate": { apiCall: (id) => rejectAdminAffiliate(id), verb: "rejected" },
  "suspend-affiliate": { apiCall: (id) => suspendAdminAffiliate(id), verb: "suspended" },
  "reactivate-affiliate": { apiCall: (id) => reactivateAdminAffiliate(id), verb: "reactivated" },
};

function setupAdminReferralAffiliateActions() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = ADMIN_REFERRAL_AFFILIATE_ACTIONS[button.dataset.action];
    if (!action) return;

    handleAdminReferralAffiliateAction(button, action.apiCall, action.verb);
  });
}

async function handleAdminReferralAffiliateAction(button, apiCall, verb) {
  const affiliateId = button.dataset.affiliateId;
  const row = button.closest("[data-affiliate-row]");
  const banner = document.querySelector("[data-admin-referral-affiliate-banner]");
  const rowButtons = row?.querySelectorAll("button") || [];

  rowButtons.forEach((btn) => (btn.disabled = true));
  if (banner) banner.hidden = true;

  try {
    await apiCall(affiliateId);
    setPendingAdminMessage(`Affiliate ${verb}.`);
    rerenderCurrentRoute();
  } catch (error) {
    rowButtons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// Milestone 197: admin coupon-code discount system. Same filter/form/
// action wiring shape as the Referral Affiliate section above — no
// checkout/discount math lives here, this only ever relays the admin's
// create/edit/activate/deactivate/delete action to coupon.service.ts,
// which remains the sole authority on every validation rule.
function setupAdminCouponForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-coupon-form]");
    if (!form) return;

    event.preventDefault();
    handleAdminCouponFormSubmit(form);
  });

  // UX-only: keeps the Discount Value hint accurate as the admin
  // switches between Percentage and Fixed Amount — coupon.service.ts's
  // own parseCouponInput() is what actually enforces either range.
  document.addEventListener("change", (event) => {
    const select = event.target.closest("[data-admin-coupon-discount-type]");
    if (!select) return;
    const form = select.closest("[data-admin-coupon-form]");
    const hint = form?.querySelector("[data-admin-coupon-discount-value-hint]");
    if (!hint) return;
    hint.textContent = select.value === "PERCENTAGE" ? "A whole percentage between 1 and 100." : "A Rand amount greater than 0.";
  });
}

function readAdminCouponCheckedValues(form, name) {
  return Array.from(form.querySelectorAll(`input[name="${name}"]:checked`)).map((input) => input.value);
}

function readAdminCouponFormValues(form) {
  const code = form.querySelector("#couponCode")?.value.trim() || "";
  const description = form.querySelector("#couponDescription")?.value.trim() || "";
  const isActive = form.querySelector("#couponIsActive")?.checked ?? true;
  const freeDelivery = form.querySelector("#couponFreeDelivery")?.checked ?? false;
  const discountType = form.querySelector("#couponDiscountType")?.value || "PERCENTAGE";
  const discountValueRaw = form.querySelector("#couponDiscountValue")?.value;
  const minimumOrderSubtotalRaw = form.querySelector("#couponMinimumOrderSubtotal")?.value;
  const maximumOrderSubtotalRaw = form.querySelector("#couponMaximumOrderSubtotal")?.value;
  const maximumDiscountAmountRaw = form.querySelector("#couponMaximumDiscountAmount")?.value;
  const maxTotalUsesRaw = form.querySelector("#couponMaxTotalUses")?.value;
  const maxUsesPerCustomerRaw = form.querySelector("#couponMaxUsesPerCustomer")?.value;
  const customerEligibility = form.querySelector("#couponCustomerEligibility")?.value || "ALL";

  return {
    code,
    description: description || null,
    isActive,
    freeDelivery,
    discountType,
    discountValue: discountValueRaw === "" ? null : Number(discountValueRaw),
    minimumOrderSubtotal: minimumOrderSubtotalRaw === "" ? null : Number(minimumOrderSubtotalRaw),
    maximumOrderSubtotal: maximumOrderSubtotalRaw === "" ? null : Number(maximumOrderSubtotalRaw),
    maximumDiscountAmount: maximumDiscountAmountRaw === "" ? null : Number(maximumDiscountAmountRaw),
    startsAt: readAdminDatetimeLocalField(form, "couponStartsAt"),
    expiresAt: readAdminDatetimeLocalField(form, "couponExpiresAt"),
    maxTotalUses: maxTotalUsesRaw === "" ? null : Number(maxTotalUsesRaw),
    maxUsesPerCustomer: maxUsesPerCustomerRaw === "" ? null : Number(maxUsesPerCustomerRaw),
    customerEligibility,
    productIds: readAdminCouponCheckedValues(form, "couponProductIds"),
    categoryIds: readAdminCouponCheckedValues(form, "couponCategoryIds"),
    excludedProductIds: readAdminCouponCheckedValues(form, "couponExcludedProductIds"),
  };
}

// Client-side validation is a UX convenience only — coupon.service.ts's
// own parseCouponInput() independently re-validates every field and
// remains the final authority, with the exact same wording used here
// (Milestone 197, Part 5's own "specific message, not a generic Invalid
// input" requirement).
function validateAdminCouponForm(values) {
  if (!values.code || !/^[A-Z0-9_-]{3,32}$/i.test(values.code)) {
    return "Coupon code must be 3-32 characters, letters/numbers/hyphens/underscores only.";
  }
  if (values.discountValue === null || Number.isNaN(values.discountValue)) return "Discount value must be a valid number.";
  if (values.discountType === "PERCENTAGE" && (values.discountValue <= 0 || values.discountValue > 100)) {
    return "Percentage must be between 1 and 100.";
  }
  if (values.discountType === "FIXED_AMOUNT" && values.discountValue <= 0) {
    return "Fixed amount must be greater than 0.";
  }
  if (values.minimumOrderSubtotal !== null && (Number.isNaN(values.minimumOrderSubtotal) || values.minimumOrderSubtotal <= 0)) {
    return "Minimum order amount must be greater than 0.";
  }
  if (values.maximumOrderSubtotal !== null && (Number.isNaN(values.maximumOrderSubtotal) || values.maximumOrderSubtotal <= 0)) {
    return "Maximum order amount must be greater than 0.";
  }
  if (values.minimumOrderSubtotal !== null && values.maximumOrderSubtotal !== null && values.maximumOrderSubtotal <= values.minimumOrderSubtotal) {
    return "Maximum order amount must be greater than the minimum order amount.";
  }
  if (values.maximumDiscountAmount !== null && (Number.isNaN(values.maximumDiscountAmount) || values.maximumDiscountAmount <= 0)) {
    return "Maximum discount must be greater than 0.";
  }
  if (values.startsAt && values.expiresAt && new Date(values.expiresAt) <= new Date(values.startsAt)) {
    return "Expiry date must be after the start date.";
  }
  if (values.maxTotalUses !== null && (!Number.isInteger(values.maxTotalUses) || values.maxTotalUses <= 0)) {
    return "Maximum total uses must be a whole number greater than 0.";
  }
  if (values.maxUsesPerCustomer !== null && (!Number.isInteger(values.maxUsesPerCustomer) || values.maxUsesPerCustomer <= 0)) {
    return "Maximum uses per customer must be a whole number greater than 0.";
  }
  return null;
}

async function handleAdminCouponFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-coupon-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminCouponFormValues(form);
  const validationError = validateAdminCouponForm(values);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const response = await createAdminCoupon(values);
      setPendingAdminMessage(`Coupon "${response.data.code}" created successfully.`);
      navigateTo(`/admin/coupons/${encodeURIComponent(response.data.id)}/edit`);
    } else {
      const couponId = form.dataset.couponId;
      await updateAdminCoupon(couponId, values);
      setPendingAdminMessage("Coupon updated successfully.");
      rerenderCurrentRoute();
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiError && error.status === 404) {
      message = "Coupon not found.";
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

function setupAdminCouponActions() {
  document.addEventListener("click", (event) => {
    const activateButton = event.target.closest('[data-action="activate-coupon"]');
    if (activateButton) {
      handleAdminCouponAction(activateButton, (id) => activateAdminCoupon(id), "activated");
      return;
    }
    const deactivateButton = event.target.closest('[data-action="deactivate-coupon"]');
    if (deactivateButton) {
      handleAdminCouponAction(deactivateButton, (id) => deactivateAdminCoupon(id), "deactivated");
      return;
    }
    const deleteButton = event.target.closest('[data-action="delete-coupon"]');
    if (deleteButton) {
      const confirmed = window.confirm("Delete this coupon?\nThis cannot be undone. A coupon that has ever been used cannot be deleted — deactivate it instead.");
      if (!confirmed) return;
      handleAdminCouponAction(deleteButton, (id) => deleteAdminCoupon(id), "deleted");
    }
  });
}

async function handleAdminCouponAction(button, apiCall, verb) {
  const couponId = button.dataset.couponId;
  const row = button.closest("[data-coupon-row]");
  const banner = document.querySelector("[data-admin-coupon-banner]");
  const rowButtons = row?.querySelectorAll("button") || [];

  rowButtons.forEach((btn) => (btn.disabled = true));
  if (banner) banner.hidden = true;

  try {
    await apiCall(couponId);
    setPendingAdminMessage(`Coupon ${verb}.`);
    rerenderCurrentRoute();
  } catch (error) {
    rowButtons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// Milestone 198: B2B outreach — contacts, bulk import, campaigns and
// sending. Same filter/form/action wiring shape as the Coupons section
// above; no email is ever sent from this file directly — everything
// routes through the existing admin API, which is the only place
// authorization and the real Brevo dispatch happen.
function setupAdminOutreachContactFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-outreach-contact-filter-form]");
    if (!form) return;
    event.preventDefault();

    const params = new URLSearchParams();
    ["search", "organisationType", "province", "source", "tag", "leadStatus", "followUpState", "replied"].forEach((name) => {
      const value = form.querySelector(`[name="${name}"]`)?.value.trim();
      if (value) params.set(name, value);
    });
    // Milestone 199: "status" (email eligibility) is deliberately
    // ALWAYS set, even when empty — unlike every filter above, its
    // absence from the URL means "default to Active" (see
    // adminOutreachContacts.js), not "no filter." Explicitly writing
    // status= when the admin picks "All email eligibility" is the only
    // way that choice survives the resulting page load instead of
    // silently snapping back to Active.
    const statusValue = form.querySelector('[name="status"]')?.value ?? "";
    params.set("status", statusValue);
    params.set("page", "1");
    navigateTo(`/admin/outreach/contacts?${params.toString()}`);
  });
}

function setupAdminOutreachSuppressionFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-outreach-suppression-filter-form]");
    if (!form) return;
    event.preventDefault();

    const status = form.querySelector('[name="status"]')?.value || "";
    navigateTo(status ? `/admin/outreach/suppressed?status=${encodeURIComponent(status)}` : "/admin/outreach/suppressed");
  });
}

function readAdminOutreachContactFormValues(form) {
  const tagsRaw = form.querySelector("#outreachContactTags")?.value || "";
  return {
    organisationName: form.querySelector("#outreachContactOrganisationName")?.value.trim() || null,
    contactName: form.querySelector("#outreachContactName")?.value.trim() || null,
    email: form.querySelector("#outreachContactEmail")?.value.trim() || "",
    phone: form.querySelector("#outreachContactPhone")?.value.trim() || null,
    organisationType: form.querySelector("#outreachContactType")?.value.trim() || null,
    province: form.querySelector("#outreachContactProvince")?.value.trim() || null,
    city: form.querySelector("#outreachContactCity")?.value.trim() || null,
    website: form.querySelector("#outreachContactWebsite")?.value.trim() || null,
    source: form.querySelector("#outreachContactSource")?.value.trim() || null,
    sourceUrl: form.querySelector("#outreachContactSourceUrl")?.value.trim() || null,
    notes: form.querySelector("#outreachContactNotes")?.value.trim() || null,
    tags: tagsRaw
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean),
    // Milestone 199: CRM fields. leadStatus always has a real selected
    // value (the <select> has no blank option), contactRole/buyerEmail/
    // nextFollowUpAt follow the same "empty means null" convention as
    // every optional field above.
    leadStatus: form.querySelector("#outreachContactLeadStatus")?.value || undefined,
    contactRole: form.querySelector("#outreachContactRole")?.value.trim() || null,
    buyerEmail: form.querySelector("#outreachContactBuyerEmail")?.value.trim() || null,
    nextFollowUpAt: form.querySelector("#outreachContactNextFollowUp")?.value || null,
  };
}

function setupAdminOutreachContactForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-outreach-contact-form]");
    if (form) {
      event.preventDefault();
      handleAdminOutreachContactFormSubmit(form);
      return;
    }

    // Milestone 199: the contact detail page's two quick-action forms
    // — each PATCHes exactly one CRM field via the same
    // updateAdminOutreachContact() the full edit form uses. Neither
    // ever sends an email; both just rerender the current route on
    // success, same as any other admin edit.
    const leadStatusForm = event.target.closest("[data-admin-outreach-quick-leadstatus-form]");
    if (leadStatusForm) {
      event.preventDefault();
      handleAdminOutreachQuickUpdate(leadStatusForm, { leadStatus: leadStatusForm.querySelector("#quickLeadStatus")?.value });
      return;
    }

    const followUpForm = event.target.closest("[data-admin-outreach-quick-followup-form]");
    if (followUpForm) {
      event.preventDefault();
      handleAdminOutreachQuickUpdate(followUpForm, { nextFollowUpAt: followUpForm.querySelector("#quickNextFollowUp")?.value || null });
      return;
    }
  });
}

// Milestone 201: CRM sales workflow and quotation handlers. Every action is
// an explicit submit or click. None of them changes email eligibility, and
// none sends an email unless the admin confirmed it in the browser first.
let recordAdminOutreachActivity, setAdminOutreachFollowUp, completeAdminOutreachFollowUp, recordAdminOutreachCatalogueSent;
let linkAdminOutreachOrder, markAdminOutreachCustomer, markAdminOutreachRepeatCustomer;
let createAdminQuotation, updateAdminQuotation, duplicateAdminQuotation, sendAdminQuotation, transitionAdminQuotation, reconcileAdminQuotation;

function crmFormPayload(form) {
  const payload = {};
  for (const [key, value] of new FormData(form).entries()) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed === "") continue;
    payload[key] = key === "occurredAt" ? new Date(trimmed).toISOString() : trimmed;
  }
  return payload;
}

function crmErrorMessage(error) {
  if (error instanceof ApiError && [400, 403, 404, 409, 500, 502, 503].includes(error.status)) {
    return error.message;
  }
  if (error instanceof ApiUnavailableError) {
    return "We could not connect to the admin system right now. Please try again shortly.";
  }
  return "Something went wrong. Please try again shortly.";
}

async function runCrmAction({ bannerSelector, button, action, successMessage }) {
  const banner = bannerSelector ? document.querySelector(bannerSelector) : null;
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
  if (button) button.disabled = true;

  try {
    await action();
    setPendingAdminMessage(successMessage);
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = crmErrorMessage(error);
      banner.hidden = false;
    }
  } finally {
    if (button) button.disabled = false;
  }
}

const CONTACT_BANNER = "[data-admin-outreach-quick-action-banner]";
const QUOTE_FORM_BANNER = "[data-admin-quotation-form-banner]";
const QUOTE_ACTION_BANNER = "[data-admin-quotation-action-banner]";

function setupAdminCrmWorkflow() {
  document.addEventListener("submit", (event) => {
    const crmForm = event.target.closest?.("[data-admin-crm-form]");
    if (crmForm) {
      event.preventDefault();
      const contactId = crmForm.dataset.contactId;
      const submitButton = crmForm.querySelector('button[type="submit"]');
      const payload = crmFormPayload(crmForm);

      if (crmForm.dataset.crmAction === "activity") {
        payload.type = crmForm.dataset.activityType;
        runCrmAction({
          bannerSelector: CONTACT_BANNER,
          button: submitButton,
          action: () => recordAdminOutreachActivity(contactId, payload),
          successMessage: "Saved. The lead status has not changed.",
        });
      } else if (crmForm.dataset.crmAction === "catalogue") {
        runCrmAction({
          bannerSelector: CONTACT_BANNER,
          button: submitButton,
          action: () => recordAdminOutreachCatalogueSent(contactId, payload),
          successMessage: "Catalogue send recorded. The lead status has not changed.",
        });
      } else if (crmForm.dataset.crmAction === "follow-up") {
        runCrmAction({
          bannerSelector: CONTACT_BANNER,
          button: submitButton,
          action: () => setAdminOutreachFollowUp(contactId, payload),
          successMessage: "Follow-up saved.",
        });
      } else if (crmForm.dataset.crmAction === "complete-follow-up") {
        runCrmAction({
          bannerSelector: CONTACT_BANNER,
          button: submitButton,
          action: () => completeAdminOutreachFollowUp(contactId, payload),
          successMessage: "Follow-up marked completed and recorded in the timeline.",
        });
      }
      return;
    }

    const reconcileForm = event.target.closest?.("[data-admin-quotation-reconcile-form]");
    if (reconcileForm) {
      event.preventDefault();
      const outcome = event.submitter?.value;
      const note = reconcileForm.querySelector('textarea[name="note"]')?.value?.trim() ?? "";
      if (outcome !== "SENT" && outcome !== "NOT_SENT") return;
      const question =
        outcome === "SENT"
          ? "Confirm that the email WAS delivered? This marks the quotation as sent."
          : "Confirm that the email was NOT delivered? This returns the quotation to draft so it can be sent again.";
      if (!window.confirm(question)) return;
      runCrmAction({
        bannerSelector: QUOTE_ACTION_BANNER,
        button: event.submitter,
        action: () => reconcileAdminQuotation(reconcileForm.dataset.quotationId, { outcome, note }),
        successMessage: outcome === "SENT" ? "Quotation marked as sent after your check." : "Quotation returned to draft. You can now send it again.",
      });
      return;
    }

    const quoteForm = event.target.closest?.("[data-admin-quotation-form]");
    if (quoteForm) {
      event.preventDefault();
      const data = new FormData(quoteForm);
      const productIds = data.getAll("line_productId");
      const quantities = data.getAll("line_quantity");
      const prices = data.getAll("line_unitPrice");
      const lines = [];
      productIds.forEach((productId, index) => {
        if (productId) lines.push({ productId, quantity: quantities[index], unitPrice: prices[index] });
      });
      const payload = {
        quotationDate: data.get("quotationDate") || undefined,
        validUntil: data.get("validUntil") || undefined,
        discount: data.get("discount") || "0",
        delivery: data.get("delivery") || "0",
        billingAddress: data.get("billingAddress") || null,
        notes: data.get("notes") || null,
        lines,
      };
      const isEdit = quoteForm.dataset.mode === "edit";
      if (!isEdit) payload.contactId = data.get("contactId");
      const quoteId = quoteForm.dataset.quotationId;
      runCrmAction({
        bannerSelector: QUOTE_FORM_BANNER,
        button: quoteForm.querySelector('button[type="submit"]'),
        action: async () => {
          const response = isEdit ? await updateAdminQuotation(quoteId, payload) : await createAdminQuotation(payload);
          const savedId = response.data.id;
          navigateTo(`/admin/outreach/quotations/${encodeURIComponent(savedId)}`);
        },
        successMessage: isEdit ? "Draft saved. Totals were recalculated." : "Draft created. Totals were calculated on save.",
      });
      return;
    }

    const sendForm = event.target.closest?.("[data-admin-quotation-send-form]");
    if (sendForm) {
      event.preventDefault();
      const quoteId = sendForm.dataset.quotationId;
      const typed = sendForm.querySelector('input[name="confirmRecipientEmail"]')?.value?.trim() ?? "";
      if (!window.confirm(`Email this quotation to ${typed}? This cannot be undone.`)) return;
      runCrmAction({
        bannerSelector: QUOTE_ACTION_BANNER,
        button: sendForm.querySelector('button[type="submit"]'),
        action: () => sendAdminQuotation(quoteId, typed),
        successMessage: "Quotation emailed. It is now marked as sent.",
      });
    }
  });

  document.addEventListener("click", (event) => {
    const clearButton = event.target.closest?.('[data-crm-action="clear-follow-up"]');
    if (clearButton) {
      event.preventDefault();
      const contactId = clearButton.closest("[data-admin-crm-form]")?.dataset.contactId;
      runCrmAction({
        bannerSelector: CONTACT_BANNER,
        button: clearButton,
        action: () => setAdminOutreachFollowUp(contactId, { nextFollowUpAt: null, nextAction: null }),
        successMessage: "Follow-up cleared.",
      });
      return;
    }

    const orderButton = event.target.closest?.("[data-crm-order-action]");
    if (orderButton) {
      event.preventDefault();
      const contactId = document.querySelector("[data-crm-quick-actions]")?.dataset.contactId;
      const orderId = orderButton.dataset.orderId;
      const kind = orderButton.dataset.crmOrderAction;
      if (kind === "link") {
        runCrmAction({ bannerSelector: CONTACT_BANNER, button: orderButton, action: () => linkAdminOutreachOrder(contactId, orderId), successMessage: "Order linked to this contact. The lead status has not changed." });
      } else if (kind === "mark-customer") {
        if (!window.confirm("Mark this contact as a customer from this order? The lead status will change to Customer.")) return;
        runCrmAction({ bannerSelector: CONTACT_BANNER, button: orderButton, action: () => markAdminOutreachCustomer(contactId, orderId), successMessage: "Contact marked as customer." });
      } else if (kind === "mark-repeat") {
        if (!window.confirm("Mark this contact as a repeat customer? The lead status will change to Repeat Customer.")) return;
        runCrmAction({ bannerSelector: CONTACT_BANNER, button: orderButton, action: () => markAdminOutreachRepeatCustomer(contactId), successMessage: "Contact marked as repeat customer." });
      }
      return;
    }

    const quoteButton = event.target.closest?.("[data-quote-action]");
    if (quoteButton) {
      event.preventDefault();
      const quoteId = quoteButton.dataset.quoteId;
      const action = quoteButton.dataset.quoteAction;
      if (action === "duplicate") {
        runCrmAction({
          bannerSelector: QUOTE_ACTION_BANNER,
          button: quoteButton,
          action: async () => {
            const response = await duplicateAdminQuotation(quoteId);
            navigateTo(`/admin/outreach/quotations/${encodeURIComponent(response.data.id)}/edit`);
          },
          successMessage: "New draft created from this quotation.",
        });
        return;
      }
      const confirmations = {
        accept: "Mark this quotation as accepted? This does not make the contact a customer. Record an order first for that.",
        decline: "Mark this quotation as declined?",
        expire: "Mark this quotation as expired?",
        cancel: "Cancel this quotation? It will stay in the record, marked as cancelled.",
      };
      if (!window.confirm(confirmations[action])) return;
      const labels = { accept: "Quotation marked accepted.", decline: "Quotation marked declined.", expire: "Quotation marked expired.", cancel: "Quotation cancelled." };
      runCrmAction({ bannerSelector: QUOTE_ACTION_BANNER, button: quoteButton, action: () => transitionAdminQuotation(quoteId, action), successMessage: labels[action] });
    }
  });
}

// Milestone 202: individual follow-up composer handlers. Nothing here sends on
// render, template change or preview. Only the explicit Send and reconcile
// submits reach the server, and each one asks for confirmation first.
let previewAdminFollowUp, sendAdminFollowUp, reconcileAdminFollowUp;

function followUpPayloadFrom(form) {
  const data = new FormData(form);
  return {
    templateKey: data.get("templateKey") || undefined,
    subject: (data.get("subject") || "").toString(),
    body: (data.get("body") || "").toString(),
  };
}

function renderFollowUpPreview(container, preview) {
  container.textContent = "";
  container.hidden = false;
  const lines = [
    ["To", preview.recipientEmail],
    ["Subject", preview.subject],
  ];
  for (const [label, value] of lines) {
    const row = document.createElement("p");
    const strong = document.createElement("strong");
    strong.textContent = `${label}: `;
    row.appendChild(strong);
    row.appendChild(document.createTextNode(value));
    container.appendChild(row);
  }
  const pre = document.createElement("pre");
  pre.className = "admin-followup-preview";
  pre.textContent = preview.fullBody;
  container.appendChild(pre);
  for (const reason of [...preview.blockedReasons, ...preview.violations]) {
    const warning = document.createElement("p");
    warning.className = "form-banner form-banner--error";
    warning.textContent = reason;
    container.appendChild(warning);
  }
}

async function runFollowUpPreview(form, container) {
  const contactId = form.dataset.contactId;
  const preview = (await previewAdminFollowUp(contactId, followUpPayloadFrom(form))).data;
  renderFollowUpPreview(container, preview);
  return preview;
}

function setupAdminFollowUpWorkflow() {
  document.addEventListener("change", (event) => {
    const select = event.target.closest?.("[data-admin-followup-template-select]");
    if (!select) return;
    const form = select.closest("[data-admin-followup-send-form]");
    if (!form) return;
    const contactId = select.dataset.contactId;
    previewAdminFollowUp(contactId, { templateKey: select.value })
      .then((response) => {
        form.querySelector('input[name="subject"]').value = response.data.subject;
        form.querySelector('textarea[name="body"]').value = response.data.bodyText;
      })
      .catch(() => {
        const banner = document.querySelector("[data-admin-followup-banner]");
        if (banner) {
          banner.textContent = "The template could not be loaded. Your message has not changed.";
          banner.hidden = false;
        }
      });
  });

  document.addEventListener("click", (event) => {
    const previewButton = event.target.closest?.('[data-admin-followup-action="preview"]');
    if (!previewButton) return;
    event.preventDefault();
    const form = previewButton.closest("form");
    const container = document.querySelector("[data-admin-followup-preview]");
    if (!form || !container) return;
    runFollowUpPreview(form, container).catch((error) => {
      const banner = document.querySelector("[data-admin-followup-banner]");
      if (banner) {
        banner.textContent = crmErrorMessage(error);
        banner.hidden = false;
      }
    });
  });

  document.addEventListener("submit", (event) => {
    const sendForm = event.target.closest?.("[data-admin-followup-send-form]");
    if (sendForm) {
      event.preventDefault();
      const contactId = sendForm.dataset.contactId;
      const typed = sendForm.querySelector('input[name="confirmRecipientEmail"]')?.value?.trim() ?? "";
      if (!window.confirm(`Send this follow-up email to ${typed}? This cannot be undone.`)) return;
      const submitButton = sendForm.querySelector('button[type="submit"]');
      const banner = document.querySelector("[data-admin-followup-banner]");
      if (banner) {
        banner.hidden = true;
        banner.textContent = "";
      }
      if (submitButton) submitButton.disabled = true;
      const payload = {
        ...followUpPayloadFrom(sendForm),
        confirmRecipientEmail: typed,
        idempotencyKey: sendForm.dataset.idempotencyKey,
      };
      sendAdminFollowUp(contactId, payload)
        .then((response) => {
          setPendingAdminMessage(response.message || "Follow-up email accepted by the provider and recorded.");
          navigateTo(`/admin/outreach/contacts/${encodeURIComponent(contactId)}`);
        })
        .catch((error) => {
          if (isUnauthenticated(error)) {
            redirectToAdminLogin();
            return;
          }
          if (banner) {
            banner.textContent = crmErrorMessage(error);
            banner.hidden = false;
          }
          // Every settled attempt gets a fresh key, so a deliberate new send is never a replay.
          sendForm.dataset.idempotencyKey = crypto.randomUUID();
        })
        .finally(() => {
          if (submitButton) submitButton.disabled = false;
        });
      return;
    }

    const reconcileForm = event.target.closest?.("[data-admin-followup-reconcile-form]");
    if (reconcileForm) {
      event.preventDefault();
      const outcome = event.submitter?.value;
      if (outcome !== "SENT" && outcome !== "NOT_SENT") return;
      const note = reconcileForm.querySelector('textarea[name="note"]')?.value?.trim() ?? "";
      const question =
        outcome === "SENT"
          ? "Confirm that the email WAS delivered? This records the follow-up in the timeline."
          : "Confirm that the email was NOT delivered? This releases the contact so a new follow-up can be prepared.";
      if (!window.confirm(question)) return;
      runCrmAction({
        bannerSelector: "[data-admin-followup-banner]",
        button: event.submitter,
        action: () => reconcileAdminFollowUp(reconcileForm.dataset.contactId, reconcileForm.dataset.attemptId, { outcome, note }),
        successMessage: outcome === "SENT" ? "Recorded as sent after your check." : "Released. You can prepare a new follow-up.",
      });
    }
  });
}

async function handleAdminOutreachQuickUpdate(form, payload) {
  const contactId = form.dataset.contactId;
  const banner = document.querySelector("[data-admin-outreach-quick-action-banner]");
  const submitButton = form.querySelector('button[type="submit"]');
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
  if (submitButton) submitButton.disabled = true;

  try {
    await updateAdminOutreachContact(contactId, payload);
    setPendingAdminMessage("Contact updated successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

async function handleAdminOutreachContactFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-outreach-contact-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminOutreachContactFormValues(form);
  if (!values.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) {
    if (banner) {
      banner.textContent = "Enter a valid email address.";
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const response = await createAdminOutreachContact(values);
      setPendingAdminMessage(`Contact "${response.data.organisationName || response.data.email}" created successfully.`);
      navigateTo(`/admin/outreach/contacts/${encodeURIComponent(response.data.id)}/edit`);
    } else {
      const contactId = form.dataset.contactId;
      await updateAdminOutreachContact(contactId, values);

      const statusSelect = form.querySelector("#outreachContactStatus");
      const originalStatus = form.dataset.originalStatus;
      if (statusSelect && statusSelect.value !== originalStatus) {
        const reason = form.querySelector("#outreachContactSuppressedReason")?.value.trim() || undefined;
        await setAdminOutreachContactStatus(contactId, statusSelect.value, reason);
      }

      setPendingAdminMessage("Contact updated successfully.");
      rerenderCurrentRoute();
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiError && error.status === 404) {
      message = "Contact not found.";
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 198, Part 6: bulk import — preview then commit are always
// two separate clicks/calls. lastOutreachImportPayload holds whatever
// was actually previewed, so "Import Valid Contacts" commits the exact
// same rows the admin just reviewed, never a re-read of a possibly-
// changed textarea/file input.
let lastOutreachImportPayload = null;

function setupAdminOutreachImport() {
  document.addEventListener("click", (event) => {
    if (event.target.closest('[data-action="outreach-import-preview"]')) {
      handleOutreachImportPreview();
    } else if (event.target.closest('[data-action="outreach-import-commit"]')) {
      handleOutreachImportCommit();
    }
  });
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.readAsText(file);
  });
}

async function handleOutreachImportPreview() {
  const banner = document.querySelector("[data-admin-outreach-import-banner]");
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const fileInput = document.getElementById("outreachImportCsvFile");
  const pastedText = document.getElementById("outreachImportPastedText")?.value.trim() || "";
  const file = fileInput?.files?.[0];

  if (!file && !pastedText) {
    if (banner) {
      banner.textContent = "Choose a CSV file or paste some contacts first.";
      banner.hidden = false;
    }
    return;
  }

  try {
    const payload = file ? { csvText: await readFileAsText(file) } : { pastedText };
    const response = await previewAdminOutreachImport(payload);
    lastOutreachImportPayload = payload;

    const section = document.querySelector("[data-admin-outreach-import-preview-section]");
    const summaryEl = document.querySelector("[data-admin-outreach-import-summary]");
    const rowsEl = document.querySelector("[data-admin-outreach-import-preview-rows]");
    if (section) section.hidden = false;
    if (summaryEl) {
      const { counts } = response.data;
      summaryEl.innerHTML = renderImportPreviewSummary({
        valid: counts.valid,
        duplicateInDb: counts.duplicateInDb,
        duplicateInUpload: counts.duplicateInUpload,
        invalidEmail: counts.invalidEmail,
        suppressed: counts.suppressed,
      });
    }
    if (rowsEl) rowsEl.innerHTML = renderImportPreviewRows(response.data.rows);
  } catch (error) {
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Could not preview this import. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

async function handleOutreachImportCommit() {
  const banner = document.querySelector("[data-admin-outreach-import-banner]");
  if (!lastOutreachImportPayload) {
    if (banner) {
      banner.textContent = "Preview the import first.";
      banner.hidden = false;
    }
    return;
  }

  try {
    const response = await commitAdminOutreachImport(lastOutreachImportPayload);
    lastOutreachImportPayload = null;
    setPendingAdminMessage(`Imported ${response.data.created} contact(s). Skipped ${response.data.skipped} (duplicate, invalid or suppressed).`);
    navigateTo("/admin/outreach/contacts");
  } catch (error) {
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Could not complete this import. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// Milestone 198, Part 7/8: reads the audience-filter checkboxes shared
// by the campaign form's "Preview Audience Size"/"Build Recipient List"
// actions — same shape for both, since a preview must always reflect
// exactly what a build would actually snapshot.
function readOutreachAudienceFilter(form) {
  function checkedValues(name) {
    return Array.from(form.querySelectorAll(`input[name="${name}"]:checked`)).map((input) => input.value);
  }
  return {
    organisationTypes: checkedValues("outreachAudienceOrganisationTypes"),
    provinces: checkedValues("outreachAudienceProvinces"),
    sources: checkedValues("outreachAudienceSources"),
    tags: checkedValues("outreachAudienceTags"),
    leadStatuses: checkedValues("outreachAudienceLeadStatuses"),
  };
}

function setupAdminOutreachCampaignForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-outreach-campaign-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminOutreachCampaignFormSubmit(form);
  });

  document.addEventListener("click", (event) => {
    const previewButton = event.target.closest('[data-action="outreach-preview-audience"]');
    if (previewButton) {
      handleOutreachPreviewAudience(previewButton.closest("[data-admin-outreach-campaign-form]"));
      return;
    }
    const buildButton = event.target.closest('[data-action="outreach-build-recipients"]');
    if (buildButton) {
      handleOutreachBuildRecipients(buildButton.closest("[data-admin-outreach-campaign-form]"), buildButton.dataset.campaignId);
    }
  });
}

async function handleOutreachPreviewAudience(form) {
  if (!form) return;
  const target = form.querySelector("[data-admin-outreach-audience-preview]");
  if (target) target.textContent = "Checking...";

  try {
    const response = await previewAdminOutreachAudience(readOutreachAudienceFilter(form));
    if (target) target.textContent = `${response.data.count} active contact${response.data.count === 1 ? "" : "s"} match this audience.`;
  } catch (error) {
    if (target) target.textContent = error instanceof ApiError ? error.message : "Could not calculate audience size.";
  }
}

async function handleOutreachBuildRecipients(form, campaignId) {
  if (!form || !campaignId) return;
  const filter = readOutreachAudienceFilter(form);
  const confirmed = window.confirm("Build the recipient list from the current audience selection?\nThis snapshots the matching active contacts now — adding contacts later will not add them to this campaign.");
  if (!confirmed) return;

  const banner = form.querySelector("[data-admin-outreach-campaign-form-banner]");
  try {
    const response = await buildAdminOutreachCampaignRecipients(campaignId, filter);
    setPendingAdminMessage(`Recipient list built: ${response.data.total} contact(s).`);
    navigateTo(`/admin/outreach/campaigns/${encodeURIComponent(campaignId)}`);
  } catch (error) {
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Could not build the recipient list. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

async function handleAdminOutreachCampaignFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-outreach-campaign-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = {
    name: form.querySelector("#outreachCampaignName")?.value.trim() || "",
    subject: form.querySelector("#outreachCampaignSubject")?.value.trim() || "",
    body: form.querySelector("#outreachCampaignBody")?.value || "",
  };
  if (!values.name || !values.subject || !values.body.trim()) {
    if (banner) {
      banner.textContent = "Campaign name, subject and body are all required.";
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const response = await createAdminOutreachCampaign(values);
      setPendingAdminMessage(`Campaign "${response.data.name}" created as a draft.`);
      navigateTo(`/admin/outreach/campaigns/${encodeURIComponent(response.data.id)}/edit`);
    } else {
      const campaignId = form.dataset.campaignId;
      await updateAdminOutreachCampaign(campaignId, values);
      setPendingAdminMessage("Campaign updated successfully.");
      rerenderCurrentRoute();
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 198, Part 14/15/19/20: the campaign detail page's own
// sending controls — every real bulk action (send batch/retry/cancel)
// requires an explicit window.confirm() first, the same "never an
// accidental single click" discipline used for every other destructive/
// high-consequence admin action in this codebase (e.g. removing a
// variant, paying out commissions).
function setupAdminOutreachCampaignDetailActions() {
  document.addEventListener("click", (event) => {
    const sendButton = event.target.closest('[data-action="outreach-send-batch"]');
    if (sendButton) {
      handleOutreachSendBatch(sendButton);
      return;
    }
    const retryButton = event.target.closest('[data-action="outreach-retry-failed"]');
    if (retryButton) {
      handleOutreachRetryFailed(retryButton);
      return;
    }
    const cancelButton = event.target.closest('[data-action="outreach-cancel-campaign"]');
    if (cancelButton) {
      handleOutreachCancelCampaign(cancelButton);
    }
  });

  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-outreach-test-send-form]");
    if (!form) return;
    event.preventDefault();
    handleOutreachSendTest(form);
  });
}

async function handleOutreachSendBatch(button) {
  const campaignId = button.dataset.campaignId;
  const confirmed = window.confirm(`${button.textContent.trim()}?\nThis sends real email to real organisations right now.`);
  if (!confirmed) return;

  const banner = document.querySelector("[data-admin-outreach-send-banner]");
  button.disabled = true;
  try {
    const result = await sendAdminOutreachCampaignBatch(campaignId);
    setPendingAdminMessage(`Batch sent: ${result.data.sent} sent, ${result.data.failed} failed, ${result.data.suppressed} suppressed.`);
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong sending this batch. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

async function handleOutreachRetryFailed(button) {
  const campaignId = button.dataset.campaignId;
  const confirmed = window.confirm("Retry every failed recipient?\nSuccessfully-sent recipients are never re-sent.");
  if (!confirmed) return;

  const banner = document.querySelector("[data-admin-outreach-send-banner]");
  button.disabled = true;
  try {
    const result = await retryAdminOutreachCampaignFailed(campaignId);
    setPendingAdminMessage(`${result.data.requeued} recipient(s) re-queued for sending.`);
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

async function handleOutreachCancelCampaign(button) {
  const campaignId = button.dataset.campaignId;
  const confirmed = window.confirm("Cancel this campaign?\nAny recipient still Pending will not be sent to.");
  if (!confirmed) return;

  const banner = document.querySelector("[data-admin-outreach-send-banner]");
  button.disabled = true;
  try {
    await cancelAdminOutreachCampaign(campaignId);
    setPendingAdminMessage("Campaign cancelled.");
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

async function handleOutreachSendTest(form) {
  const campaignId = form.dataset.campaignId;
  const testEmailAddress = form.querySelector("#outreachTestEmailAddress")?.value.trim() || "";
  const banner = form.querySelector("[data-admin-outreach-test-send-banner]");
  const successEl = form.querySelector("[data-admin-outreach-test-send-success]");
  if (banner) banner.hidden = true;
  if (successEl) successEl.hidden = true;

  if (!testEmailAddress || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmailAddress)) {
    if (banner) {
      banner.textContent = "Enter a valid test email address.";
      banner.hidden = false;
    }
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;
  try {
    await sendAdminOutreachCampaignTest(campaignId, testEmailAddress);
    if (successEl) {
      successEl.textContent = `Test sent to ${testEmailAddress}.`;
      successEl.hidden = false;
    }
  } catch (error) {
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Could not send the test email. Please try again shortly.";
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 198.1: multi-select bulk campaign sending. A checkbox only
// ever exists in the DOM for a campaign the page already decided is
// eligible (adminOutreachCampaigns.js's own isCampaignEligibleForBulkSend())
// — "Select All" therefore never needs its own eligibility check, it
// just checks every checkbox that's actually present. The real
// eligibility gate that matters is server-side (bulkStartCampaigns()
// re-derives everything fresh) — this is only ever a convenience layer
// on top of that, never a security boundary.
function getOutreachSelectedCampaignIds() {
  return Array.from(document.querySelectorAll("[data-outreach-campaign-checkbox]:checked")).map((el) => el.value);
}

function updateOutreachBulkBar() {
  const bar = document.querySelector("[data-admin-outreach-bulk-bar]");
  if (!bar) return;
  const selected = getOutreachSelectedCampaignIds();
  const summary = bar.querySelector("[data-admin-outreach-bulk-summary]");
  bar.hidden = selected.length === 0;
  if (summary) summary.textContent = `${selected.length} campaign${selected.length === 1 ? "" : "s"} selected`;
}

function setupAdminOutreachBulkSend() {
  document.addEventListener("change", (event) => {
    if (event.target.matches("[data-outreach-campaign-checkbox]")) {
      updateOutreachBulkBar();
      return;
    }
    if (event.target.matches("[data-outreach-select-all-ready]")) {
      const checked = event.target.checked;
      document.querySelectorAll("[data-outreach-campaign-checkbox]").forEach((checkbox) => {
        checkbox.checked = checked;
      });
      updateOutreachBulkBar();
    }
  });

  document.addEventListener("click", (event) => {
    if (event.target.closest('[data-action="outreach-clear-selection"]')) {
      document.querySelectorAll("[data-outreach-campaign-checkbox]").forEach((checkbox) => {
        checkbox.checked = false;
      });
      const selectAll = document.querySelector("[data-outreach-select-all-ready]");
      if (selectAll) selectAll.checked = false;
      updateOutreachBulkBar();
      return;
    }
    if (event.target.closest('[data-action="outreach-preview-bulk-send"]')) {
      handleOutreachPreviewBulkSend();
      return;
    }
    if (event.target.closest('[data-action="outreach-cancel-bulk-confirm"]')) {
      const confirmSection = document.querySelector("[data-admin-outreach-bulk-confirm-section]");
      if (confirmSection) confirmSection.hidden = true;
      updateOutreachBulkBar();
      return;
    }
    const startButton = event.target.closest('[data-action="outreach-start-bulk-send"]');
    if (startButton) {
      handleOutreachStartBulkSend(startButton);
      return;
    }
    const continueButton = event.target.closest('[data-action="outreach-continue-bulk-send"]');
    if (continueButton) {
      handleOutreachStartBulkSend(continueButton);
    }
  });
}

// Milestone 198.1, Part 3/4: never sends anything — this only ever
// calls the read-only bulk-preview endpoint and renders what it
// returns. The real send is a separate action (handleOutreachStartBulkSend
// below), only reachable from the button this function itself renders.
async function handleOutreachPreviewBulkSend() {
  const selected = getOutreachSelectedCampaignIds();
  if (selected.length === 0) return;

  const confirmSection = document.querySelector("[data-admin-outreach-bulk-confirm-section]");
  const bar = document.querySelector("[data-admin-outreach-bulk-bar]");
  const banner = document.querySelector("[data-admin-outreach-bulk-banner]");
  if (banner) banner.hidden = true;

  try {
    const response = await previewBulkOutreachSend(selected);
    const preview = response.data;

    const summaryEl = document.querySelector("[data-admin-outreach-bulk-confirm-summary]");
    if (summaryEl) {
      const totalSuppressed = preview.campaigns.reduce((sum, c) => sum + (c.recipientCounts?.suppressed || 0), 0);
      const totalInvalid = preview.campaigns.reduce((sum, c) => sum + (c.recipientCounts?.invalid || 0), 0);
      const statCard = (label, value) => `<div class="admin-card"><p class="admin-card__label">${label}</p><p class="admin-card__value">${value}</p></div>`;
      summaryEl.innerHTML = [
        statCard("Campaigns Selected", preview.eligibleCampaigns),
        statCard("Unique Eligible Recipients", preview.uniqueEligibleRecipients),
        statCard("Suppressed", totalSuppressed),
        statCard("Invalid", totalInvalid),
      ].join("");
    }

    const duplicatesEl = document.querySelector("[data-admin-outreach-bulk-duplicates]");
    if (duplicatesEl) {
      duplicatesEl.innerHTML =
        preview.crossCampaignDuplicates.length > 0
          ? `<div class="form-banner form-banner--error">
              ${preview.crossCampaignDuplicates.length} contact(s) appear in more than one selected campaign — each will only be emailed once:
              <ul>${preview.crossCampaignDuplicates.map((d) => `<li>${escapeHtml(d.email)} (${escapeHtml(d.organisationName || "no organisation name")}) in: ${d.campaignNames.map((n) => escapeHtml(n)).join(", ")}</li>`).join("")}</ul>
            </div>`
          : "";
    }

    const rowsEl = document.querySelector("[data-admin-outreach-bulk-confirm-rows]");
    if (rowsEl) {
      rowsEl.innerHTML = preview.campaigns
        .map(
          (c) => `
        <tr>
          <td>${escapeHtml(c.name)}</td>
          <td>${c.eligible ? "Eligible" : `Skipped — ${escapeHtml(c.ineligibleReason || "not eligible")}`}</td>
          <td>${c.eligible ? c.recipientCounts.pending : 0}</td>
        </tr>
      `
        )
        .join("");
    }

    const statementEl = document.querySelector("[data-admin-outreach-bulk-confirm-statement]");
    if (statementEl) {
      statementEl.textContent = `You are about to start ${preview.eligibleCampaigns} campaign${preview.eligibleCampaigns === 1 ? "" : "s"} to ${preview.uniqueEligibleRecipients} eligible recipient${preview.uniqueEligibleRecipients === 1 ? "" : "s"}.`;
    }

    const startButton = document.querySelector('[data-action="outreach-start-bulk-send"]');
    if (startButton) {
      startButton.dataset.campaignIds = JSON.stringify(preview.campaigns.filter((c) => c.eligible).map((c) => c.id));
      startButton.textContent = `START ${preview.eligibleCampaigns} CAMPAIGN${preview.eligibleCampaigns === 1 ? "" : "S"}`;
      startButton.disabled = preview.eligibleCampaigns === 0;
    }

    if (bar) bar.hidden = true;
    if (confirmSection) confirmSection.hidden = false;
  } catch (error) {
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Could not calculate the bulk send preview. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// Milestone 198.1, Part 4/13: the owner's own explicit click, gated by
// a native confirm() too (the same "deliberate friction before a real
// send" discipline every other real-send action on this page already
// uses — send-test/send-batch/retry/cancel). The server independently
// re-derives eligibility from scratch regardless of what this button's
// own data-campaign-ids attribute claims (Part 13's own "do not trust
// the browser's selection" requirement) — this is convenience, not the
// actual safety boundary.
async function handleOutreachStartBulkSend(button) {
  let campaignIds = [];
  try {
    campaignIds = JSON.parse(button.dataset.campaignIds || "[]");
  } catch {
    campaignIds = [];
  }
  if (campaignIds.length === 0) return;

  const confirmed = window.confirm(`Send the selected campaigns now?\nThis sends real email to real organisations right now and cannot be undone.`);
  if (!confirmed) return;

  const banner = document.querySelector("[data-admin-outreach-bulk-banner]");
  if (banner) banner.hidden = true;
  button.disabled = true;

  try {
    const response = await bulkStartAdminOutreachCampaigns(campaignIds);
    const result = response.data;
    renderOutreachBulkProgress(result, campaignIds);
  } catch (error) {
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong starting these campaigns. Please try again shortly.";
      banner.hidden = false;
    }
  } finally {
    button.disabled = false;
  }
}

// Part 8: uses only real, already-known recipient statuses from the
// bulk-start response — never a fabricated "Delivered", only ever
// "Sent" (what this system genuinely knows, see outreachSending.
// service.ts's own comment on why no delivery-confirmation claim is
// ever made).
function renderOutreachBulkProgress(result, requestedCampaignIds) {
  const confirmSection = document.querySelector("[data-admin-outreach-bulk-confirm-section]");
  const progressSection = document.querySelector("[data-admin-outreach-bulk-progress-section]");
  if (confirmSection) confirmSection.hidden = true;
  if (!progressSection) return;
  progressSection.hidden = false;

  const rowsEl = progressSection.querySelector("[data-admin-outreach-bulk-progress-rows]");
  if (rowsEl) {
    const rows = result.campaignsProcessed
      .map((c) => `<tr><td>${escapeHtml(c.campaignName)}</td><td>${c.recipientCounts.sent}/${c.recipientCounts.total}</td><td>${c.recipientCounts.pending}</td><td>${c.recipientCounts.failed}</td></tr>`)
      .concat(result.campaignsSkippedIneligible.map((c) => `<tr><td>${escapeHtml(c.name)}</td><td colspan="3">Skipped — ${escapeHtml(c.reason)}</td></tr>`))
      .concat(result.campaignsErrored.map((c) => `<tr><td>${escapeHtml(c.name)}</td><td colspan="3">Error — ${escapeHtml(c.error)}</td></tr>`));
    rowsEl.innerHTML = rows.join("");
  }

  const overallEl = progressSection.querySelector("[data-admin-outreach-bulk-progress-overall]");
  if (overallEl) {
    const totalSentAllTime = result.campaignsProcessed.reduce((sum, c) => sum + c.recipientCounts.sent, 0);
    const totalAcrossCampaigns = result.campaignsProcessed.reduce((sum, c) => sum + c.recipientCounts.total, 0);
    let text = `${totalSentAllTime} / ${totalAcrossCampaigns} sent across ${result.campaignsProcessed.length} campaign${result.campaignsProcessed.length === 1 ? "" : "s"}.`;
    if (result.stoppedEarly) {
      text += " More recipients remain — click Continue to keep sending.";
    }
    overallEl.textContent = text;
  }

  const continueButton = progressSection.querySelector('[data-action="outreach-continue-bulk-send"]');
  if (continueButton) {
    continueButton.hidden = !result.stoppedEarly;
    continueButton.dataset.campaignIds = JSON.stringify(requestedCampaignIds);
  }
}

// ---------------------------------------------------------------------------
// Milestone 178, Part C: Affiliate Products — per-product commission
// configuration. Deliberately named/wired apart from the OLD dormant
// AffiliateProduct admin area's own setup* functions above (see
// adminReferralsApi.js's own header comment on the naming collision
// this avoided).
// ---------------------------------------------------------------------------

function setupAdminAffiliateProductSettingFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-affiliate-product-filter-form]");
    if (!form) return;

    event.preventDefault();
    const search = form.querySelector('input[name="search"]')?.value.trim() || "";
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    params.set("page", "1");
    navigateTo(`/admin/referrals/affiliate-products?${params.toString()}`);
  });
}

async function handleAffiliateProductCandidateSearch(button) {
  const container = button.closest("[data-affiliate-product-picker]");
  const input = container?.querySelector("#affiliateProductSearch");
  const resultsEl = container?.querySelector("[data-affiliate-product-search-results]");
  const term = input?.value.trim() || "";
  if (!resultsEl) return;

  if (!term) {
    resultsEl.innerHTML = `<p class="admin-product-form__hint">Type a product name or SKU, then search.</p>`;
    return;
  }

  button.disabled = true;
  try {
    const response = await getAdminProducts({ search: term, limit: 10 });
    resultsEl.innerHTML = renderProductSearchResults(response.data.products);
  } catch (error) {
    resultsEl.innerHTML = `<p class="admin-product-form__hint">${error instanceof ApiError ? error.message : "Something went wrong searching products."}</p>`;
  } finally {
    button.disabled = false;
  }
}

function handleAffiliateProductCandidateSelect(button) {
  const form = button.closest("[data-admin-affiliate-product-form]");
  if (!form) return;

  const productIdField = form.querySelector("#affiliateProductId");
  if (productIdField) productIdField.value = button.dataset.productId;

  const previewEl = form.querySelector("[data-affiliate-product-selected-preview]");
  if (previewEl) {
    previewEl.innerHTML = renderSelectedProductPreview({
      name: button.dataset.productName,
      sku: button.dataset.productSku,
      price: button.dataset.productPrice,
    });
  }

  const resultsEl = form.querySelector("[data-affiliate-product-search-results]");
  if (resultsEl) resultsEl.innerHTML = "";
  const searchInput = form.querySelector("#affiliateProductSearch");
  if (searchInput) searchInput.value = "";

  const errorEl = form.querySelector('[data-error-for="affiliateProductId"]');
  if (errorEl) errorEl.textContent = "";
}

function toggleAffiliateProductCommissionTypeFields(form) {
  const type = form.querySelector("#affiliateProductCommissionType")?.value || "PERCENTAGE";
  const percentField = form.querySelector("[data-affiliate-product-percent-field]");
  const fixedField = form.querySelector("[data-affiliate-product-fixed-field]");
  if (percentField) percentField.hidden = type === "FIXED_AMOUNT";
  if (fixedField) fixedField.hidden = type === "PERCENTAGE";
}

function readAdminAffiliateProductFormValues(form) {
  const commissionType = form.querySelector("#affiliateProductCommissionType")?.value || "PERCENTAGE";
  const percentRaw = form.querySelector("#affiliateProductCommissionPercent")?.value;
  const fixedRaw = form.querySelector("#affiliateProductFixedAmount")?.value;
  const maxRaw = form.querySelector("#affiliateProductMaxCommission")?.value;
  const startsAt = form.querySelector("#affiliateProductStartsAt")?.value || null;
  const endsAt = form.querySelector("#affiliateProductEndsAt")?.value || null;
  const isAffiliateAvailable = form.querySelector("#affiliateProductAvailable")?.checked ?? true;

  return {
    productId: form.querySelector("#affiliateProductId")?.value || null,
    commissionType,
    commissionPercent: commissionType === "PERCENTAGE" && percentRaw ? Number(percentRaw) : null,
    fixedCommissionAmount: commissionType === "FIXED_AMOUNT" && fixedRaw ? Number(fixedRaw) : null,
    maximumCommission: maxRaw ? Number(maxRaw) : null,
    startsAt,
    endsAt,
    isAffiliateAvailable,
  };
}

function validateAdminAffiliateProductForm(values, mode) {
  if (mode === "create" && !values.productId) return "Please search for and select a product first.";
  if (values.commissionType === "FIXED_AMOUNT" && (values.fixedCommissionAmount === null || values.fixedCommissionAmount < 0)) {
    return "A fixed commission amount of 0 or more is required.";
  }
  if (values.commissionType === "PERCENTAGE" && values.commissionPercent !== null && (values.commissionPercent < 0 || values.commissionPercent > 100)) {
    return "Commission % must be between 0 and 100.";
  }
  if (values.maximumCommission !== null && values.maximumCommission < 0) return "Maximum commission cannot be negative.";
  if (values.startsAt && values.endsAt && values.startsAt > values.endsAt) return "The start date must be before the end date.";
  return null;
}

async function handleAdminAffiliateProductFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-affiliate-product-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminAffiliateProductFormValues(form);
  const validationError = validateAdminAffiliateProductForm(values, mode);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const { productId, ...payload } = values;
      await createAdminAffiliateProductSetting(productId, payload);
      setPendingAdminMessage("Product added to the Affiliate Programme.");
    } else {
      const id = form.dataset.affiliateProductId;
      const { productId, ...payload } = values;
      await updateAdminAffiliateProductSetting(id, payload);
      setPendingAdminMessage("Affiliate product updated.");
    }
    navigateTo("/admin/referrals/affiliate-products");
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 404 || error.status === 409)) {
      message = error.message;
    }
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

function setupAdminAffiliateProductSettingForm() {
  document.addEventListener("click", (event) => {
    const searchButton = event.target.closest('[data-action="search-affiliate-product-candidates"]');
    if (searchButton) {
      handleAffiliateProductCandidateSearch(searchButton);
      return;
    }
    const selectButton = event.target.closest('[data-action="select-affiliate-product-candidate"]');
    if (selectButton) {
      handleAffiliateProductCandidateSelect(selectButton);
    }
  });

  document.addEventListener("change", (event) => {
    const select = event.target.closest("#affiliateProductCommissionType");
    if (!select) return;
    const form = select.closest("[data-admin-affiliate-product-form]");
    if (form) toggleAffiliateProductCommissionTypeFields(form);
  });

  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-affiliate-product-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminAffiliateProductFormSubmit(form);
  });
}

function setupAdminAffiliateProductSettingActions() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest('[data-action="remove-affiliate-product"]');
    if (!button) return;
    handleRemoveAffiliateProduct(button);
  });
}

async function handleRemoveAffiliateProduct(button) {
  const productName = button.dataset.productName || "this product";
  const confirmed = window.confirm(`Remove "${productName}" from the Affiliate Programme?\nThis does not affect any historical commission already earned on it.`);
  if (!confirmed) return;

  const id = button.dataset.affiliateProductId;
  const row = button.closest("[data-affiliate-product-row]");
  const banner = document.querySelector("[data-admin-affiliate-product-banner]");
  const rowButtons = row?.querySelectorAll("button") || [];

  rowButtons.forEach((btn) => (btn.disabled = true));
  if (banner) banner.hidden = true;

  try {
    await deleteAdminAffiliateProductSetting(id);
    setPendingAdminMessage("Product removed from the Affiliate Programme.");
    rerenderCurrentRoute();
  } catch (error) {
    rowButtons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// Version 7, Milestone 176: admin affiliate application review actions
// — approve/reject/request-correction (each reuses the existing
// referral-affiliate lifecycle server-side, see
// adminAffiliateApplication.service.ts), reveal the masked identity
// number, and view a document via a fresh signed URL. Every decision
// button lives on the detail page only, so there's no "row" to disable
// buttons within — the whole decision card is disabled instead.
function setupAdminAffiliateApplicationActions() {
  document.addEventListener("click", (event) => {
    const approveButton = event.target.closest('[data-action="approve-affiliate-application"]');
    if (approveButton) {
      handleAdminAffiliateApplicationDecision(approveButton, () => approveAdminAffiliateApplication(approveButton.dataset.applicationId), "approved");
      return;
    }

    const rejectButton = event.target.closest('[data-action="reject-affiliate-application"]');
    if (rejectButton) {
      const reason = document.getElementById("decisionReason")?.value.trim() || "";
      if (!reason) {
        showAdminAffiliateApplicationDecisionError("A reason is required to reject an application.");
        return;
      }
      handleAdminAffiliateApplicationDecision(rejectButton, () => rejectAdminAffiliateApplication(rejectButton.dataset.applicationId, reason), "rejected");
      return;
    }

    const correctionButton = event.target.closest('[data-action="request-affiliate-application-correction"]');
    if (correctionButton) {
      const reason = document.getElementById("decisionReason")?.value.trim() || "";
      const area = document.getElementById("correctionArea")?.value || "OTHER";
      if (!reason) {
        showAdminAffiliateApplicationDecisionError("A reason is required to request a correction.");
        return;
      }
      handleAdminAffiliateApplicationDecision(correctionButton, () => requestAdminAffiliateApplicationCorrection(correctionButton.dataset.applicationId, { reason, area }), "sent back for correction");
      return;
    }

    const revealButton = event.target.closest('[data-action="reveal-identity-number"]');
    if (revealButton) {
      handleRevealAffiliateIdentityNumber(revealButton);
      return;
    }

    const viewDocButton = event.target.closest('[data-action="view-affiliate-document"]');
    if (viewDocButton) {
      handleViewAffiliateDocument(viewDocButton);
    }
  });
}

function showAdminAffiliateApplicationDecisionError(message) {
  const banner = document.querySelector("[data-affiliate-application-decision-banner]");
  if (banner) {
    banner.textContent = message;
    banner.hidden = false;
  }
}

async function handleAdminAffiliateApplicationDecision(button, apiCall, verb) {
  const card = button.closest(".order-confirmation__card");
  const banner = document.querySelector("[data-affiliate-application-decision-banner]");
  const buttons = card?.querySelectorAll("button") || [];

  buttons.forEach((btn) => (btn.disabled = true));
  if (banner) banner.hidden = true;

  try {
    await apiCall();
    setPendingAdminMessage(`Application ${verb}.`);
    rerenderCurrentRoute();
  } catch (error) {
    buttons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

async function handleRevealAffiliateIdentityNumber(button) {
  button.disabled = true;
  try {
    const response = await revealAdminAffiliateApplicationIdentityNumber(button.dataset.applicationId);
    const valueEl = document.querySelector("[data-identity-number-value]");
    if (valueEl) valueEl.textContent = response.data.identityNumber || "N/A";
    button.remove();
  } catch (error) {
    button.disabled = false;
    window.alert(error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.");
  }
}

// Opens the document in a new tab via a freshly-generated, short-lived
// signed URL — never a stored/cached link (brief section 35).
async function handleViewAffiliateDocument(button) {
  const banner = document.querySelector("[data-affiliate-document-view-banner]");
  if (banner) banner.hidden = true;
  button.disabled = true;

  try {
    const response = await getAdminAffiliateApplicationDocumentSignedUrl(button.dataset.applicationId, button.dataset.documentId);
    window.open(response.data.signedUrl, "_blank", "noopener,noreferrer");
  } catch (error) {
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  } finally {
    button.disabled = false;
  }
}

function setupAdminReferralSettingsForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-referral-settings-form]");
    if (!form) return;

    event.preventDefault();
    handleAdminReferralSettingsFormSubmit(form);
  });
}

function readAdminReferralSettingsFormValues(form) {
  return {
    defaultCommissionRate: Number(form.querySelector("#referralSettingsCommissionRate")?.value),
    defaultReferralDiscountRate: Number(form.querySelector("#referralSettingsDiscountRate")?.value),
    attributionWindowDays: Number(form.querySelector("#referralSettingsAttributionWindow")?.value),
    commissionValidationDays: Number(form.querySelector("#referralSettingsValidationDays")?.value),
    minimumPayoutAmount: Number(form.querySelector("#referralSettingsMinimumPayout")?.value),
    payoutDayOfMonth: Number(form.querySelector("#referralSettingsPayoutDay")?.value),
    isProgrammeActive: form.querySelector("#referralSettingsProgrammeActive")?.checked ?? true,
  };
}

// Client-side validation is a UX convenience only — the backend
// (referralProgrammeSettings.service.ts) independently re-validates
// every field regardless and remains the final authority.
function validateAdminReferralSettingsForm(values) {
  if (!Number.isFinite(values.defaultCommissionRate) || values.defaultCommissionRate < 0 || values.defaultCommissionRate > 50) return "Default commission rate must be a number between 0 and 50.";
  if (!Number.isFinite(values.defaultReferralDiscountRate) || values.defaultReferralDiscountRate < 0 || values.defaultReferralDiscountRate > 50) return "Default referral discount must be a number between 0 and 50.";
  if (!Number.isInteger(values.attributionWindowDays) || values.attributionWindowDays < 1 || values.attributionWindowDays > 365) return "Attribution window must be a whole number of days between 1 and 365.";
  if (!Number.isInteger(values.commissionValidationDays) || values.commissionValidationDays < 0 || values.commissionValidationDays > 365) return "Commission validation period must be a whole number of days between 0 and 365.";
  if (!Number.isFinite(values.minimumPayoutAmount) || values.minimumPayoutAmount < 0) return "Minimum payout amount must be a non-negative number.";
  if (!Number.isInteger(values.payoutDayOfMonth) || values.payoutDayOfMonth < 1 || values.payoutDayOfMonth > 28) return "Payout day of month must be a whole number between 1 and 28.";
  return null;
}

async function handleAdminReferralSettingsFormSubmit(form) {
  const banner = form.querySelector("[data-admin-referral-settings-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminReferralSettingsFormValues(form);
  const validationError = validateAdminReferralSettingsForm(values);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await updateReferralSettings(values);
    setPendingAdminMessage("Referral programme settings updated successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && error.status === 400) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 205: admin delivery settings form — mirrors
// setupAdminReferralSettingsForm()/handleAdminReferralSettingsFormSubmit()
// exactly.
function setupAdminDeliverySettingsForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-delivery-settings-form]");
    if (!form) return;

    event.preventDefault();
    handleAdminDeliverySettingsFormSubmit(form);
  });
}

function readAdminDeliverySettingsFormValues(form) {
  return {
    courierLockerFee: Number(form.querySelector("#deliverySettingsLockerFee")?.value),
    courierDoorFee: Number(form.querySelector("#deliverySettingsDoorFee")?.value),
    freeDeliveryThreshold: Number(form.querySelector("#deliverySettingsThreshold")?.value),
  };
}

// Client-side validation is a UX convenience only — the backend
// (deliverySettings.service.ts) independently re-validates every field
// regardless and remains the final authority.
function validateAdminDeliverySettingsForm(values) {
  if (!Number.isFinite(values.courierLockerFee) || values.courierLockerFee < 0) return "Locker to Locker fee must be a non-negative number.";
  if (!Number.isFinite(values.courierDoorFee) || values.courierDoorFee < 0) return "Door to Door fee must be a non-negative number.";
  if (!Number.isFinite(values.freeDeliveryThreshold) || values.freeDeliveryThreshold < 0) return "Free delivery threshold must be a non-negative number.";
  return null;
}

async function handleAdminDeliverySettingsFormSubmit(form) {
  const banner = form.querySelector("[data-admin-delivery-settings-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminDeliverySettingsFormValues(form);
  const validationError = validateAdminDeliverySettingsForm(values);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await updateAdminDeliverySettings(values);
    setPendingAdminMessage("Delivery settings updated successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && error.status === 400) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 181, Part D: store-wide preorder programme settings — same
// pattern as the referral settings form just above. The form only ever
// renders its Save button for a signed-in ADMIN (see
// pages/adminPreorderSettings.js), but the backend's own ADMIN-only
// gate (adminPreorder.routes.ts) is the real enforcement.
function setupAdminPreorderSettingsForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-preorder-settings-form]");
    if (!form) return;

    event.preventDefault();
    handleAdminPreorderSettingsFormSubmit(form);
  });
}

function readAdminPreorderSettingsFormValues(form) {
  return {
    firstRegisteredPreorderDiscountEnabled: form.querySelector("#preorderSettingsDiscountEnabled")?.checked ?? true,
    firstRegisteredPreorderDiscountPercent: Number(form.querySelector("#preorderSettingsDiscountPercent")?.value),
    // Milestone 181A.
    minimumEligiblePreorderSubtotal: Number(form.querySelector("#preorderSettingsMinimumSubtotal")?.value),
  };
}

// Client-side validation is a UX convenience only — the backend
// (preorderProgrammeSettings.service.ts) independently re-validates
// every field regardless and remains the final authority.
function validateAdminPreorderSettingsForm(values) {
  if (!Number.isFinite(values.firstRegisteredPreorderDiscountPercent) || values.firstRegisteredPreorderDiscountPercent < 0 || values.firstRegisteredPreorderDiscountPercent > 50) {
    return "First preorder discount % must be a number between 0 and 50.";
  }
  if (!Number.isFinite(values.minimumEligiblePreorderSubtotal) || values.minimumEligiblePreorderSubtotal < 0 || values.minimumEligiblePreorderSubtotal > 50000) {
    return "Minimum eligible preorder subtotal must be a number between 0 and 50000.";
  }
  return null;
}

async function handleAdminPreorderSettingsFormSubmit(form) {
  const banner = form.querySelector("[data-admin-preorder-settings-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminPreorderSettingsFormValues(form);
  const validationError = validateAdminPreorderSettingsForm(values);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await updatePreorderSettings(values);
    setPendingAdminMessage("Preorder programme settings updated successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 403)) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }

    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Commission lifecycle + payout (Version 7, Milestone 172B.5). Every
// eligibility/threshold/status decision is made server-side
// (referralCommission.service.ts) — these handlers only relay the
// admin's action and display whatever the backend decides.
// ---------------------------------------------------------------------------

function setupAdminCommissionFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-commission-filter-form]");
    if (!form) return;

    event.preventDefault();

    const status = form.querySelector('select[name="status"]')?.value || "";
    const eligibleOnly = form.querySelector('input[name="eligibleOnly"]')?.checked || false;
    const affiliateId = form.querySelector('input[name="affiliateId"]')?.value || "";

    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (eligibleOnly) params.set("eligibleOnly", "true");
    if (affiliateId) params.set("affiliateId", affiliateId);
    params.set("page", "1");

    navigateTo(`/admin/referrals/commissions?${params.toString()}`);
  });
}

function setupAdminCommissionActions() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest('[data-action="approve-commission"]');
    if (!button) return;
    handleApproveCommission(button);
  });
}

async function handleApproveCommission(button) {
  const commissionId = button.dataset.commissionId;
  const banner = document.querySelector("[data-admin-commission-banner]") || document.querySelector("[data-admin-commission-detail-banner]");

  button.disabled = true;
  if (banner) banner.hidden = true;

  try {
    await approveAdminReferralCommission(commissionId);
    setPendingAdminMessage("Commission approved.");
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

function setupAdminCommissionReverseForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-commission-reverse-form]");
    if (!form) return;

    event.preventDefault();
    handleReverseCommission(form);
  });
}

async function handleReverseCommission(form) {
  const commissionId = form.dataset.commissionId;
  const banner = document.querySelector("[data-admin-commission-detail-banner]");
  const submitButton = form.querySelector('button[type="submit"]');
  const reason = form.querySelector('textarea[name="reason"]')?.value.trim() || "";
  const confirmClawback = form.querySelector('input[name="confirmClawback"]')?.checked ?? false;

  if (banner) banner.hidden = true;
  if (!reason || reason.length < 3) {
    if (banner) {
      banner.textContent = "A reversal reason of at least 3 characters is required.";
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await reverseAdminReferralCommission(commissionId, { reason, confirmClawback });
    setPendingAdminMessage("Commission reversed.");
    rerenderCurrentRoute();
  } catch (error) {
    if (submitButton) submitButton.disabled = false;
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

function setupAdminPayoutActions() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest('[data-action="pay-affiliate-commissions"]');
    if (!button) return;
    handlePayAffiliateCommissions(button);
  });
}

async function handlePayAffiliateCommissions(button) {
  const affiliateId = button.dataset.affiliateId;
  const affiliateName = button.dataset.affiliateName || "this affiliate";
  const balance = button.dataset.balance;
  const banner = document.querySelector("[data-admin-payout-banner]");

  // A real, off-platform payment already happened before this button is
  // ever clicked — this confirmation exists so an admin can't mark a
  // payout paid by mis-click; it never sends any money itself.
  const confirmed = window.confirm(`Confirm that you have already paid ${affiliateName} R${balance} for real, outside this system. This will mark their approved commissions as PAID.`);
  if (!confirmed) return;

  button.disabled = true;
  if (banner) banner.hidden = true;

  try {
    await payAdminAffiliateCommissions(affiliateId);
    setPendingAdminMessage(`Marked R${balance} paid to ${affiliateName}.`);
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// ---------------------------------------------------------------------------
// Manual payment confirmation (Version 7, Milestone 172B.6) — Bank
// Transfer/Cash on Delivery only, never PayFast. §27 of the brief:
// "Require confirmation modal. Clearly identify: payment method, order
// number, amount expected." Same window.confirm() pattern as the
// payout "Mark Paid" action above.
// ---------------------------------------------------------------------------

function setupAdminPaymentConfirmation() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest('[data-action="confirm-manual-payment"]');
    if (!button) return;
    handleConfirmManualPayment(button);
  });
}

async function handleConfirmManualPayment(button) {
  const orderNumber = button.dataset.orderNumber;
  const paymentMethod = button.dataset.paymentMethod;
  const amount = button.dataset.amount;

  const confirmed = window.confirm(
    `Confirm you have genuinely received payment for order ${orderNumber}.\n\nPayment method: ${paymentMethod}\nAmount expected: R${amount}\n\nThis will mark the order's payment as PAID.`
  );
  if (!confirmed) return;

  button.disabled = true;

  try {
    await confirmAdminManualPayment(orderNumber);
    setPendingAdminMessage("Payment confirmed as received.");
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    window.alert(error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.");
  }
}

// ---------------------------------------------------------------------------
// Content Studio Phase 2: Brand Knowledge Foundation. Same filter-form /
// create-or-edit-form / row-action three-part shape as the referral
// affiliate handlers above, repeated once per entity (Brand Knowledge,
// Content Pillars, Audiences). No campaign/generation/publishing
// handler exists anywhere in this file — Phase 2 is Brand Knowledge
// only.
// ---------------------------------------------------------------------------

function setupAdminBrandKnowledgeFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-brand-knowledge-filter-form]");
    if (!form) return;
    event.preventDefault();

    const search = form.querySelector('input[name="search"]')?.value.trim() || "";
    const category = form.querySelector('select[name="category"]')?.value || "";
    const tag = form.querySelector('input[name="tag"]')?.value.trim() || "";
    const isActive = form.querySelector('select[name="isActive"]')?.value || "";

    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (category) params.set("category", category);
    if (tag) params.set("tag", tag);
    if (isActive) params.set("isActive", isActive);
    params.set("page", "1");

    navigateTo(`/admin/content-studio?${params.toString()}`);
  });
}

function readAdminBrandKnowledgeFormValues(form) {
  const title = form.querySelector("#entryTitle")?.value.trim() || "";
  const body = form.querySelector("#entryBody")?.value.trim() || "";
  const category = form.querySelector("#entryCategory")?.value || "";
  const sourceType = form.querySelector("#entrySourceType")?.value || "";
  const tagsRaw = form.querySelector("#entryTags")?.value || "";
  const pillarId = form.querySelector("#entryPillar")?.value || "";
  const audienceId = form.querySelector("#entryAudience")?.value || "";
  const relatedProductId = form.querySelector("#entryRelatedProductId")?.value.trim() || "";
  const sourceReference = form.querySelector("#entrySourceReference")?.value.trim() || "";

  return {
    title,
    body,
    category,
    sourceType,
    tags: tagsRaw
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0),
    pillarId: pillarId || null,
    audienceId: audienceId || null,
    relatedProductId: relatedProductId || null,
    sourceReference: sourceReference || null,
  };
}

function validateAdminBrandKnowledgeForm(values) {
  if (!values.title) return "Title is required.";
  if (!values.body) return "Body is required.";
  if (!values.category) return "Category is required.";
  if (!values.sourceType) return "Source is required.";
  return null;
}

function setupAdminBrandKnowledgeForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-brand-knowledge-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminBrandKnowledgeFormSubmit(form);
  });
}

async function handleAdminBrandKnowledgeFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-brand-knowledge-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminBrandKnowledgeFormValues(form);
  const validationError = validateAdminBrandKnowledgeForm(values);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const response = await createAdminBrandKnowledgeEntry(values);
      setPendingAdminMessage(`Brand knowledge entry "${response.data.title}" created successfully.`);
      navigateTo(`/admin/content-studio/brand-knowledge/${encodeURIComponent(response.data.id)}/edit`);
    } else {
      const entryId = form.dataset.entryId;
      await updateAdminBrandKnowledgeEntry(entryId, values);
      setPendingAdminMessage("Brand knowledge entry updated successfully.");
      rerenderCurrentRoute();
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 404 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 190B: closures, not direct references — see
// ADMIN_AFFILIATE_ACTIONS's own comment for why.
const ADMIN_BRAND_KNOWLEDGE_ACTIONS = {
  "deactivate-entry": { apiCall: (id) => deactivateAdminBrandKnowledgeEntry(id), verb: "deactivated" },
  "reactivate-entry": { apiCall: (id) => reactivateAdminBrandKnowledgeEntry(id), verb: "reactivated" },
};

function setupAdminBrandKnowledgeActions() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = ADMIN_BRAND_KNOWLEDGE_ACTIONS[button.dataset.action];
    if (!action) return;
    handleAdminBrandKnowledgeAction(button, action.apiCall, action.verb);
  });
}

async function handleAdminBrandKnowledgeAction(button, apiCall, verb) {
  const entryId = button.dataset.entryId;
  const row = button.closest("[data-entry-row]");
  const banner = document.querySelector("[data-admin-brand-knowledge-banner]");
  const rowButtons = row?.querySelectorAll("button") || [];

  rowButtons.forEach((btn) => (btn.disabled = true));
  if (banner) banner.hidden = true;

  try {
    await apiCall(entryId);
    setPendingAdminMessage(`Brand knowledge entry ${verb}.`);
    rerenderCurrentRoute();
  } catch (error) {
    rowButtons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

function setupAdminContentPillarFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-content-pillar-filter-form]");
    if (!form) return;
    event.preventDefault();

    const search = form.querySelector('input[name="search"]')?.value.trim() || "";
    const isActive = form.querySelector('select[name="isActive"]')?.value || "";

    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (isActive) params.set("isActive", isActive);

    navigateTo(`/admin/content-studio/pillars?${params.toString()}`);
  });
}

function readAdminContentPillarFormValues(form) {
  const name = form.querySelector("#pillarName")?.value.trim() || "";
  const description = form.querySelector("#pillarDescription")?.value.trim() || "";
  const sortOrderRaw = form.querySelector("#pillarSortOrder")?.value;

  return {
    name,
    description: description || null,
    sortOrder: sortOrderRaw ? Number(sortOrderRaw) : 0,
  };
}

function setupAdminContentPillarForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-content-pillar-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminContentPillarFormSubmit(form);
  });
}

async function handleAdminContentPillarFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-content-pillar-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminContentPillarFormValues(form);
  if (!values.name) {
    if (banner) {
      banner.textContent = "Name is required.";
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const response = await createAdminContentPillar(values);
      setPendingAdminMessage(`Content pillar "${response.data.name}" created successfully.`);
      navigateTo(`/admin/content-studio/pillars/${encodeURIComponent(response.data.id)}/edit`);
    } else {
      const pillarId = form.dataset.pillarId;
      await updateAdminContentPillar(pillarId, values);
      setPendingAdminMessage("Content pillar updated successfully.");
      rerenderCurrentRoute();
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 404 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Milestone 182: Zeely Campaign Brief tool. Every action here relays a
// controlled-field form or a single button click to the real backend
// (campaignBrief.service.ts) — nothing here calls a paid AI provider or
// Zeely itself. "Copy for Zeely" and "Download as .txt" both operate on
// the exact generatedBriefText already rendered on the page, never a
// re-fetch or a re-generation.
// ---------------------------------------------------------------------------

function setupAdminCampaignBriefFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-campaign-brief-filter-form]");
    if (!form) return;
    event.preventDefault();

    const status = form.querySelector('select[name="status"]')?.value || "";
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    navigateTo(`/admin/content-studio/campaign-briefs?${params.toString()}`);
  });
}

function readAdminCampaignBriefFormValues(form) {
  const platforms = Array.from(form.querySelectorAll('input[name="briefPlatform"]:checked')).map((input) => input.value);
  const contentQuantityRaw = form.querySelector("#briefContentQuantity")?.value;
  const startRaw = form.querySelector("#briefStartDate")?.value;
  const endRaw = form.querySelector("#briefEndDate")?.value;

  return {
    productId: form.querySelector("#briefProduct")?.value || "",
    audienceId: form.querySelector("#briefAudience")?.value || "",
    pillarId: form.querySelector("#briefPillar")?.value || "",
    platforms,
    goal: form.querySelector("#briefGoal")?.value || "",
    campaignType: form.querySelector("#briefCampaignType")?.value.trim() || null,
    contentQuantity: contentQuantityRaw ? Number(contentQuantityRaw) : null,
    campaignStartAt: startRaw || null,
    campaignEndAt: endRaw || null,
    callToAction: form.querySelector("#briefCallToAction")?.value.trim() || null,
    additionalInstructions: form.querySelector("#briefAdditionalInstructions")?.value.trim() || null,
  };
}

// Client-side validation is a UX convenience only — campaignBrief.service.ts
// independently re-validates every field and remains the final authority.
function validateAdminCampaignBriefForm(values) {
  if (!values.productId) return "Product is required.";
  if (!values.audienceId) return "Audience is required.";
  if (!values.pillarId) return "Content Pillar is required.";
  if (values.platforms.length === 0) return "At least one platform must be selected.";
  if (!values.goal) return "Campaign Goal is required.";
  if (values.campaignStartAt && values.campaignEndAt && values.campaignEndAt < values.campaignStartAt) {
    return "Campaign End Date cannot be before Campaign Start Date.";
  }
  return null;
}

function setupAdminCampaignBriefForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-campaign-brief-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminCampaignBriefFormSubmit(form);
  });
}

async function handleAdminCampaignBriefFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-campaign-brief-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminCampaignBriefFormValues(form);
  const validationError = validateAdminCampaignBriefForm(values);
  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const response = await createAdminCampaignBrief(values);
      setPendingAdminMessage("Campaign brief generated successfully.");
      navigateTo(`/admin/content-studio/campaign-briefs/${encodeURIComponent(response.data.id)}`);
    } else {
      const briefId = form.dataset.briefId;
      await updateAdminCampaignBrief(briefId, values);
      setPendingAdminMessage("Campaign brief updated and regenerated successfully.");
      navigateTo(`/admin/content-studio/campaign-briefs/${encodeURIComponent(briefId)}`);
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 404 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 172B.6's own handleCopyReferralLink() established this
// clipboard-with-fallback pattern — reused verbatim here for the brief
// text instead of a referral link.
async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function handleCampaignBriefCopy(button) {
  const text = document.querySelector("[data-admin-campaign-brief-text]")?.textContent || "";
  const succeeded = await copyTextToClipboard(text);
  const originalText = button.textContent;
  button.textContent = succeeded ? "Copied!" : "Could not copy";
  setTimeout(() => {
    button.textContent = originalText;
  }, 2000);
}

function handleCampaignBriefDownload() {
  const text = document.querySelector("[data-admin-campaign-brief-text]")?.textContent || "";
  downloadTextFile(`zeely-campaign-brief-${Date.now()}.txt`, text);
}

async function handleCampaignBriefRegenerate(button) {
  const briefId = button.dataset.briefId;
  const banner = document.querySelector("[data-admin-campaign-brief-detail-banner]");
  button.disabled = true;
  try {
    await regenerateAdminCampaignBrief(briefId);
    setPendingAdminMessage("Campaign brief regenerated successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

async function handleCampaignBriefSetStatus(button) {
  const briefId = button.dataset.briefId;
  const status = button.dataset.status;
  const banner = document.querySelector("[data-admin-campaign-brief-detail-banner]");
  button.disabled = true;
  try {
    await updateAdminCampaignBriefStatus(briefId, status);
    setPendingAdminMessage("Campaign brief status updated successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

async function handleCampaignBriefArchive(button) {
  if (!window.confirm("Archive this campaign brief? It can no longer be edited afterwards.")) return;
  const briefId = button.dataset.briefId;
  const banner = document.querySelector("[data-admin-campaign-brief-detail-banner]");
  button.disabled = true;
  try {
    await archiveAdminCampaignBrief(briefId);
    setPendingAdminMessage("Campaign brief archived successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

function setupAdminCampaignBriefActions() {
  document.addEventListener("click", (event) => {
    const copyButton = event.target.closest('[data-action="campaign-brief-copy"]');
    if (copyButton) {
      handleCampaignBriefCopy(copyButton);
      return;
    }
    const downloadButton = event.target.closest('[data-action="campaign-brief-download"]');
    if (downloadButton) {
      handleCampaignBriefDownload();
      return;
    }
    const regenerateButton = event.target.closest('[data-action="campaign-brief-regenerate"]');
    if (regenerateButton) {
      handleCampaignBriefRegenerate(regenerateButton);
      return;
    }
    const statusButton = event.target.closest('[data-action="campaign-brief-set-status"]');
    if (statusButton) {
      handleCampaignBriefSetStatus(statusButton);
      return;
    }
    const archiveButton = event.target.closest('[data-action="campaign-brief-archive"]');
    if (archiveButton) {
      handleCampaignBriefArchive(archiveButton);
    }
  });
}

function readAdminContentRecordFormValues(form) {
  return {
    contentType: form.querySelector("#contentRecordType")?.value.trim() || "",
    platform: form.querySelector("#contentRecordPlatform")?.value || null,
    caption: form.querySelector("#contentRecordCaption")?.value.trim() || null,
    scheduledAt: form.querySelector("#contentRecordScheduledAt")?.value || null,
    publishedAt: form.querySelector("#contentRecordPublishedAt")?.value || null,
    externalReference: form.querySelector("#contentRecordExternalReference")?.value.trim() || null,
  };
}

function setupAdminContentRecordForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-content-record-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminContentRecordFormSubmit(form);
  });

  document.addEventListener("click", (event) => {
    const deleteButton = event.target.closest('[data-action="campaign-content-record-delete"]');
    if (deleteButton) {
      handleCampaignContentRecordDelete(deleteButton);
    }
  });
}

async function handleAdminContentRecordFormSubmit(form) {
  const briefId = form.dataset.briefId;
  const banner = form.querySelector("[data-admin-content-record-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminContentRecordFormValues(form);
  if (!values.contentType) {
    if (banner) {
      banner.textContent = "Content Type is required.";
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await createAdminCampaignContentRecord(briefId, values);
    setPendingAdminMessage("Content record added successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

async function handleCampaignContentRecordDelete(button) {
  if (!window.confirm("Remove this content record?")) return;
  const briefId = button.dataset.briefId;
  const recordId = button.dataset.recordId;
  button.disabled = true;
  try {
    await deleteAdminCampaignContentRecord(briefId, recordId);
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    window.alert(error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.");
  }
}

// Milestone 190B: closures, not direct references — see
// ADMIN_AFFILIATE_ACTIONS's own comment for why.
const ADMIN_CONTENT_PILLAR_ACTIONS = {
  "deactivate-pillar": { apiCall: (id) => deactivateAdminContentPillar(id), verb: "deactivated" },
  "reactivate-pillar": { apiCall: (id) => reactivateAdminContentPillar(id), verb: "reactivated" },
};

function setupAdminContentPillarActions() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = ADMIN_CONTENT_PILLAR_ACTIONS[button.dataset.action];
    if (!action) return;
    handleAdminContentPillarAction(button, action.apiCall, action.verb);
  });
}

async function handleAdminContentPillarAction(button, apiCall, verb) {
  const pillarId = button.dataset.pillarId;
  const row = button.closest("[data-pillar-row]");
  const banner = document.querySelector("[data-admin-content-pillar-banner]");
  const rowButtons = row?.querySelectorAll("button") || [];

  rowButtons.forEach((btn) => (btn.disabled = true));
  if (banner) banner.hidden = true;

  try {
    await apiCall(pillarId);
    setPendingAdminMessage(`Content pillar ${verb}.`);
    rerenderCurrentRoute();
  } catch (error) {
    rowButtons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

function setupAdminAudienceFilterForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-audience-filter-form]");
    if (!form) return;
    event.preventDefault();

    const search = form.querySelector('input[name="search"]')?.value.trim() || "";
    const isActive = form.querySelector('select[name="isActive"]')?.value || "";

    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (isActive) params.set("isActive", isActive);

    navigateTo(`/admin/content-studio/audiences?${params.toString()}`);
  });
}

function readAdminAudienceFormValues(form) {
  const name = form.querySelector("#audienceName")?.value.trim() || "";
  const description = form.querySelector("#audienceDescription")?.value.trim() || "";
  const painPoints = form.querySelector("#audiencePainPoints")?.value.trim() || "";
  const motivations = form.querySelector("#audienceMotivations")?.value.trim() || "";
  const preferredContent = form.querySelector("#audiencePreferredContent")?.value.trim() || "";

  return {
    name,
    description: description || null,
    painPoints: painPoints || null,
    motivations: motivations || null,
    preferredContent: preferredContent || null,
  };
}

function setupAdminAudienceForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-audience-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminAudienceFormSubmit(form);
  });
}

async function handleAdminAudienceFormSubmit(form) {
  const mode = form.dataset.mode;
  const banner = form.querySelector("[data-admin-audience-form-banner]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const values = readAdminAudienceFormValues(form);
  if (!values.name) {
    if (banner) {
      banner.textContent = "Name is required.";
      banner.hidden = false;
    }
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    if (mode === "create") {
      const response = await createAdminAudience(values);
      setPendingAdminMessage(`Audience "${response.data.name}" created successfully.`);
      navigateTo(`/admin/content-studio/audiences/${encodeURIComponent(response.data.id)}/edit`);
    } else {
      const audienceId = form.dataset.audienceId;
      await updateAdminAudience(audienceId, values);
      setPendingAdminMessage("Audience updated successfully.");
      rerenderCurrentRoute();
    }
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 404 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 190B: closures, not direct references — see
// ADMIN_AFFILIATE_ACTIONS's own comment for why.
const ADMIN_AUDIENCE_ACTIONS = {
  "deactivate-audience": { apiCall: (id) => deactivateAdminAudience(id), verb: "deactivated" },
  "reactivate-audience": { apiCall: (id) => reactivateAdminAudience(id), verb: "reactivated" },
};

function setupAdminAudienceActions() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = ADMIN_AUDIENCE_ACTIONS[button.dataset.action];
    if (!action) return;
    handleAdminAudienceAction(button, action.apiCall, action.verb);
  });
}

async function handleAdminAudienceAction(button, apiCall, verb) {
  const audienceId = button.dataset.audienceId;
  const row = button.closest("[data-audience-row]");
  const banner = document.querySelector("[data-admin-audience-banner]");
  const rowButtons = row?.querySelectorAll("button") || [];

  rowButtons.forEach((btn) => (btn.disabled = true));
  if (banner) banner.hidden = true;

  try {
    await apiCall(audienceId);
    setPendingAdminMessage(`Audience ${verb}.`);
    rerenderCurrentRoute();
  } catch (error) {
    rowButtons.forEach((btn) => (btn.disabled = false));
    if (banner) {
      banner.textContent = error instanceof ApiError ? error.message : "Something went wrong. Please try again shortly.";
      banner.hidden = false;
    }
  }
}

// ---------------------------------------------------------------------------
// Content Studio Phase 3A: AI context preview. Fetches and renders the
// structured context assembled by buildContentContext() in place, no
// page navigation — the same "submit, then render results into a
// container div" shape a live search page would use. This never calls
// anything that generates content; previewContentContext() only ever
// hits the read-only /context-preview endpoint.
// ---------------------------------------------------------------------------

function setupAdminContextPreviewForm() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-context-preview-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminContextPreviewSubmit(form);
  });
}

async function handleAdminContextPreviewSubmit(form) {
  const banner = form.querySelector("[data-admin-context-preview-banner]");
  const resultsContainer = document.querySelector("[data-admin-context-preview-results]");
  const submitButton = form.querySelector('button[type="submit"]');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
  if (resultsContainer) resultsContainer.innerHTML = "";

  const productId = form.querySelector("#contextPreviewProduct")?.value || undefined;
  const audienceId = form.querySelector("#contextPreviewAudience")?.value || undefined;
  const pillarId = form.querySelector("#contextPreviewPillar")?.value || undefined;
  const platforms = Array.from(form.querySelectorAll('input[name="contextPreviewPlatform"]:checked')).map((input) => input.value);

  if (submitButton) submitButton.disabled = true;

  try {
    const response = await previewContentContext({ productId, audienceId, pillarId, platforms });
    if (resultsContainer) resultsContainer.innerHTML = renderContextPreviewResult(response.data);
  } catch (error) {
    let message = "Something went wrong. Please try again shortly.";
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    } else if (error instanceof ApiError && (error.status === 400 || error.status === 404 || error.status === 409)) {
      message = error.message;
    } else if (error instanceof ApiUnavailableError) {
      message = "We could not connect to the admin system right now. Please try again shortly.";
    }
    if (banner) {
      banner.textContent = message;
      banner.hidden = false;
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Milestone 185: the Marketing Link Builder recomputes its output on
// every keystroke/selection change — no submit button, no backend
// call, no database row (js/marketingLinks.js's buildMarketingLink()
// is a pure function). "Destination" swaps which real-page picker is
// visible; "Source" swaps in a free-text field when "Other (custom)"
// is chosen.
function setupMarketingLinkBuilder() {
  document.addEventListener("input", (event) => {
    if (event.target.closest("[data-marketing-link-form]")) updateMarketingLinkForm(event.target.closest("[data-marketing-link-form]"));
  });
  document.addEventListener("change", (event) => {
    const form = event.target.closest("[data-marketing-link-form]");
    if (form) updateMarketingLinkForm(form);
  });

  document.addEventListener("click", (event) => {
    const copyButton = event.target.closest('[data-action="copy-marketing-link"]');
    if (copyButton) handleCopyMarketingLink(copyButton);
  });
}

function updateMarketingLinkForm(form) {
  const destinationType = form.querySelector("#marketingLinkDestinationType")?.value || "home";

  // Only the picker matching the chosen destination is shown — see
  // marketingLinks.js's resolveDestinationUrl() for the same switch.
  form.querySelectorAll("[data-marketing-link-field]").forEach((field) => {
    field.hidden = field.dataset.marketingLinkField !== destinationType;
  });

  const sourceSelect = form.querySelector("#marketingLinkSource");
  const sourceCustomInput = form.querySelector("#marketingLinkSourceCustom");
  const usingCustomSource = sourceSelect?.value === "__custom__";
  if (sourceCustomInput) sourceCustomInput.hidden = !usingCustomSource;

  const result = buildMarketingLink({
    destinationType,
    productSlug: form.querySelector("#marketingLinkProduct")?.value,
    categorySlug: form.querySelector("#marketingLinkCategory")?.value,
    blogSlug: form.querySelector("#marketingLinkBlog")?.value,
    manualUrl: form.querySelector("#marketingLinkManualUrl")?.value,
    source: usingCustomSource ? sourceCustomInput?.value : sourceSelect?.value,
    medium: form.querySelector("#marketingLinkMedium")?.value,
    campaign: form.querySelector("#marketingLinkCampaign")?.value,
    content: form.querySelector("#marketingLinkContent")?.value,
    term: form.querySelector("#marketingLinkTerm")?.value,
  });

  const output = form.querySelector("#marketingLinkOutput");
  const errorBanner = form.querySelector("[data-marketing-link-errors]");
  const copyButton = form.querySelector('[data-action="copy-marketing-link"]');

  if (result.url) {
    if (output) output.value = result.url;
    if (errorBanner) {
      errorBanner.hidden = true;
      errorBanner.textContent = "";
    }
    if (copyButton) copyButton.disabled = false;
  } else {
    if (output) output.value = "";
    if (errorBanner) {
      errorBanner.textContent = (result.errors || []).join(" ");
      errorBanner.hidden = (result.errors || []).length === 0;
    }
    if (copyButton) copyButton.disabled = true;
  }
}

// Same "copy, then briefly say Copied!" shape as handleCopyReferralLink
// above — reads the CURRENT value of the output field at click time
// (it changes on every keystroke) rather than a fixed data-link
// attribute set once at render.
async function handleCopyMarketingLink(button) {
  const targetId = button.dataset.target;
  const input = targetId ? document.getElementById(targetId) : null;
  const link = input?.value;
  if (!link) return;

  try {
    await navigator.clipboard.writeText(link);
    const originalText = button.textContent;
    button.textContent = "Copied!";
    setTimeout(() => {
      button.textContent = originalText;
    }, 2000);
  } catch {
    input.select();
    window.alert("Could not copy automatically. The link is selected, copy it manually (Ctrl/Cmd+C).");
  }
}

// Milestone 187: Seasonedz AI Customer Assistant widget. Talks only to
// the dedicated Cloudflare Worker (js/chatbot.js) — never Render,
// never Supabase. Hidden entirely (Part S) on any route the router
// already classifies noindex (admin, account, checkout, payment,
// order confirmation, password reset, and every other token-bearing/
// private route — see router.js's own seasonedz:navigation event,
// which now includes that same classification for exactly this).
let chatWidgetSending = false;
let chatWidgetOnPrivateRoute = false;

// The cookie consent banner is a full-width fixed bar at the bottom of
// the screen with a higher z-index than the chat launcher (it must
// win any overlap with the banner's own Accept/Reject buttons) — left
// as two separately-positioned fixed elements, the banner sits on top
// of and blocks clicks on the launcher underneath it. Rather than
// raising the launcher above the banner (which would then cover the
// banner's own buttons — exactly what Part O forbids), the launcher is
// hidden for the brief window the banner is actually showing, and
// reappears the moment it's dismissed (accept/reject/manage-then-save
// all remove the same [data-cookie-consent-banner] element — see
// consent.js's hideCookieBanner()).
function updateChatWidgetVisibility(widget) {
  const bannerVisible = Boolean(document.querySelector("[data-cookie-consent-banner]"));
  const shouldHide = chatWidgetOnPrivateRoute || bannerVisible;
  widget.hidden = shouldHide;
  if (shouldHide) closeChatPanel(widget);
  updateDiscoveryBubbleVisibility(widget);
}

// Milestone 187A: the mobile discovery bubble ("How can we help you?")
// is visible (CSS handles the <=768px/desktop split entirely) whenever
// the panel is closed, and hidden the moment it opens — reappearing
// the moment it closes again. Called from every place the panel's own
// open/closed state changes, plus updateChatWidgetVisibility() above so
// it's never left visible if the whole widget just became hidden
// (private route / cookie banner) and then becomes visible again later.
function updateDiscoveryBubbleVisibility(widget) {
  const bubble = widget.querySelector("[data-chat-discovery-bubble]");
  const panel = widget.querySelector("#seasonedzChatPanel");
  if (!bubble || !panel) return;
  bubble.hidden = !panel.hidden;
}

function setupChatWidget() {
  if (!isChatbotConfigured()) return;
  const widget = document.querySelector("[data-chat-widget]");
  if (!widget) return;

  window.addEventListener("seasonedz:navigation", (event) => {
    chatWidgetOnPrivateRoute = Boolean(event.detail?.noindex);
    updateChatWidgetVisibility(widget);
  });

  try {
    const bannerObserver = new MutationObserver(() => updateChatWidgetVisibility(widget));
    bannerObserver.observe(document.body, { childList: true });
  } catch {
    // MutationObserver unavailable in some environment — the widget
    // still correctly hides/shows on every real navigation above, it
    // just won't react to the banner opening/closing without one.
  }

  document.addEventListener("click", (event) => {
    if (event.target.closest('[data-action="toggle-chat-widget"]')) {
      toggleChatPanel(widget);
      return;
    }
    if (event.target.closest('[data-action="close-chat-widget"]')) {
      closeChatPanel(widget);
      return;
    }
    if (event.target.closest('[data-action="clear-chat"]')) {
      handleClearChat(widget);
      return;
    }
    const quickQuestionButton = event.target.closest("[data-chat-quick-question]");
    if (quickQuestionButton) {
      handleChatSubmit(widget, quickQuestionButton.dataset.chatQuickQuestion);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const panel = widget.querySelector("#seasonedzChatPanel");
    if (panel && !panel.hidden) closeChatPanel(widget);
  });

  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-chat-composer]");
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector("[data-chat-input]");
    const text = input?.value || "";
    if (input) input.value = "";
    handleChatSubmit(widget, text);
  });
}

function toggleChatPanel(widget) {
  const panel = widget.querySelector("#seasonedzChatPanel");
  if (!panel) return;
  if (panel.hidden) openChatPanel(widget);
  else closeChatPanel(widget);
}

async function openChatPanel(widget) {
  const panel = widget.querySelector("#seasonedzChatPanel");
  const launcher = widget.querySelector(".chat-widget__launcher");
  if (!panel) return;
  panel.hidden = false;
  launcher?.setAttribute("aria-expanded", "true");
  updateDiscoveryBubbleVisibility(widget);

  // Replays any prior messages from this browser session (Part N:
  // sessionStorage) — the deterministic welcome message stays put
  // above them, never duplicated or removed.
  const messagesEl = widget.querySelector("[data-chat-messages]");
  if (messagesEl && !messagesEl.dataset.historyReplayed) {
    messagesEl.dataset.historyReplayed = "true";
    for (const entry of getChatHistory()) {
      renderChatMessageBubble(messagesEl, entry.role, entry.content);
    }
  }

  const input = widget.querySelector("[data-chat-input]");
  input?.focus();

  // Part AC: Turnstile is lazily loaded only now, the first time the
  // visitor actually opens the panel — never on page load.
  const turnstileContainer = widget.querySelector("[data-chat-turnstile-container]");
  if (turnstileContainer) {
    try {
      await ensureTurnstileWidget(turnstileContainer);
    } catch {
      // Turnstile failing to load is surfaced only when the visitor
      // actually tries to send a message (sendChatMessage() handles
      // that gracefully) — never a page-breaking error here.
    }
  }
}

function closeChatPanel(widget) {
  const panel = widget.querySelector("#seasonedzChatPanel");
  const launcher = widget.querySelector(".chat-widget__launcher");
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  launcher?.setAttribute("aria-expanded", "false");
  launcher?.focus();
  updateDiscoveryBubbleVisibility(widget);
}

// Never innerHTML (Part U) — every line of a chat message (customer's
// own text or the AI's reply) is inserted via textContent only, so
// nothing in it can ever execute as HTML/JavaScript.
function renderChatMessageBubble(messagesEl, role, text) {
  const bubble = document.createElement("div");
  bubble.className = `chat-widget__bubble chat-widget__bubble--${role === "user" ? "user" : "assistant"}`;
  for (const line of String(text).split("\n").filter(Boolean)) {
    const p = document.createElement("p");
    p.textContent = line;
    bubble.appendChild(p);
  }
  messagesEl.appendChild(bubble);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function setChatComposerDisabled(widget, disabled) {
  widget.querySelector("[data-chat-input]").disabled = disabled;
  widget.querySelector("[data-chat-send]").disabled = disabled;
}

function updateChatStatus(widget, remaining) {
  const statusEl = widget.querySelector("[data-chat-status]");
  if (!statusEl || remaining === null || remaining === undefined) return;
  statusEl.textContent = remaining === 1 ? "1 reply remaining today" : `${remaining} ${remaining === CHAT_DAILY_LIMIT ? "replies available" : "replies remaining"} today`;
}

function showChatLimitReached(widget) {
  const limitEl = widget.querySelector("[data-chat-limit-reached]");
  if (limitEl) limitEl.hidden = false;
  setChatComposerDisabled(widget, true);
}

async function handleChatSubmit(widget, text) {
  const trimmed = (text || "").trim();
  if (!trimmed || chatWidgetSending) return;

  chatWidgetSending = true;
  setChatComposerDisabled(widget, true);

  const messagesEl = widget.querySelector("[data-chat-messages]");
  renderChatMessageBubble(messagesEl, "user", trimmed);
  appendToHistory("user", trimmed);

  try {
    const result = await sendChatMessage(trimmed);
    if (result.skipped) return;

    if (result.reply) {
      renderChatMessageBubble(messagesEl, "assistant", result.reply);
      // Only a genuine successful AI answer (never a blocked/
      // unavailable/limit-reached response) is worth remembering as
      // real conversation context for the next message — matches the
      // Worker's own "only a successful reply counts" discipline.
      if (!result.blocked && !result.unavailable && !result.limitReached) {
        appendToHistory("assistant", result.reply);
      }
    }

    updateChatStatus(widget, result.remaining);
    if (result.limitReached) {
      showChatLimitReached(widget);
    }
  } finally {
    chatWidgetSending = false;
    const limitEl = widget.querySelector("[data-chat-limit-reached]");
    if (!limitEl || limitEl.hidden) setChatComposerDisabled(widget, false);
  }
}

function handleClearChat(widget) {
  clearChatHistory();
  const messagesEl = widget.querySelector("[data-chat-messages]");
  if (!messagesEl) return;
  // The deterministic welcome bubble is the one thing that always
  // stays — everything else in the log is a real exchange.
  const welcome = messagesEl.querySelector("[data-chat-welcome]");
  messagesEl.innerHTML = "";
  if (welcome) messagesEl.appendChild(welcome);
}

// 503 is deliberately never shown to the admin verbatim — the backend
// message ("Product image upload is not configured.") is accurate but
// technical; this is the one error this milestone was explicitly asked
// to translate into a clear, non-scary sentence.
function friendlyAdminImageErrorMessage(error) {
  if (error instanceof ApiError && error.status === 503) {
    return "Image upload is not configured yet. Please finish Supabase Storage setup first.";
  }
  if (error instanceof ApiError && (error.status === 400 || error.status === 404)) {
    return error.message;
  }
  if (error instanceof ApiUnavailableError) {
    return "We could not connect to the admin system right now. Please try again shortly.";
  }
  return "Something went wrong. Please try again shortly.";
}

function getAdminImagesProductId(el) {
  return el.closest("[data-admin-product-images]")?.dataset.productId;
}

const ADMIN_IMAGE_UPLOAD_BUTTON_DEFAULT_TEXT = "Upload Image";
const ADMIN_IMAGE_UPLOAD_BUTTON_UPLOADING_TEXT = "Uploading image...";

// Milestone 71's live test uploaded the same image twice — the
// button's own `disabled` attribute was set, but nothing stopped a
// second submit (a fast double click/tap, or Enter in a text field)
// from re-entering this handler while the first upload's request was
// still in flight, since the function never checked for that before
// doing any work. `form.dataset.uploading` is the actual guard now;
// disabling every field is the visible half of the same fix.
function setAdminImageUploadFormBusy(form, busy) {
  const submitButton = form.querySelector('button[type="submit"]');
  const fileInput = form.querySelector("#productImageFile");
  const altTextInput = form.querySelector("#productImageAltText");
  const kindInputs = form.querySelectorAll('input[name="productImageKind"]');

  form.dataset.uploading = busy ? "true" : "false";
  if (submitButton) {
    submitButton.disabled = busy;
    submitButton.textContent = busy ? ADMIN_IMAGE_UPLOAD_BUTTON_UPLOADING_TEXT : ADMIN_IMAGE_UPLOAD_BUTTON_DEFAULT_TEXT;
  }
  if (fileInput) fileInput.disabled = busy;
  if (altTextInput) altTextInput.disabled = busy;
  kindInputs.forEach((input) => {
    input.disabled = busy;
  });
}

async function handleAdminImageUploadSubmit(form) {
  // Re-entrancy guard — see setAdminImageUploadFormBusy's comment.
  // Checked before anything else, including validation, so a queued
  // duplicate submit is a true no-op rather than a second validation
  // pass that happens to also pass.
  if (form.dataset.uploading === "true") {
    return;
  }

  const productId = form.dataset.productId;
  const banner = form.querySelector("[data-admin-image-upload-banner]");
  const fileInput = form.querySelector("#productImageFile");
  const altTextInput = form.querySelector("#productImageAltText");
  const kindInput = form.querySelector('input[name="productImageKind"]:checked');

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const file = fileInput?.files?.[0];
  const altText = altTextInput?.value.trim() || "";
  const kind = kindInput?.value || "gallery";

  // Client-side validation is a UX convenience only, mirroring
  // adminProductImage.service.ts — the backend remains the final
  // authority regardless of what passes here.
  let validationError = null;
  if (!file) {
    validationError = "An image file is required.";
  } else if (!ALLOWED_ADMIN_IMAGE_MIME_TYPES.includes(file.type)) {
    validationError = "Unsupported image type. Allowed types: JPG, PNG, or WebP.";
  } else if (file.size > MAX_ADMIN_IMAGE_FILE_SIZE_BYTES) {
    validationError = "Image file is too large. Maximum size is 5 MB.";
  } else if (!altText) {
    validationError = "Alt text is required.";
  }

  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  setAdminImageUploadFormBusy(form, true);

  try {
    await uploadProductImage(productId, file, altText, kind);
    // Success re-renders the whole edit page (setPendingAdminMessage +
    // rerenderCurrentRoute, the same pattern already proven for the
    // product save form and set-primary/alt-text actions above) — the
    // old form element is discarded entirely, which is what clears the
    // selected file and alt text and reloads the images list in one
    // step, more reliably than trying to hand-reset individual fields
    // on a form that's about to be thrown away anyway.
    setPendingAdminMessage("Image uploaded successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = friendlyAdminImageErrorMessage(error);
      banner.hidden = false;
    }
    // Only re-enable on failure — on success the form is about to be
    // replaced by rerenderCurrentRoute(), so re-enabling it here would
    // just be a wasted, briefly-visible flicker before it's discarded.
    setAdminImageUploadFormBusy(form, false);
  }
}

async function handleAdminImageSetPrimary(button) {
  const card = button.closest("[data-admin-image-card]");
  const imageId = card?.dataset.adminImageCard;
  const productId = getAdminImagesProductId(button);
  if (!card || !imageId || !productId) return;

  button.disabled = true;

  try {
    await updateProductImage(productId, imageId, { isPrimary: true });
    setPendingAdminMessage("Main image updated.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    button.disabled = false;
    // No dedicated banner for this action — a browser alert is enough
    // for this first version's rarely-hit error path (e.g. the image
    // was removed by someone else in the meantime).
    window.alert(friendlyAdminImageErrorMessage(error));
  }
}

async function handleAdminImageAltSubmit(form) {
  const card = form.closest("[data-admin-image-card]");
  const imageId = card?.dataset.adminImageCard;
  const productId = getAdminImagesProductId(form);
  const input = form.querySelector("[data-admin-image-alt-input]");
  const submitButton = form.querySelector('button[type="submit"]');
  if (!card || !imageId || !productId) return;

  const altText = input?.value.trim() || "";
  if (!altText) {
    window.alert("Alt text is required.");
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await updateProductImage(productId, imageId, { altText });
    setPendingAdminMessage("Image alt text updated.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    window.alert(friendlyAdminImageErrorMessage(error));
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

// Version 7, Milestone 74. Single-image delete only — there is no
// bulk-remove action anywhere. A plain confirm() dialog is enough for
// this first version's one destructive action; it blocks the click
// from doing anything until the admin explicitly confirms.
async function handleAdminImageRemove(button) {
  const card = button.closest("[data-admin-image-card]");
  const imageId = card?.dataset.adminImageCard;
  const productId = getAdminImagesProductId(button);
  if (!card || !imageId || !productId) return;

  const confirmed = window.confirm("Remove this image from this product?\nThis cannot be undone.");
  if (!confirmed) return;

  button.disabled = true;

  try {
    await deleteProductImage(productId, imageId);
    setPendingAdminMessage("Image removed successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    // Re-enable on failure — the image card is left exactly as it was,
    // never partially removed from the visible list, since nothing
    // here touches the DOM until the API call actually succeeds.
    button.disabled = false;
    window.alert(friendlyAdminImageErrorMessage(error));
  }
}

// Milestone 188: admin product variation management. Same "re-render
// the whole edit page on success" pattern as product images above —
// every write returns the full, refreshed product (including its
// current variants array), so rerenderCurrentRoute() (which re-fetches
// via getAdminProduct()) always shows the real, current state rather
// than this file trying to patch the DOM's table by hand.
function setupAdminProductVariants() {
  document.addEventListener("click", (event) => {
    const generateButton = event.target.closest('[data-action="generate-variations"]');
    if (generateButton) {
      handleGenerateVariations(generateButton);
      return;
    }

    const saveButton = event.target.closest('[data-action="save-variant-row"]');
    if (saveButton) {
      handleSaveVariantRow(saveButton);
      return;
    }

    const removeButton = event.target.closest('[data-action="remove-variant-row"]');
    if (removeButton) {
      handleRemoveVariantRow(removeButton);
      return;
    }

    // Milestone 197: variant images. Same delegated-click discipline as
    // the rest of this function — the panel toggle is purely visual (no
    // API call), everything else re-renders the whole edit page on
    // success, same pattern as every other admin image/variant action.
    const toggleButton = event.target.closest('[data-action="toggle-variant-images"]');
    if (toggleButton) {
      const panel = document.querySelector(`[data-admin-variant-images-panel="${CSS.escape(toggleButton.dataset.variantId)}"]`);
      if (panel) panel.hidden = !panel.hidden;
      return;
    }

    const setPrimaryButton = event.target.closest("[data-admin-variant-image-set-primary]");
    if (setPrimaryButton) {
      handleAdminVariantImageSetPrimary(setPrimaryButton);
      return;
    }

    const altToggleButton = event.target.closest("[data-admin-variant-image-alt-toggle]");
    if (altToggleButton) {
      const card = altToggleButton.closest("[data-admin-variant-image-card]");
      const form = card?.querySelector("[data-admin-variant-image-alt-form]");
      if (form) form.hidden = !form.hidden;
      return;
    }

    const altCancelButton = event.target.closest("[data-admin-variant-image-alt-cancel]");
    if (altCancelButton) {
      const card = altCancelButton.closest("[data-admin-variant-image-card]");
      const form = card?.querySelector("[data-admin-variant-image-alt-form]");
      const input = form?.querySelector("[data-admin-image-alt-input]");
      if (input) input.value = input.defaultValue;
      if (form) form.hidden = true;
      return;
    }

    const removeImageButton = event.target.closest("[data-admin-variant-image-remove]");
    if (removeImageButton) {
      handleAdminVariantImageRemove(removeImageButton);
    }
  });

  document.addEventListener("submit", (event) => {
    const uploadForm = event.target.closest("[data-admin-variant-image-upload-form]");
    if (uploadForm) {
      event.preventDefault();
      handleAdminVariantImageUploadSubmit(uploadForm);
      return;
    }

    const altForm = event.target.closest("[data-admin-variant-image-alt-form]");
    if (altForm) {
      event.preventDefault();
      handleAdminVariantImageAltSubmit(altForm);
    }
  });
}

function friendlyAdminVariantErrorMessage(error) {
  if (error instanceof ApiError && (error.status === 400 || error.status === 404 || error.status === 409)) {
    return error.message;
  }
  if (error instanceof ApiUnavailableError) {
    return "We could not connect to the admin system right now. Please try again shortly.";
  }
  return "Something went wrong. Please try again shortly.";
}

function getAdminVariantsProductId(el) {
  return el.closest("[data-admin-variants-section]")?.dataset.productId || null;
}

function showAdminVariantsBanner(section, message) {
  const banner = section?.querySelector("[data-admin-variants-banner]");
  if (!banner) return;
  banner.textContent = message;
  banner.hidden = false;
}

async function handleGenerateVariations(button) {
  const section = button.closest("[data-admin-variants-section]");
  const productId = getAdminVariantsProductId(button);
  if (!productId) return;

  button.disabled = true;
  try {
    const response = await generateAdminProductVariations(productId, {});
    setPendingAdminMessage(
      response.message || "Variations generated successfully."
    );
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    button.disabled = false;
    showAdminVariantsBanner(section, friendlyAdminVariantErrorMessage(error));
  }
}

// Reads price/stockQuantity/sku/weight/imageUrl/isActive straight off
// this one row's own inputs — never sends the other rows' fields, so
// two admins editing different variant rows can never clobber each
// other's unsaved edits.
function readVariantRowValues(row) {
  const sku = row.querySelector('[data-variant-field="sku"]')?.value.trim() || "";
  const price = row.querySelector('[data-variant-field="price"]')?.value;
  const stockQuantity = row.querySelector('[data-variant-field="stockQuantity"]')?.value;
  const weight = row.querySelector('[data-variant-field="weight"]')?.value;
  const imageUrlInput = row.querySelector('[data-variant-field="imageUrl"]');
  const isbn = row.querySelector('[data-variant-field="isbn"]')?.value.trim() || "";
  const gtin = row.querySelector('[data-variant-field="gtin"]')?.value.trim() || "";
  const isActive = row.querySelector('[data-variant-field="isActive"]')?.checked || false;

  const values = {
    sku: sku || null,
    price: price === "" ? NaN : Number(price),
    stockQuantity: stockQuantity === "" ? NaN : Number(stockQuantity),
    weight: weight === "" ? null : Number(weight),
    isbn: isbn || null,
    gtin: gtin || null,
    isActive,
  };

  // Milestone 197: once a variant has dedicated images, imageUrl is a
  // backend-maintained mirror and the field is rendered disabled (see
  // adminProductForm.js's renderVariantRow) — omitted here entirely so
  // Save never trips the backend's "conflicting arbitrary imageUrl"
  // rejection for a field the admin never actually edited.
  if (imageUrlInput && !imageUrlInput.disabled) {
    values.imageUrl = imageUrlInput.value.trim() || null;
  }

  return values;
}

async function handleSaveVariantRow(button) {
  const row = button.closest("[data-admin-variant-row]");
  const section = button.closest("[data-admin-variants-section]");
  const productId = getAdminVariantsProductId(button);
  const variantId = row?.dataset.variantId;
  if (!row || !productId || !variantId) return;

  const values = readVariantRowValues(row);
  if (!Number.isFinite(values.price) || values.price <= 0) {
    showAdminVariantsBanner(section, "Price must be a number greater than 0.");
    return;
  }
  if (!Number.isInteger(values.stockQuantity) || values.stockQuantity < 0) {
    showAdminVariantsBanner(section, "Stock must be a whole number of 0 or more.");
    return;
  }

  button.disabled = true;
  try {
    await updateAdminProductVariant(productId, variantId, values);
    setPendingAdminMessage("Variant updated successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    button.disabled = false;
    showAdminVariantsBanner(section, friendlyAdminVariantErrorMessage(error));
  }
}

// A variant already referenced by a past order is deactivated instead
// of hard-deleted by the backend (adminProductVariant.service.ts's
// removeVariant()) — this button always just says "Remove"; what
// actually happens to the row is the backend's own decision, never
// something this confirm dialog needs to predict.
async function handleRemoveVariantRow(button) {
  const row = button.closest("[data-admin-variant-row]");
  const section = button.closest("[data-admin-variants-section]");
  const productId = getAdminVariantsProductId(button);
  const variantId = row?.dataset.variantId;
  if (!row || !productId || !variantId) return;

  const confirmed = window.confirm("Remove this variant?\nIf it has never been ordered it will be deleted; if it has, it will be deactivated instead.");
  if (!confirmed) return;

  button.disabled = true;
  try {
    await deleteAdminProductVariant(productId, variantId);
    setPendingAdminMessage("Variant removed successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    button.disabled = false;
    showAdminVariantsBanner(section, friendlyAdminVariantErrorMessage(error));
  }
}

// Milestone 197: per-variant dedicated images. Same "re-render the
// whole edit page on success" pattern, Supabase Storage pipeline, and
// friendly-error-message discipline as the product-level image
// handlers above — the only difference is the extra variantId, which
// the backend independently re-verifies belongs to this product (never
// trusted from these data attributes alone).
function getAdminVariantIdFromCard(el) {
  return el.closest("[data-admin-variant-image-card]")?.dataset.variantId || null;
}

async function handleAdminVariantImageUploadSubmit(form) {
  if (form.dataset.uploading === "true") return;

  const productId = getAdminVariantsProductId(form);
  const variantId = form.dataset.variantId;
  const banner = form.querySelector("[data-admin-variant-image-upload-banner]");
  const fileInput = form.querySelector("[data-variant-image-file]");
  const altTextInput = form.querySelector("[data-variant-image-alt-text]");

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const file = fileInput?.files?.[0];
  const altText = altTextInput?.value.trim() || "";

  let validationError = null;
  if (!file) {
    validationError = "An image file is required.";
  } else if (!ALLOWED_ADMIN_IMAGE_MIME_TYPES.includes(file.type)) {
    validationError = "Unsupported image type. Allowed types: JPG, PNG, or WebP.";
  } else if (file.size > MAX_ADMIN_IMAGE_FILE_SIZE_BYTES) {
    validationError = "Image file is too large. Maximum size is 5 MB.";
  }

  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  if (!productId || !variantId) return;

  form.dataset.uploading = "true";
  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    await uploadVariantImage(productId, variantId, file, altText);
    setPendingAdminMessage("Variant image uploaded successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = friendlyAdminImageErrorMessage(error);
      banner.hidden = false;
    }
    form.dataset.uploading = "false";
    if (submitButton) submitButton.disabled = false;
  }
}

async function handleAdminVariantImageSetPrimary(button) {
  const card = button.closest("[data-admin-variant-image-card]");
  const imageId = card?.dataset.adminVariantImageCard;
  const variantId = getAdminVariantIdFromCard(button);
  const productId = getAdminVariantsProductId(button);
  if (!card || !imageId || !variantId || !productId) return;

  button.disabled = true;
  try {
    await updateVariantImage(productId, variantId, imageId, { isPrimary: true });
    setPendingAdminMessage("Primary variant image updated.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    button.disabled = false;
    window.alert(friendlyAdminImageErrorMessage(error));
  }
}

async function handleAdminVariantImageAltSubmit(form) {
  const card = form.closest("[data-admin-variant-image-card]");
  const imageId = card?.dataset.adminVariantImageCard;
  const variantId = getAdminVariantIdFromCard(form);
  const productId = getAdminVariantsProductId(form);
  const input = form.querySelector("[data-admin-image-alt-input]");
  const submitButton = form.querySelector('button[type="submit"]');
  if (!card || !imageId || !variantId || !productId) return;

  const altText = input?.value.trim() || "";
  if (!altText) {
    window.alert("Alt text is required.");
    return;
  }

  if (submitButton) submitButton.disabled = true;

  try {
    await updateVariantImage(productId, variantId, imageId, { altText });
    setPendingAdminMessage("Variant image alt text updated.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    window.alert(friendlyAdminImageErrorMessage(error));
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

async function handleAdminVariantImageRemove(button) {
  const card = button.closest("[data-admin-variant-image-card]");
  const imageId = card?.dataset.adminVariantImageCard;
  const variantId = getAdminVariantIdFromCard(button);
  const productId = getAdminVariantsProductId(button);
  if (!card || !imageId || !variantId || !productId) return;

  const confirmed = window.confirm("Remove this image from this variant?\nThis cannot be undone.");
  if (!confirmed) return;

  button.disabled = true;
  try {
    await deleteVariantImage(productId, variantId, imageId);
    setPendingAdminMessage("Variant image removed successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    button.disabled = false;
    window.alert(friendlyAdminImageErrorMessage(error));
  }
}

// Admin digital-asset (file) upload for DIGITAL products (Version 7,
// Milestone 152). Same "re-render the whole edit page on success"
// pattern as product images above — one file per product, so upload
// always means "upload or replace", never a list to manage.
const MAX_ADMIN_DIGITAL_ASSET_FILE_SIZE_BYTES = 50 * 1024 * 1024; // kept in sync with adminDigitalAsset.service.ts and the Supabase bucket's own 50 MB limit
const ALLOWED_ADMIN_DIGITAL_ASSET_MIME_TYPES = ["application/pdf", "application/zip", "application/x-zip-compressed"];

function friendlyAdminDigitalAssetErrorMessage(error) {
  if (error instanceof ApiError && error.status === 503) {
    return "Digital file upload is not configured yet. Please finish Supabase Storage setup first.";
  }
  if (error instanceof ApiError && (error.status === 400 || error.status === 404 || error.status === 409)) {
    return error.message;
  }
  if (error instanceof ApiUnavailableError) {
    return "We could not connect to the admin system right now. Please try again shortly.";
  }
  return "Something went wrong. Please try again shortly.";
}

function setupAdminDigitalAsset() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-admin-digital-asset-upload-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminDigitalAssetUploadSubmit(form);
  });

  document.addEventListener("change", (event) => {
    if (!event.target.matches("#digitalAssetFile")) return;
    const form = event.target.closest("[data-admin-digital-asset-upload-form]");
    const label = form?.querySelector("[data-admin-digital-asset-filename]");
    if (label) label.textContent = event.target.files?.[0]?.name || "";
  });

  document.addEventListener("click", (event) => {
    const removeButton = event.target.closest("[data-admin-digital-asset-remove]");
    if (removeButton) handleAdminDigitalAssetRemove(removeButton);
  });
}

async function handleAdminDigitalAssetUploadSubmit(form) {
  if (form.dataset.uploading === "true") return;

  const productId = form.dataset.productId;
  const banner = form.querySelector("[data-admin-digital-asset-upload-banner]");
  const fileInput = form.querySelector("#digitalAssetFile");
  const displayNameInput = form.querySelector("#digitalAssetDisplayName");
  const pageCountInput = form.querySelector("#digitalAssetPageCount");
  const versionInput = form.querySelector("#digitalAssetVersion");

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  const file = fileInput?.files?.[0];
  const displayName = displayNameInput?.value.trim() || "";
  const pageCount = pageCountInput?.value ? Number(pageCountInput.value) : undefined;
  const version = versionInput?.value.trim() || "";

  // Client-side validation is a UX convenience only, mirroring
  // adminDigitalAsset.service.ts — the backend remains the final
  // authority regardless of what passes here.
  let validationError = null;
  if (!file) {
    validationError = "A file is required.";
  } else if (!ALLOWED_ADMIN_DIGITAL_ASSET_MIME_TYPES.includes(file.type)) {
    validationError = "Unsupported file type. Allowed types: PDF, ZIP.";
  } else if (file.size > MAX_ADMIN_DIGITAL_ASSET_FILE_SIZE_BYTES) {
    validationError = "File is too large. Maximum size is 50 MB.";
  } else if (!displayName) {
    validationError = "File display name is required.";
  }

  if (validationError) {
    if (banner) {
      banner.textContent = validationError;
      banner.hidden = false;
    }
    return;
  }

  form.dataset.uploading = "true";
  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = "Uploading file...";
  }

  try {
    await uploadAdminDigitalAsset(productId, file, { displayName, pageCount, version });
    setPendingAdminMessage("Digital file uploaded successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = friendlyAdminDigitalAssetErrorMessage(error);
      banner.hidden = false;
    }
    form.dataset.uploading = "false";
    if (submitButton) {
      submitButton.disabled = false;
      submitButton.textContent = "Upload File";
    }
  }
}

async function handleAdminDigitalAssetRemove(button) {
  const section = button.closest("[data-admin-digital-asset-section]");
  const productId = section?.dataset.productId;
  if (!productId) return;

  const confirmed = window.confirm("Remove this digital file from this product?\nThis cannot be undone. The product must not be Active while it has no file.");
  if (!confirmed) return;

  button.disabled = true;

  try {
    await deleteAdminDigitalAsset(productId);
    setPendingAdminMessage("Digital file removed successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    button.disabled = false;
    window.alert(friendlyAdminDigitalAssetErrorMessage(error));
  }
}

// Milestone 189, brief Part O: admin welcome-gift sample upload. Same
// "re-render the whole page on success" pattern as digital assets
// above — one file per asset key, so upload always means "upload or
// replace".
function friendlyAdminWelcomeGiftErrorMessage(error) {
  if (error instanceof ApiError && error.status === 503) {
    return "Digital file upload is not configured yet. Please finish Supabase Storage setup first.";
  }
  if (error instanceof ApiError && (error.status === 400 || error.status === 404)) {
    return error.message;
  }
  if (error instanceof ApiUnavailableError) {
    return "We could not connect to the admin system right now. Please try again shortly.";
  }
  return "Something went wrong. Please try again shortly.";
}

function setupAdminWelcomeGiftAssets() {
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-welcome-gift-asset-upload-form]");
    if (!form) return;
    event.preventDefault();
    handleAdminWelcomeGiftAssetUploadSubmit(form);
  });

  document.addEventListener("click", (event) => {
    if (event.target.closest('[data-action="welcome-gift-bulk-preview"]')) {
      handleWelcomeGiftBulkPreviewClick(event.target.closest('[data-action="welcome-gift-bulk-preview"]'));
      return;
    }
    if (event.target.closest('[data-action="welcome-gift-bulk-send"]')) {
      handleWelcomeGiftBulkSendClick(event.target.closest('[data-action="welcome-gift-bulk-send"]'));
    }
  });
}

function renderWelcomeGiftBulkPreviewSummary(preview) {
  const guestLine = preview.guestPathAvailable
    ? `<li>Guest checkouts (no account): ${preview.totalDistinctGuestEmails} distinct email(s), ${preview.guestsAlreadySent} already sent, <strong>${preview.guestsEligible} will receive it</strong>.</li>`
    : `<li>Guest checkouts (no account): not available yet on this deployment.</li>`;
  const sampleLine = preview.sampleGuestEmails.length
    ? `<p class="admin-product-form__hint">Sample guest emails: ${preview.sampleGuestEmails.map(escapeHtml).join(", ")}${preview.totalDistinctGuestEmails > preview.sampleGuestEmails.length ? ", ..." : ""}</p>`
    : "";
  const totalEligible = preview.customersEligible + preview.guestsEligible;

  return `
    <ul>
      <li>Customer accounts: ${preview.totalActiveCustomers} total, ${preview.customersAlreadySent} already sent, <strong>${preview.customersEligible} will receive it</strong>.</li>
      ${guestLine}
    </ul>
    ${sampleLine}
    <p><strong>${totalEligible} email(s) will be sent if you click "Send Now".</strong> Anyone already sent is skipped automatically.</p>
  `;
}

async function handleWelcomeGiftBulkPreviewClick(button) {
  const section = button.closest("[data-welcome-gift-bulk-send]");
  const banner = section?.querySelector("[data-welcome-gift-bulk-send-banner]");
  const previewEl = section?.querySelector("[data-welcome-gift-bulk-send-preview]");
  const sendButton = section?.querySelector('[data-action="welcome-gift-bulk-send"]');
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  button.disabled = true;
  const originalLabel = button.textContent;
  button.textContent = "Loading...";

  try {
    const response = await previewWelcomeGiftBulkSend();
    if (previewEl) {
      previewEl.innerHTML = renderWelcomeGiftBulkPreviewSummary(response.data);
      previewEl.hidden = false;
    }
    if (sendButton) sendButton.hidden = false;
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = friendlyAdminWelcomeGiftErrorMessage(error);
      banner.hidden = false;
    }
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

async function handleWelcomeGiftBulkSendClick(button) {
  const section = button.closest("[data-welcome-gift-bulk-send]");
  const banner = section?.querySelector("[data-welcome-gift-bulk-send-banner]");
  const previewEl = section?.querySelector("[data-welcome-gift-bulk-send-preview]");

  if (!window.confirm("This will send real emails to every eligible customer and guest listed above. This cannot be undone. Continue?")) {
    return;
  }

  button.disabled = true;
  const originalLabel = button.textContent;
  button.textContent = "Sending...";

  try {
    const response = await runWelcomeGiftBulkSend();
    const { customersProcessed, guestsProcessed, guestPathAvailable } = response.data;
    if (previewEl) {
      previewEl.innerHTML = `<p class="form-banner form-banner--success">Done. Processed ${customersProcessed} account(s)${guestPathAvailable ? ` and ${guestsProcessed} guest email(s)` : " (guest path unavailable)"}. Anyone already sent was skipped.</p>`;
      previewEl.hidden = false;
    }
    button.hidden = true;
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = friendlyAdminWelcomeGiftErrorMessage(error);
      banner.hidden = false;
    }
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

async function handleAdminWelcomeGiftAssetUploadSubmit(form) {
  if (form.dataset.uploading === "true") return;

  const assetKey = form.dataset.assetKey;
  const banner = form.querySelector("[data-welcome-gift-asset-banner]");
  const fileInput = form.querySelector('input[type="file"]');
  const file = fileInput?.files?.[0];

  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }

  // Client-side validation is a UX convenience only, mirroring
  // adminWelcomeGiftAsset.service.ts — the backend (including the real
  // page-count parse) remains the final authority regardless of what
  // passes here.
  if (!file) {
    if (banner) {
      banner.textContent = "A file is required.";
      banner.hidden = false;
    }
    return;
  }
  if (file.type !== "application/pdf") {
    if (banner) {
      banner.textContent = "Unsupported file type. Only PDF is allowed.";
      banner.hidden = false;
    }
    return;
  }

  form.dataset.uploading = "true";
  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = "Uploading file...";
  }

  try {
    await uploadWelcomeGiftAsset(assetKey, file);
    setPendingAdminMessage("Welcome-gift sample uploaded successfully.");
    rerenderCurrentRoute();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    if (banner) {
      banner.textContent = friendlyAdminWelcomeGiftErrorMessage(error);
      banner.hidden = false;
    }
    form.dataset.uploading = "false";
    if (submitButton) {
      submitButton.disabled = false;
      submitButton.textContent = "Upload File";
    }
  }
}

// Contact/Schools/Wholesale/Distributor forms (see
// components/enquiryForm.js) share one ".demo-form" class (kept for
// its existing CSS/behaviour hooks, even though the form itself is no
// longer a demo) and each carries data-enquiry-type ("CONTACT" /
// "SCHOOL" / "WHOLESALE" / "DISTRIBUTOR") so this one delegated
// handler can submit any of them to POST /api/enquiries.
function setupEnquiryForms() {
  // Milestone 213: contact links and printable downloads are measured
  // here, on their way through; the link itself is never interfered with.
  document.addEventListener("click", (event) => {
    const link = event.target.closest?.("a[href]");
    if (!link) return;
    if (link.dataset.printable) trackPrintableDownload(link.dataset.printable);
    else if (link.href.startsWith("https://wa.me/")) trackContactClick("whatsapp");
    else if (link.href.startsWith("tel:")) trackContactClick("phone");
    else if (link.href.startsWith("mailto:")) trackContactClick("email");
  });

  document.addEventListener("submit", (event) => {
    const form = event.target.closest(".demo-form");
    if (!form) return;

    event.preventDefault();
    handleEnquirySubmit(form);
  });

  document.addEventListener("input", (event) => {
    const form = event.target.closest(".demo-form");
    if (!form || !event.target.name) return;
    clearFieldError(form, event.target.name);
  });
}

function showEnquiryBanner(form, message) {
  const bannerEl = form.querySelector("[data-enquiry-banner]");
  if (!bannerEl) return;

  bannerEl.textContent = message;
  bannerEl.hidden = false;
}

function clearAllEnquiryErrors(form) {
  form.querySelectorAll(".form-field__error").forEach((el) => (el.textContent = ""));
  form.querySelectorAll(".has-error").forEach((el) => el.classList.remove("has-error"));
  form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));

  const bannerEl = form.querySelector("[data-enquiry-banner]");
  if (bannerEl) {
    bannerEl.textContent = "";
    bannerEl.hidden = true;
  }

  const resultEl = form.querySelector(".demo-form__result");
  if (resultEl) resultEl.hidden = true;
}

// Enquiry field names (type/name/email/phone/companyName/message/
// province/estimatedQuantity/...) are already flat, top-level backend
// field names — unlike the checkout form, no field-name mapping table
// is needed here.
function showEnquiryFieldErrors(form, backendErrors) {
  const fieldErrors = {};
  const unmatched = [];

  backendErrors.forEach(({ field, message }) => {
    if (form.querySelector(`[name="${field}"]`)) {
      fieldErrors[field] = message;
    } else {
      unmatched.push(message);
    }
  });

  if (Object.keys(fieldErrors).length > 0) {
    showCheckoutErrors(form, fieldErrors);
  }
  if (unmatched.length > 0) {
    showEnquiryBanner(form, unmatched.join(" "));
  }
}

async function handleEnquirySubmit(form) {
  clearAllEnquiryErrors(form);

  const type = form.dataset.enquiryType;
  const data = Object.fromEntries(new FormData(form).entries());

  const payload = {
    type,
    name: (data.name || "").trim(),
    email: (data.email || "").trim(),
    message: (data.message || "").trim(),
  };
  if ((data.companyName || "").trim()) payload.companyName = data.companyName.trim();
  if ((data.province || "").trim()) payload.province = data.province.trim();
  if (data.estimatedQuantity) {
    const quantity = parseInt(data.estimatedQuantity, 10);
    if (Number.isInteger(quantity)) payload.estimatedQuantity = quantity;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    const response = await submitEnquiry(payload);
    const resultEl = form.querySelector(".demo-form__result");

    if (resultEl) {
      resultEl.textContent = `Thank you. Your enquiry has been received. Reference: ${response.data.id}.`;
      resultEl.hidden = false;
      resultEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    trackEnquiry(type, payload.estimatedQuantity);
    form.reset();
  } catch (error) {
    if (error instanceof ApiUnavailableError) {
      showEnquiryBanner(form, "We could not send your enquiry right now. Please try again shortly.");
    } else if (error instanceof ApiError && error.errors?.length) {
      showEnquiryFieldErrors(form, error.errors);
    } else if (error instanceof ApiError) {
      showEnquiryBanner(form, error.message);
    } else {
      showEnquiryBanner(form, "We could not send your enquiry right now. Please try again shortly.");
    }
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

function updateHeaderCounters() {
  const cartBadge = document.querySelector('[data-badge="cart"]');
  const wishlistBadge = document.querySelector('[data-badge="wishlist"]');

  if (cartBadge) cartBadge.textContent = getCartItemCount();
  if (wishlistBadge) wishlistBadge.textContent = getWishlistCount();
}

let toastTimer = null;

function showToast(message) {
  let toast = document.getElementById("toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "toast";
    toast.className = "toast";
    document.body.appendChild(toast);
  }

  toast.textContent = message;
  toast.classList.add("is-visible");

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("is-visible");
  }, 2500);
}

// Version 7, Milestone 144: product image lightbox — a single,
// lazily-created overlay reused across every product page (same
// "create once on first use, toggle visibility" pattern as
// showToast() above), opened by clicking the product's main image —
// see productDetails.js's own [data-action="view-larger-image"]
// button for the trigger markup.
//
// Version 7, Milestone 144C: the page's gallery and the lightbox now
// share one index per product ([data-gallery]'s own data-current-
// index), read/written by setGalleryIndex() below — arrows,
// thumbnails, lightbox prev/next, lightbox keyboard nav and swipe
// gestures all move through this one function, so the underlying page
// and an open lightbox can never show two different images at once.
let lightboxTriggerEl = null;
let lightboxGalleryEl = null;

function getGalleryImages(galleryEl) {
  try {
    const parsed = JSON.parse(galleryEl.dataset.images || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getGalleryIndex(galleryEl) {
  return Number(galleryEl.dataset.currentIndex || 0);
}

function updateGalleryPageDom(galleryEl, index, images) {
  const current = images[index];
  if (!current) return;

  const mainImg = galleryEl.querySelector(".product-details__main-image");
  if (mainImg) {
    mainImg.src = current.src;
    mainImg.alt = current.alt;
    mainImg.dataset.originalSrc = current.original;
  }

  galleryEl.querySelectorAll(".product-details__thumb-btn").forEach((btn, i) => {
    const isActive = i === index;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-current", String(isActive));
  });
}

function updateLightboxImageDom(images, index) {
  const current = images[index];
  const lightbox = document.getElementById("image-lightbox");
  if (!current || !lightbox || lightbox.hidden) return;
  const img = lightbox.querySelector(".image-lightbox__image");
  img.src = current.lightboxSrc;
  img.alt = current.alt;
}

// The one place any navigation (page arrows, thumbnail click, lightbox
// prev/next, lightbox keyboard, swipe) changes which image is showing.
// Wraps around at either end rather than stopping, so arrow buttons
// never need a disabled state.
function setGalleryIndex(galleryEl, index) {
  const images = getGalleryImages(galleryEl);
  if (images.length === 0) return;
  const normalized = ((index % images.length) + images.length) % images.length;
  galleryEl.dataset.currentIndex = String(normalized);

  updateGalleryPageDom(galleryEl, normalized, images);
  if (lightboxGalleryEl === galleryEl) {
    updateLightboxImageDom(images, normalized);
  }
}

function getOrCreateLightbox() {
  let lightbox = document.getElementById("image-lightbox");
  if (lightbox) return lightbox;

  lightbox = document.createElement("div");
  lightbox.id = "image-lightbox";
  lightbox.className = "image-lightbox";
  lightbox.hidden = true;
  lightbox.innerHTML = `
    <div class="image-lightbox__dialog" role="dialog" aria-modal="true" aria-label="Larger product image">
      <button type="button" class="image-lightbox__close" data-action="close-lightbox" aria-label="Close image">
        <span aria-hidden="true">&times;</span> Close image
      </button>
      <button type="button" class="image-lightbox__nav image-lightbox__nav--prev" data-action="lightbox-prev" aria-label="Previous product image">
        <span aria-hidden="true">&lsaquo;</span>
      </button>
      <img class="image-lightbox__image" src="" alt="" />
      <button type="button" class="image-lightbox__nav image-lightbox__nav--next" data-action="lightbox-next" aria-label="Next product image">
        <span aria-hidden="true">&rsaquo;</span>
      </button>
    </div>
  `;
  document.body.appendChild(lightbox);
  return lightbox;
}

function openLightboxForGallery(galleryEl, triggerEl) {
  const images = getGalleryImages(galleryEl);
  if (images.length === 0) return;

  const lightbox = getOrCreateLightbox();
  lightboxGalleryEl = galleryEl;
  lightboxTriggerEl = triggerEl || null;

  const showNav = images.length > 1;
  lightbox.querySelectorAll(".image-lightbox__nav").forEach((btn) => {
    btn.hidden = !showNav;
  });

  // Must come before updateLightboxImageDom() below — that function
  // deliberately no-ops while the lightbox is still hidden (so
  // setGalleryIndex() calls from page-arrow navigation don't bother
  // touching an invisible lightbox), so opening it has to flip this
  // first or its very first image never gets set.
  lightbox.hidden = false;
  updateLightboxImageDom(images, getGalleryIndex(galleryEl));

  document.body.classList.add("has-lightbox-open");
  lightbox.querySelector(".image-lightbox__close").focus();
}

function closeLightbox() {
  const lightbox = document.getElementById("image-lightbox");
  if (!lightbox || lightbox.hidden) return;

  lightbox.hidden = true;
  document.body.classList.remove("has-lightbox-open");
  lightbox.querySelector(".image-lightbox__image").src = "";
  lightboxGalleryEl = null;

  if (lightboxTriggerEl) {
    lightboxTriggerEl.focus();
    lightboxTriggerEl = null;
  }
}

// Horizontal-swipe support for both the page gallery and an open
// lightbox, sharing one pair of document-level touch listeners rather
// than re-binding per render. `{ passive: true }` throughout — this
// never calls preventDefault, so native vertical scroll/pinch-zoom is
// completely unaffected; a swipe is only ever read after the fact, on
// touchend, from how far and in which direction the finger moved.
const SWIPE_THRESHOLD_PX = 40;
let swipeStartX = null;
let swipeStartY = null;
let swipeGalleryEl = null;

function resolveGalleryForSwipeContainer(container) {
  if (!container) return null;
  if (container.classList.contains("image-lightbox__dialog")) return lightboxGalleryEl;
  return container.closest("[data-gallery]");
}

function setupGallerySwipe() {
  document.addEventListener(
    "touchstart",
    (event) => {
      const container = event.target.closest(".product-details__main-wrap, .image-lightbox__dialog");
      swipeGalleryEl = resolveGalleryForSwipeContainer(container);
      if (!swipeGalleryEl) return;
      const touch = event.touches[0];
      swipeStartX = touch.clientX;
      swipeStartY = touch.clientY;
    },
    { passive: true }
  );

  document.addEventListener(
    "touchend",
    (event) => {
      if (!swipeGalleryEl || swipeStartX === null) return;
      const touch = event.changedTouches[0];
      const deltaX = touch.clientX - swipeStartX;
      const deltaY = touch.clientY - swipeStartY;

      if (Math.abs(deltaX) > SWIPE_THRESHOLD_PX && Math.abs(deltaX) > Math.abs(deltaY)) {
        setGalleryIndex(swipeGalleryEl, getGalleryIndex(swipeGalleryEl) + (deltaX < 0 ? 1 : -1));
      }

      swipeStartX = null;
      swipeStartY = null;
      swipeGalleryEl = null;
    },
    { passive: true }
  );
}

// Deliberately no focus trap loop here — Escape, the close button and
// clicking the backdrop are enough to always get back out, and a
// hand-rolled Tab trap risks stranding keyboard users worse than not
// having one at all.
function setupProductImageLightbox() {
  document.addEventListener("click", (event) => {
    const trigger = event.target.closest('[data-action="view-larger-image"]');
    if (trigger) {
      const galleryEl = trigger.closest("[data-gallery]");
      if (galleryEl) openLightboxForGallery(galleryEl, trigger);
      return;
    }

    const prevBtn = event.target.closest('[data-action="gallery-prev"]');
    if (prevBtn) {
      const galleryEl = prevBtn.closest("[data-gallery]");
      if (galleryEl) setGalleryIndex(galleryEl, getGalleryIndex(galleryEl) - 1);
      return;
    }

    const nextBtn = event.target.closest('[data-action="gallery-next"]');
    if (nextBtn) {
      const galleryEl = nextBtn.closest("[data-gallery]");
      if (galleryEl) setGalleryIndex(galleryEl, getGalleryIndex(galleryEl) + 1);
      return;
    }

    const thumbBtn = event.target.closest('[data-action="gallery-select"]');
    if (thumbBtn) {
      const galleryEl = thumbBtn.closest("[data-gallery]");
      if (galleryEl) setGalleryIndex(galleryEl, Number(thumbBtn.dataset.index));
      return;
    }

    if (event.target.closest('[data-action="lightbox-prev"]')) {
      if (lightboxGalleryEl) setGalleryIndex(lightboxGalleryEl, getGalleryIndex(lightboxGalleryEl) - 1);
      return;
    }

    if (event.target.closest('[data-action="lightbox-next"]')) {
      if (lightboxGalleryEl) setGalleryIndex(lightboxGalleryEl, getGalleryIndex(lightboxGalleryEl) + 1);
      return;
    }

    if (event.target.closest('[data-action="close-lightbox"]')) {
      closeLightbox();
      return;
    }

    // A click landing directly on the lightbox's own full-screen root
    // (never on `.image-lightbox__dialog` or anything inside it) is a
    // click outside the enlarged image — close it.
    if (event.target.id === "image-lightbox") {
      closeLightbox();
    }
  });

  document.addEventListener("keydown", (event) => {
    const lightbox = document.getElementById("image-lightbox");
    if (!lightbox || lightbox.hidden) return;

    if (event.key === "Escape") {
      closeLightbox();
    } else if (event.key === "ArrowRight" && lightboxGalleryEl) {
      setGalleryIndex(lightboxGalleryEl, getGalleryIndex(lightboxGalleryEl) + 1);
    } else if (event.key === "ArrowLeft" && lightboxGalleryEl) {
      setGalleryIndex(lightboxGalleryEl, getGalleryIndex(lightboxGalleryEl) - 1);
    }
  });

  setupGallerySwipe();
}

// Cookie consent banner + preferences modal (Version 7, Milestone
// 171H). Same modal philosophy as the image lightbox above —
// deliberately no hand-rolled Tab focus-trap loop, just Escape/close-
// button/backdrop-click, focus moved to the modal's own close button
// on open and back to whatever triggered it on close.
let cookiePreferencesTriggerEl = null;

function setupCookieConsent() {
  if (needsConsentPrompt()) {
    showCookieBanner();
  }

  document.addEventListener("click", (event) => {
    if (event.target.closest('[data-action="cookie-accept"]')) {
      acceptAllConsent();
      hideCookieBanner();
      closeCookiePreferences();
      return;
    }

    if (event.target.closest('[data-action="cookie-reject"]')) {
      rejectNonEssentialConsent();
      hideCookieBanner();
      closeCookiePreferences();
      return;
    }

    const manageTrigger = event.target.closest('[data-action="cookie-manage"]');
    if (manageTrigger) {
      openCookiePreferences(manageTrigger);
      return;
    }

    if (event.target.closest('[data-action="cookie-save"]')) {
      const analytics = document.getElementById("cookie-category-analytics")?.checked ?? false;
      const marketing = document.getElementById("cookie-category-marketing")?.checked ?? false;
      saveConsent({ analytics, marketing });
      hideCookieBanner();
      closeCookiePreferences();
      return;
    }

    if (event.target.closest('[data-action="cookie-close-preferences"]')) {
      closeCookiePreferences();
      return;
    }

    // A click landing directly on the overlay backdrop (never on the
    // modal dialog itself or anything inside it) closes without saving
    // — same "click outside" convention as the image lightbox.
    if (event.target.hasAttribute("data-cookie-preferences-overlay")) {
      closeCookiePreferences();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (document.querySelector("[data-cookie-preferences-overlay]")) {
      closeCookiePreferences();
    }
  });
}

function showCookieBanner() {
  if (document.querySelector("[data-cookie-consent-banner]")) return;
  document.body.insertAdjacentHTML("beforeend", renderCookieConsentBanner());
}

function hideCookieBanner() {
  document.querySelector("[data-cookie-consent-banner]")?.remove();
}

// Version 7, Milestone 171H: reused by both the banner's own "Manage
// Preferences" button AND the footer's persistent "Cookie Settings"
// link (see components/footer.js) — either one calls this the same
// way, so a customer can change their mind at any time, not just
// during their first visit.
function openCookiePreferences(triggerEl) {
  if (document.querySelector("[data-cookie-preferences-overlay]")) return;
  cookiePreferencesTriggerEl = triggerEl || null;

  document.body.insertAdjacentHTML("beforeend", renderCookiePreferencesModal(getConsent()));
  document.body.classList.add("has-cookie-preferences-open");
  document.querySelector('[data-action="cookie-close-preferences"]')?.focus();
}

function closeCookiePreferences() {
  const overlay = document.querySelector("[data-cookie-preferences-overlay]");
  if (!overlay) return;

  overlay.remove();
  document.body.classList.remove("has-cookie-preferences-open");

  if (cookiePreferencesTriggerEl) {
    cookiePreferencesTriggerEl.focus();
    cookiePreferencesTriggerEl = null;
  }
}

document.addEventListener("DOMContentLoaded", mountApp);
