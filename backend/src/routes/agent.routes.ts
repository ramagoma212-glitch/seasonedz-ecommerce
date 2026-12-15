// Milestone 209: the API a ChatGPT plugin (hosted on ChatGPT Sites) calls
// from its server code. See services/agentAccess.service.ts for the
// security model and backend/CHATGPT_SITES_POC_M209.md for setup.
//
// - Server-to-server only: any request carrying a browser Origin header
//   is refused, so a key pasted into a web page cannot be used there.
// - Authorization: Bearer <access key>. Unknown, revoked or expired keys
//   get 401; a missing permission gets 403.
// - Every call is written to the audit log, allowed or not.
// - Changes are only ever requests: the owner approves them in Admin.
import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import { AgentAccessError, authenticateAgentKey, getRequestForAgent, listCouponsForAgent, recordAgentAudit, requestCoupon, type AgentScope, type AuthenticatedAgentKey } from "../services/agentAccess.service.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      agentKey?: AuthenticatedAgentKey;
    }
  }
}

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
      await recordAgentAudit({ actor: "unknown", action: `${req.method} ${req.path}`, outcome: "DENIED", detail: { reason: "missing, unknown, revoked or expired key" }, ipAddress: req.ip });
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

function handle(scope: AgentScope | null, action: string, work: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const key = req.agentKey!;
    const audit = { keyId: key.id, actor: `key:${key.name}`, action, ipAddress: req.ip };
    if (scope && !key.scopes.includes(scope)) {
      await recordAgentAudit({ ...audit, outcome: "DENIED", detail: { reason: `missing permission ${scope}` } });
      sendError(res, { message: `This key does not have the "${scope}" permission.`, statusCode: 403 });
      return;
    }
    try {
      const data = await work(req);
      await recordAgentAudit({ ...audit, outcome: "OK", target: (data as { requestId?: string })?.requestId ?? null, detail: action === "coupons.request" ? { request: req.body ?? null } : undefined });
      sendSuccess(res, { message: "OK", data });
    } catch (error) {
      if (error instanceof AgentAccessError) {
        await recordAgentAudit({ ...audit, outcome: "DENIED", detail: { reason: error.message, request: req.body ?? null } });
        sendError(res, { message: error.message, statusCode: error.statusCode });
        return;
      }
      await recordAgentAudit({ ...audit, outcome: "ERROR" });
      next(error);
    }
  };
}

router.get("/me", handle(null, "connection.check", async (req) => ({ key: req.agentKey!.name, permissions: req.agentKey!.scopes, service: "Seasonedz Group", approvals: "Changes are requests until the owner approves them in Seasonedz Admin > ChatGPT." })));
router.get("/coupons", handle("coupons:read", "coupons.list", () => listCouponsForAgent()));
router.post("/coupons/requests", handle("coupons:request", "coupons.request", (req) => requestCoupon(req.agentKey!, req.body)));
router.get("/requests/:id", handle(null, "requests.get", (req) => getRequestForAgent(req.agentKey!, String(req.params.id ?? ""))));

export default router;
