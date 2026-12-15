// All API routes mount here, and this router mounts at /api in app.ts —
// so this file becomes the single place to see every route group that
// exists (e.g. /api/health). New route groups (products, orders, etc.
// in later milestones) get added here the same way.

import { Router } from "express";
import healthRoutes from "./health.routes.js";
import productRoutes from "./product.routes.js";
import categoryRoutes from "./category.routes.js";
import orderRoutes from "./order.routes.js";
import enquiryRoutes from "./enquiry.routes.js";
import paymentRoutes from "./payment.routes.js";
import checkoutRoutes from "./checkout.routes.js";
import adminCheckoutRoutes from "./adminCheckout.routes.js";
import adminAuthRoutes from "./adminAuth.routes.js";
import adminDashboardRoutes from "./adminDashboard.routes.js";
import agentRoutes from "./agent.routes.js";
import customerRoutes from "./customer.routes.js";
import downloadsRoutes from "./downloads.routes.js";
import newsletterRoutes from "./newsletter.routes.js";
import socialAuthRoutes from "./socialAuth.routes.js";
import adminAffiliateRoutes from "./adminAffiliate.routes.js";
import adminReferralsRoutes from "./adminReferrals.routes.js";
import adminAffiliateApplicationsRoutes from "./adminAffiliateApplications.routes.js";
import referralsRoutes from "./referrals.routes.js";
import courierWebhookRoutes from "./courierWebhook.routes.js";
import checkoutIntentRoutes from "./checkoutIntent.routes.js";
import contentStudioRoutes from "./contentStudio.routes.js";
import adminUsersRoutes from "./adminUsers.routes.js";
import adminPreorderRoutes from "./adminPreorder.routes.js";
import preorderRoutes from "./preorder.routes.js";
import welcomeGiftRoutes from "./welcomeGift.routes.js";
import adminWelcomeGiftRoutes from "./adminWelcomeGift.routes.js";
import couponRoutes from "./coupon.routes.js";
import adminCouponRoutes from "./adminCoupon.routes.js";
import deliveryRoutes from "./delivery.routes.js";
import adminDeliveryRoutes from "./adminDelivery.routes.js";
import adminOutreachContactRoutes from "./adminOutreachContact.routes.js";
import adminOutreachQuotationRoutes from "./adminOutreachQuotation.routes.js";
import adminOutreachCampaignRoutes from "./adminOutreachCampaign.routes.js";
import outreachUnsubscribeRoutes from "./outreachUnsubscribe.routes.js";

const router = Router();

router.use("/health", healthRoutes);
router.use("/preorder", preorderRoutes);
router.use("/delivery", deliveryRoutes);
router.use("/products", productRoutes);
router.use("/categories", categoryRoutes);
router.use("/orders", orderRoutes);
router.use("/enquiries", enquiryRoutes);
router.use("/payments", paymentRoutes);
// Milestone 207: provisional checkout status and "try again".
router.use("/checkout", checkoutRoutes);
// Version 7, Milestone 58: admin auth — login/logout/me.
router.use("/admin/auth", adminAuthRoutes);
// Milestone 207: checkout lifecycle settings, payment exceptions, abandoned checkouts.
router.use("/admin/checkout", adminCheckoutRoutes);
// Version 7, Milestone 59: read-only admin dashboard (overview, order
// list/detail, enquiry list, low-stock products). Every route here is
// a GET, protected end-to-end by requireAdminAuth (applied at the
// router level in adminDashboard.routes.ts) — no write/mutation admin
// route exists anywhere under /api/admin yet.
router.use("/admin", adminDashboardRoutes);
// Milestone 209: ChatGPT connection (access-key authenticated, server-to-server only).
router.use("/agent/v1", agentRoutes);
// Version 7, Milestone 127: customer auth backend foundation —
// register/login/logout/me only, no order history yet, and not linked
// from any public frontend page yet. Fully separate from adminAuth
// above — see customerAuth.service.ts's own header comment.
router.use("/customers", customerRoutes);
// Version 7, Milestone 152: guest secure-token digital download access
// — deliberately public (see downloads.routes.ts's own comment).
router.use("/downloads", downloadsRoutes);
// Version 7, Milestone 168F: homepage newsletter signup — public,
// unauthenticated, write-only, same shape as /enquiries above.
router.use("/newsletter", newsletterRoutes);
// Version 7, Milestone 171F: Google/Facebook/Apple social sign-in —
// fully additive to customerAuth above, ends in the exact same
// customer_session cookie. See socialAuth.routes.ts.
router.use("/auth", socialAuthRoutes);
// Version 7, Milestone 172B: admin affiliate-product management —
// requireAdminAuth applied at the router level, see
// adminAffiliate.routes.ts's own header comment. No public affiliate
// route is mounted anywhere yet; that's Milestone 172C.
router.use("/admin/affiliate", adminAffiliateRoutes);
// Version 7, Milestone 172B.3: Seasonedz's own affiliate/referral
// programme — fully separate router/path from /admin/affiliate above.
// requireAdminAuth applied at the router level, see
// adminReferrals.routes.ts's own header comment.
router.use("/admin/referrals", adminReferralsRoutes);
router.use("/admin/delivery-settings", adminDeliveryRoutes);
// Milestone 197: admin-managed coupon codes — requireAdminAuth applied
// at the router level, see adminCoupon.routes.ts's own header comment.
// /coupons (public, preview-only) is a completely separate router/path.
router.use("/admin/coupons", adminCouponRoutes);
router.use("/coupons", couponRoutes);
// Milestone 198: B2B outreach — requireAdminAuth applied at each admin
// router's own level (see adminOutreachContact.routes.ts/
// adminOutreachCampaign.routes.ts's own header comments). /outreach
// (public, unsubscribe-only) is a completely separate router/path —
// the same "admin surface and its one public counterpart, two
// routers" pattern /coupons above already established.
router.use("/admin/outreach/contacts", adminOutreachContactRoutes);
router.use("/admin/outreach/quotations", adminOutreachQuotationRoutes);
router.use("/admin/outreach/campaigns", adminOutreachCampaignRoutes);
router.use("/outreach", outreachUnsubscribeRoutes);
// Version 7, Milestone 176: affiliate application/document review —
// upgrades ONLY the onboarding process; the existing /admin/referrals
// Affiliate management above is completely unchanged. Fully separate
// router/path, same requireAdminAuth-at-the-router-level discipline.
router.use("/admin/affiliate-applications", adminAffiliateApplicationsRoutes);
// Version 7, Milestone 172B.4: public, unauthenticated referral
// capture/preview — the live checkout-facing counterpart to the
// admin-only /admin/referrals above. See referrals.routes.ts's own
// header comment for why these stay two fully separate routers.
router.use("/referrals", referralsRoutes);
// Version 7, Milestone 173: inbound Courier Guy (ShipLogic) tracking
// webhook. Deliberately its own top-level "/webhooks" group (not
// nested under /admin or /customers) — a server-to-server callback,
// same category as PayFast's own /payments/payfast/notify. See
// courierWebhook.controller.ts for the full security model.
router.use("/webhooks", courierWebhookRoutes);
// Version 7, Milestone 174C: abandoned checkout recovery — public,
// unauthenticated. See checkoutIntent.routes.ts's own header comment.
router.use("/checkout-intent", checkoutIntentRoutes);
// Content Studio Phase 2: Brand Knowledge Foundation only — no
// campaign/generation/publishing route exists anywhere yet. Fully
// additive; every route above it is completely unaffected. See
// contentStudio.routes.ts's own header comment.
router.use("/admin/content-studio", contentStudioRoutes);
// Milestone 179, Part G: ADMIN-only admin-user management (invite,
// role change, activate/deactivate) — requireAdminAuth AND
// requireAdminRole(ADMIN) both applied at the router level, see
// adminUsers.routes.ts's own header comment.
router.use("/admin/users", adminUsersRoutes);
// Milestone 181, Part D: preorder programme settings — GET reachable by
// any authenticated admin, PATCH ADMIN-only. See
// adminPreorder.routes.ts's own header comment.
router.use("/admin/preorder", adminPreorderRoutes);
// Milestone 189: welcome-gift downloads — public, unauthenticated,
// token-gated. See welcomeGift.routes.ts's own header comment.
router.use("/welcome-gift", welcomeGiftRoutes);
// Milestone 189: admin upload/activation of the three fixed
// welcome-gift sample PDFs — requireAdminAuth applied at the router
// level, see adminWelcomeGift.routes.ts's own header comment.
router.use("/admin/welcome-gift", adminWelcomeGiftRoutes);

export default router;
