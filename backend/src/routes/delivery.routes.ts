// Milestone 205: public delivery settings — mirrors preorder.routes.ts
// exactly. Deliberately no auth middleware at all, unlike
// adminDelivery.routes.ts.

import { Router } from "express";
import { getLockerAvailabilityHandler, getPublicDeliverySettingsHandler, searchLockersHandler } from "../controllers/delivery.controller.js";
import { lockerSearchRateLimiter } from "../middleware/rateLimit.middleware.js";
import { publicCache } from "../middleware/publicCache.middleware.js";
import { requestTimingMiddleware } from "../utils/serverTiming.js";

const router = Router();

router.use(publicCache(60));
router.use(requestTimingMiddleware);

router.get("/settings", getPublicDeliverySettingsHandler);
router.get("/lockers/availability", getLockerAvailabilityHandler);
router.get("/lockers", lockerSearchRateLimiter, searchLockersHandler);

export default router;
