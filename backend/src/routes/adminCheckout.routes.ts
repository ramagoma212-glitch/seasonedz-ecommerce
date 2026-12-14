// Milestone 207: mounted at /api/admin/checkout.
import { Router } from "express";
import { UserRole } from "@prisma/client";
import { requireAdminAuth } from "../middleware/requireAdminAuth.middleware.js";
import { requireAdminRole } from "../middleware/requireAdminRole.middleware.js";
import {
  acceptPaymentExceptionHandler,
  confirmAttemptNotPaidHandler,
  getCheckoutSettingsHandler,
  listAbandonedCheckoutsHandler,
  listPaymentExceptionsHandler,
  orderCheckoutDetailHandler,
  resolvePaymentExceptionHandler,
  setTestOrderHandler,
  updateCheckoutSettingsHandler,
  verifyPayfastLookupHandler,
} from "../controllers/adminCheckout.controller.js";

const router = Router();
router.use(requireAdminAuth);
const adminOnly = requireAdminRole(UserRole.ADMIN);

router.get("/settings", getCheckoutSettingsHandler);
router.patch("/settings", adminOnly, updateCheckoutSettingsHandler);
router.post("/payfast-lookup/verify", adminOnly, verifyPayfastLookupHandler);

router.get("/exceptions", listPaymentExceptionsHandler);
router.post("/exceptions/:id/accept", adminOnly, acceptPaymentExceptionHandler);
router.post("/exceptions/:id/resolve", adminOnly, resolvePaymentExceptionHandler);

router.post("/attempts/:reference/not-paid", adminOnly, confirmAttemptNotPaidHandler);
router.get("/abandoned", listAbandonedCheckoutsHandler);

router.get("/orders/:orderNumber", orderCheckoutDetailHandler);
router.post("/orders/:orderNumber/test-order", adminOnly, setTestOrderHandler);

export default router;
