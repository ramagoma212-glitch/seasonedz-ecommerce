// Milestone 207: mounted at /api/checkout. Token-protected, rate limited.
import { Router } from "express";
import { checkoutStatusHandler, releaseCheckoutHandler } from "../controllers/checkout.controller.js";
import { checkoutStatusRateLimiter } from "../middleware/rateLimit.middleware.js";

const router = Router();

// POST (not GET) so the token travels in the body, never in a URL or log.
router.post("/:orderNumber/status", checkoutStatusRateLimiter, checkoutStatusHandler);
router.post("/:orderNumber/release", checkoutStatusRateLimiter, releaseCheckoutHandler);

export default router;
