// Milestone 209: the API a ChatGPT plugin (hosted on ChatGPT Sites) calls
// from its server code. See services/agentAccess.service.ts for the
// security model and backend/CHATGPT_SITES_M209.md for setup.
//
// - Server-to-server only: any request carrying a browser Origin header
//   is refused, so a key pasted into a web page cannot be used there.
// - Authorization: Bearer <access key>. Unknown, revoked or expired keys
//   get 401; a missing permission gets 403.
// - Every call is written to the audit log, allowed or not (without
//   image data or anything personal).
// - Changes are only ever requests: the owner approves them in Admin.
// - Every response passes through scrubForAgent(): no customer contact
//   details can reach ChatGPT.
import express, { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import {
  AGENT_SCOPES,
  authenticateAgentKey,
  createAgentRequest,
  getRequestForAgent,
  listCouponsForAgent,
  listRequestsForAgent,
  MAX_PENDING_PER_KEY,
  recordAgentAudit,
  requestCoupon,
  type AgentScope,
  type AuthenticatedAgentKey,
} from "../services/agentAccess.service.js";
import { toAgentError } from "../services/agent/agentErrors.js";
import { AGENT_LIMITS, describeActions } from "../services/agent/agentActions.js";
import { AGENT_IMAGE_LIMITS } from "../services/agent/agentImage.js";
import { COUPON_REQUEST_LIMITS } from "../services/agent/agentCoupons.js";
import { scrubForAgent, summariseBodyForAudit } from "../services/agent/agentPrivacy.js";
import {
  AGENT_REPORTS,
  agentCampaignOptions,
  agentGetCampaign,
  agentGetOrder,
  agentGetProduct,
  agentListCampaigns,
  agentListCategories,
  agentListOrders,
  agentListProducts,
  agentRunReport,
} from "../services/agent/agentReads.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      agentKey?: AuthenticatedAgentKey;
    }
  }
}

// The one route that accepts a larger body (an image as base64). app.ts's
// normal 1 MB JSON parser skips it; it is parsed here, after the key has
// been checked, so nobody without a key can send megabytes.
export const AGENT_IMAGE_REQUEST_PATH = "/api/agent/v1/product-images/requests";

const router = Router();

router.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.headers.origin) {
    sendError(res, { message: "This API only accepts calls from server code, not from a browser.", statusCode: 403 });
    return;
  }
  next();
});

router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const key = await authenticateAgentKey(req.headers.authorization);
    if (!key) {
      await recordAgentAudit({ actor: "unknown", action: `${req.method} ${req.path}`.slice(0, 100), outcome: "DENIED", detail: { reason: "missing, unknown, revoked or expired key" }, ipAddress: req.ip });
      sendError(res, { message: "A valid Seasonedz access key is required.", statusCode: 401 });
      return;
    }
    req.agentKey = key;
    next();
  } catch (error) {
    next(error);
  }
});

router.use(
  rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `agent:${req.agentKey?.id ?? "none"}`,
    handler: (_req, res) => sendError(res, { message: "Too many requests from this key. Try again in a minute.", statusCode: 429 }),
  })
);

const imageBodyParser = express.json({ limit: "8mb" });
function parseImageBody(req: Request, res: Response, next: NextFunction) {
  imageBodyParser(req, res, (error?: unknown) => {
    if (error) {
      const tooLarge = (error as { type?: string }).type === "entity.too.large";
      sendError(res, { message: tooLarge ? "The image is too large. Send at most 5 MB." : "Request body must be valid JSON.", statusCode: tooLarge ? 413 : 400 });
      return;
    }
    next();
  });
}

function handle(scope: AgentScope | null, action: string, work: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const key = req.agentKey!;
    const audit = { keyId: key.id, actor: `key:${key.name}`, action, ipAddress: req.ip };
    if (scope && !key.scopes.includes(scope)) {
      await recordAgentAudit({ ...audit, outcome: "DENIED", detail: { reason: `missing permission ${scope}` } });
      sendError(res, { message: `This key does not have the "${scope}" permission.`, statusCode: 403 });
      return;
    }
    const isWrite = req.method !== "GET";
    try {
      const data = scrubForAgent(await work(req));
      const requestId = (data as { requestId?: string } | null)?.requestId ?? null;
      await recordAgentAudit({ ...audit, outcome: "OK", target: requestId, detail: isWrite ? (summariseBodyForAudit(req.body ?? null) as object) : undefined });
      sendSuccess(res, { message: "OK", data });
    } catch (error) {
      const known = toAgentError(error);
      if (known) {
        await recordAgentAudit({ ...audit, outcome: "DENIED", detail: { reason: known.message, request: summariseBodyForAudit(req.body ?? null) as object } });
        sendError(res, { message: known.message, statusCode: known.statusCode });
        return;
      }
      await recordAgentAudit({ ...audit, outcome: "ERROR" });
      next(error);
    }
  };
}

const q = (req: Request) => req.query as Record<string, unknown>;
const p = (req: Request, name: string) => String(req.params[name] ?? "");

router.get("/me", handle(null, "connection.check", async (req) => ({ key: req.agentKey!.name, permissions: req.agentKey!.scopes, service: "Seasonedz Group", approvals: "Changes are requests until the owner approves them in Seasonedz Admin > ChatGPT." })));
router.get(
  "/capabilities",
  handle(null, "capabilities", async (req) => ({
    yourPermissions: req.agentKey!.scopes,
    permissions: AGENT_SCOPES,
    requestTypes: describeActions(),
    reports: Object.fromEntries(Object.entries(AGENT_REPORTS).map(([name, r]) => [name, r.description])),
    limits: { ...AGENT_LIMITS, coupons: COUPON_REQUEST_LIMITS, images: AGENT_IMAGE_LIMITS, pendingRequestsPerKey: MAX_PENDING_PER_KEY, requestLifetimeHours: 24 },
    neverAvailable: ["refunds", "payment confirmation", "courier bookings and settings", "delivery fees", "administrator accounts", "customer contact details", "deleting anything"],
  }))
);

// Requests (changes waiting for the owner's approval).
router.post("/requests", handle(null, "requests.create", (req) => createAgentRequest(req.agentKey!, (req.body ?? {}).type, (req.body ?? {}).data)));
router.post(AGENT_IMAGE_REQUEST_PATH.replace("/api/agent/v1", ""), parseImageBody, handle("catalogue:request", "images.request", (req) => createAgentRequest(req.agentKey!, "ADD_PRODUCT_IMAGE", req.body)));
router.get("/requests", handle(null, "requests.list", (req) => listRequestsForAgent(req.agentKey!, q(req).status)));
router.get("/requests/:id", handle(null, "requests.get", (req) => getRequestForAgent(req.agentKey!, p(req, "id"))));

// Coupons.
router.get("/coupons", handle("coupons:read", "coupons.list", () => listCouponsForAgent()));
router.post("/coupons/requests", handle("coupons:request", "coupons.request", (req) => requestCoupon(req.agentKey!, req.body)));

// Catalogue.
router.get("/products", handle("catalogue:read", "products.list", (req) => agentListProducts(q(req))));
router.get("/products/:ref", handle("catalogue:read", "products.get", (req) => agentGetProduct(p(req, "ref"), req.agentKey!.scopes)));
router.get("/categories", handle("catalogue:read", "categories.list", () => agentListCategories()));

// Orders (never customer contact details).
router.get("/orders", handle("orders:read", "orders.list", (req) => agentListOrders(q(req))));
router.get("/orders/:orderNumber", handle("orders:read", "orders.get", (req) => agentGetOrder(p(req, "orderNumber"))));

// Reports.
router.get("/reports/:name", handle("reports:read", "reports.get", (req) => agentRunReport(p(req, "name"), q(req))));

// Promotional campaign briefs.
router.get("/campaigns", handle("campaigns:read", "campaigns.list", (req) => agentListCampaigns(q(req))));
router.get("/campaigns/options", handle("campaigns:read", "campaigns.options", () => agentCampaignOptions()));
router.get("/campaigns/:id", handle("campaigns:read", "campaigns.get", (req) => agentGetCampaign(p(req, "id"))));

export default router;
