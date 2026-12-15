// Version 7, Milestones 59 & 63: admin dashboard routes. Mounted at
// /api/admin in routes/index.ts (after /api/admin/auth, so the more
// specific auth router always matches auth requests first).
//
// requireAdminAuth is applied once, at the router level, rather than
// per-handler — the same discipline VERSION_7_ADMIN_DASHBOARD_PLAN.md
// calls for, so a route added later under this router can never
// accidentally ship unauthenticated.
//
// Every route was a GET until Milestone 63, which added order status
// update, and Milestone 66, which adds product create/edit. Still no
// DELETE route touches a Product row itself (see
// VERSION_7_PRODUCT_MANAGEMENT_PLAN.md Section 5 — ARCHIVED status is
// the safe alternative to deleting a product) — Milestone 74's
// DELETE .../images/:imageId only ever removes one ProductImage row.
//
// Route order matters for the /products family: "/products/low-stock"
// (a literal path, Milestone 59) must stay registered before
// "/products/:id" (a wildcard, Milestone 66), otherwise Express would
// match a request for "/products/low-stock" against the wildcard route
// first, treating "low-stock" as if it were a product id.

import { Router } from "express";
import { requireAdminAuth } from "../middleware/requireAdminAuth.middleware.js";
import { courierChecksRateLimiter, courierTestQuoteRateLimiter } from "../middleware/rateLimit.middleware.js";
import {
  courierCheckPickupPointsHandler,
  courierCheckTrackingHandler,
  courierCheckWaybillHandler,
  courierChecksOverviewHandler,
  courierTrackingModeHandler,
  courierAutomationReleaseHandler,
  courierCheckoutLockersPreviewHandler,
  courierLockerSelectionPreviewHandler,
} from "../controllers/adminCourierChecks.controller.js";
import { listProductCostsHandler, profitReportHandler, updateProductCostHandler, updateVariantCostHandler } from "../controllers/adminProfitability.controller.js";
import {
  analyticsCheckoutHandler,
  analyticsDeliveryHandler,
  analyticsMarketingHandler,
  analyticsOverviewHandler,
  analyticsProductsHandler,
  analyticsSalesHandler,
  analyticsStatusHandler,
  analyticsWeeklyHandler,
  createAdSpendHandler,
  deleteAdSpendHandler,
  listAdSpendHandler,
  updateAdSpendHandler,
} from "../controllers/adminAnalytics.controller.js";
import { agentOverviewHandler, agentRequestFileHandler, approveAgentRequestHandler, createAgentKeyHandler, rejectAgentRequestHandler, revokeAgentKeyHandler } from "../controllers/adminAgent.controller.js";
import {
  getDashboardHandler,
  getLowStockProductsHandler,
  getOrderDetailHandler,
  listEnquiriesHandler,
  listOrdersHandler,
} from "../controllers/adminDashboard.controller.js";
import { getOrderStatusHistoryHandler, updateOrderStatusHandler } from "../controllers/adminOrderStatus.controller.js";
import { updateShippingHandler } from "../controllers/adminShipping.controller.js";
import { confirmManualPaymentHandler } from "../controllers/adminPaymentConfirmation.controller.js";
import {
  adminLockerSearchHandler,
  bookCourierShipmentHandler,
  courierCostReportHandler,
  courierWaybillHandler,
  courierTestQuoteHandler,
  createPackagingProfileHandler,
  getCourierQuoteHandler,
  getCourierSettingsHandler,
  listPackagingProfilesHandler,
  markReadyForCollectionHandler,
  reconcileBookingHandler,
  recordParcelHandler,
  setOrderLockerHandler,
  updateCourierSettingsHandler,
  updatePackagingProfileHandler,
  listProductMeasurementsHandler,
  recalculatePackagingHandler,
  parcelAllocationHandler,
  updateProductMeasurementsHandler,
  updateVariantMeasurementsHandler,
} from "../controllers/adminCourier.controller.js";
import {
  createAdminProductHandler,
  getAdminProductHandler,
  listAdminProductsHandler,
  updateAdminProductHandler,
} from "../controllers/adminProduct.controller.js";
import {
  deleteAdminProductImageHandler,
  listAdminProductImagesHandler,
  updateAdminProductImageHandler,
  uploadAdminProductImageHandler,
  uploadProductImageMiddleware,
  deleteAdminVariantImageHandler,
  listAdminVariantImagesHandler,
  updateAdminVariantImageHandler,
  uploadAdminVariantImageHandler,
} from "../controllers/adminProductImage.controller.js";
import {
  deleteAdminDigitalAssetHandler,
  getAdminDigitalAssetHandler,
  uploadAdminDigitalAssetHandler,
  uploadDigitalAssetMiddleware,
} from "../controllers/adminDigitalAsset.controller.js";
import { approveReviewHandler, listAdminReviewsHandler, rejectReviewHandler } from "../controllers/adminProductReview.controller.js";
import { getNotificationHandler, listNotificationsHandler } from "../controllers/adminNotification.controller.js";
import {
  createVariantHandler,
  generateVariationsHandler,
  removeVariantHandler,
  updateVariantHandler,
} from "../controllers/adminProductVariant.controller.js";

const router = Router();

router.use(requireAdminAuth);

router.get("/dashboard", getDashboardHandler);
router.get("/orders", listOrdersHandler);
router.get("/orders/:orderNumber", getOrderDetailHandler);
router.patch("/orders/:orderNumber/status", updateOrderStatusHandler);
router.get("/orders/:orderNumber/status-history", getOrderStatusHistoryHandler);
// Version 7, Milestone 106: manual shipping update — see
// adminShipping.service.ts's own header comment for why
// Order.fulfilmentStatus and Shipping.status are written together.
// No courier API is called anywhere behind this route.
router.patch("/orders/:orderNumber/shipping", updateShippingHandler);
// Version 7, Milestone 172B.6: manual payment confirmation for Bank
// Transfer/Cash on Delivery orders — see
// adminPaymentConfirmation.service.ts's own header comment. PayFast
// payment state is never touched by this route; it comes exclusively
// from the verified PayFast ITN in payfast.service.ts.
router.patch("/orders/:orderNumber/confirm-payment", confirmManualPaymentHandler);
// Version 7, Milestone 108: admin-only Courier Guy RATE QUOTE only —
// see courierGuy.service.ts's own header comment for why no booking/
// shipment endpoint is ever called from here. Never mutates the order,
// shipping, or payment; POST only because a quote request carries
// parcel dimensions in its body, not because anything is created.
router.post("/orders/:orderNumber/courier/quote", getCourierQuoteHandler);
// Version 7, Milestone 112: admin-only Courier Guy BOOKING — gated
// behind COURIER_GUY_BOOKING_ENABLED (defaults false) in addition to
// COURIER_GUY_ENABLED; see courierGuy.service.ts's own header comment.
// Only ever calls POST /shipments — never a label/waybill endpoint.
router.post("/orders/:orderNumber/courier/book", bookCourierShipmentHandler);
// Milestone 206: fulfilment workflow around the courier integration.
router.post("/orders/:orderNumber/fulfilment/parcel", recordParcelHandler);
router.post("/orders/:orderNumber/fulfilment/auto-packaging", recalculatePackagingHandler);
router.post("/orders/:orderNumber/fulfilment/parcel-allocation", parcelAllocationHandler);
router.post("/orders/:orderNumber/fulfilment/ready-for-collection", markReadyForCollectionHandler);
router.post("/orders/:orderNumber/courier/reconcile", reconcileBookingHandler);
router.post("/orders/:orderNumber/courier/locker", setOrderLockerHandler);
router.get("/orders/:orderNumber/courier/waybill", courierWaybillHandler);
router.get("/courier/lockers", adminLockerSearchHandler);
// Milestone 206.5: owner/admin test quote (POST /rates only, nothing stored).
router.post("/courier/test-quote", courierTestQuoteRateLimiter, courierTestQuoteHandler);
// Milestone 206.8: owner courier checks (ADMIN role only, checked in the
// controller). Read-only GETs to Courier Guy; no shipment is ever created.
router.get("/courier/checks", courierChecksOverviewHandler);
router.get("/courier/checks/pickup-points", courierChecksRateLimiter, courierCheckPickupPointsHandler);
router.get("/courier/checks/waybill", courierChecksRateLimiter, courierCheckWaybillHandler);
router.get("/courier/checks/tracking", courierChecksRateLimiter, courierCheckTrackingHandler);
router.put("/courier/checks/tracking-mode", courierTrackingModeHandler);
// Milestone 206.13: release or pause automatic booking (ADMIN only).
router.put("/courier/automation", courierAutomationReleaseHandler);
router.get("/courier/checks/checkout-lockers", courierChecksRateLimiter, courierCheckoutLockersPreviewHandler);
router.post("/courier/checks/locker-selection", courierChecksRateLimiter, courierLockerSelectionPreviewHandler);
router.get("/courier/settings", getCourierSettingsHandler);
router.put("/courier/settings", updateCourierSettingsHandler);
router.get("/courier/packaging-profiles", listPackagingProfilesHandler);
router.post("/courier/packaging-profiles", createPackagingProfileHandler);
router.put("/courier/packaging-profiles/:id", updatePackagingProfileHandler);
router.get("/courier/costs", courierCostReportHandler);
// Milestone 206.7: internal product costs and profit (ADMIN role only,
// checked in the controller). Customer prices are never changed here.
router.get("/profitability/costs", listProductCostsHandler);
router.put("/profitability/costs/products/:id", updateProductCostHandler);
router.put("/profitability/costs/variants/:id", updateVariantCostHandler);
router.get("/profitability/report", profitReportHandler);
// Milestone 208: business analytics (ADMIN role only, checked in the
// controller). Read-only apart from manual advertising spend entries.
// Documented for future reporting tools in backend/ANALYTICS_M208.md.
router.get("/analytics/status", analyticsStatusHandler);
router.get("/analytics/overview", analyticsOverviewHandler);
router.get("/analytics/sales", analyticsSalesHandler);
router.get("/analytics/products", analyticsProductsHandler);
router.get("/analytics/marketing", analyticsMarketingHandler);
router.get("/analytics/checkout", analyticsCheckoutHandler);
router.get("/analytics/delivery", analyticsDeliveryHandler);
router.get("/analytics/weekly", analyticsWeeklyHandler);
router.get("/analytics/ad-spend", listAdSpendHandler);
router.post("/analytics/ad-spend", createAdSpendHandler);
router.put("/analytics/ad-spend/:id", updateAdSpendHandler);
router.delete("/analytics/ad-spend/:id", deleteAdSpendHandler);
// Milestone 209: ChatGPT connection (ADMIN role only, checked in the controller).
router.get("/agent", agentOverviewHandler);
router.post("/agent/keys", createAgentKeyHandler);
router.post("/agent/keys/:id/revoke", revokeAgentKeyHandler);
router.post("/agent/requests/:id/approve", approveAgentRequestHandler);
router.post("/agent/requests/:id/reject", rejectAgentRequestHandler);
router.get("/agent/requests/:id/file", agentRequestFileHandler);
router.get("/courier/product-measurements", listProductMeasurementsHandler);
router.put("/courier/product-measurements/products/:id", updateProductMeasurementsHandler);
router.put("/courier/product-measurements/variants/:id", updateVariantMeasurementsHandler);
router.get("/enquiries", listEnquiriesHandler);
router.get("/products", listAdminProductsHandler);
router.post("/products", createAdminProductHandler);
router.get("/products/low-stock", getLowStockProductsHandler);
router.get("/products/:id", getAdminProductHandler);
router.patch("/products/:id", updateAdminProductHandler);
// Version 7, Milestone 69: image sub-routes. No route-ordering
// conflict with "/products/:id" above — these have one more path
// segment, so Express only matches them against a request that
// actually includes "/images". Milestone 74 adds DELETE — single
// image only, never bulk, never the product itself.
router.get("/products/:id/images", listAdminProductImagesHandler);
router.post("/products/:id/images", uploadProductImageMiddleware, uploadAdminProductImageHandler);
router.patch("/products/:id/images/:imageId", updateAdminProductImageHandler);
router.delete("/products/:id/images/:imageId", deleteAdminProductImageHandler);
// Version 7, Milestone 152: digital-asset (file) sub-routes for DIGITAL
// products — one file per product, so no separate :assetId in the URL
// (see adminDigitalAsset.service.ts's own comment on the unique
// productId). Uploading again always replaces the existing file.
router.get("/products/:id/digital-asset", getAdminDigitalAssetHandler);
router.post("/products/:id/digital-asset", uploadDigitalAssetMiddleware, uploadAdminDigitalAssetHandler);
router.delete("/products/:id/digital-asset", deleteAdminDigitalAssetHandler);
// Milestone 188: variant sub-routes. Same "one more path segment, no
// ordering conflict with /products/:id" reasoning as /images above.
// generateVariations is POST (it can create rows) but idempotent to
// re-call — it only ever adds missing option-value combinations.
router.post("/products/:id/variants/generate", generateVariationsHandler);
router.post("/products/:id/variants", createVariantHandler);
router.patch("/products/:id/variants/:variantId", updateVariantHandler);
router.delete("/products/:id/variants/:variantId", removeVariantHandler);
// Milestone 197: variant image sub-routes — one more path segment
// again, same no-ordering-conflict reasoning as /images and /variants
// above. The service layer verifies variantId genuinely belongs to
// product :id on every one of these (never trusted from the URL alone).
router.get("/products/:id/variants/:variantId/images", listAdminVariantImagesHandler);
router.post("/products/:id/variants/:variantId/images", uploadProductImageMiddleware, uploadAdminVariantImageHandler);
router.patch("/products/:id/variants/:variantId/images/:imageId", updateAdminVariantImageHandler);
router.delete("/products/:id/variants/:variantId/images/:imageId", deleteAdminVariantImageHandler);
// Version 7, Milestone 171C: review moderation only (approve/reject an
// existing PENDING review) — no route anywhere lets an admin create a
// review. See adminProductReview.service.ts's own header comment.
router.get("/reviews", listAdminReviewsHandler);
router.patch("/reviews/:id/approve", approveReviewHandler);
router.patch("/reviews/:id/reject", rejectReviewHandler);
// Version 7, Milestone 174B: read-only Notification outbox visibility —
// see adminNotification.service.ts's own header comment for why this
// is backend-only this milestone (no admin frontend page yet).
router.get("/notifications", listNotificationsHandler);
router.get("/notifications/:id", getNotificationHandler);

export default router;
