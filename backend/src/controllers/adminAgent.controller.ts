// Milestone 209: ChatGPT connection, Admin side. ADMIN role only: create
// and revoke access keys, approve or reject requested changes, read the
// audit log.
import type { NextFunction, Request, Response } from "express";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import { AGENT_SCOPES, AgentAccessError, COUPON_REQUEST_LIMITS, approveAgentRequest, createAgentKey, getAgentRequestFile, listAgentAudit, listAgentKeys, listAgentRequests, rejectAgentRequest, revokeAgentKey } from "../services/agentAccess.service.js";
import { AGENT_LIMITS, describeActions } from "../services/agent/agentActions.js";

function adminOnly(work: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.adminUser) {
        sendError(res, { message: "Authentication required.", statusCode: 401 });
        return;
      }
      if (req.adminUser.role !== "ADMIN") {
        sendError(res, { message: "Only an admin can manage the ChatGPT connection.", statusCode: 403 });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      await work(req, res);
    } catch (error) {
      if (error instanceof AgentAccessError) {
        sendError(res, { message: error.message, statusCode: error.statusCode });
        return;
      }
      next(error);
    }
  };
}

export const agentOverviewHandler = adminOnly(async (_req, res) => {
  const [keys, requests, audit] = await Promise.all([listAgentKeys(), listAgentRequests(), listAgentAudit(100)]);
  sendSuccess(res, { message: "ChatGPT connection", data: { keys, requests, audit, permissions: AGENT_SCOPES, couponLimits: COUPON_REQUEST_LIMITS, limits: AGENT_LIMITS, requestTypes: describeActions() } });
});

export const createAgentKeyHandler = adminOnly(async (req, res) => {
  const created = await createAgentKey(req.body, req.adminUser!.email);
  sendSuccess(res, { message: "Access key created. Copy it now: it will not be shown again.", data: created, statusCode: 201 });
});

export const revokeAgentKeyHandler = adminOnly(async (req, res) => {
  const view = await revokeAgentKey(String(req.params.id ?? ""), req.adminUser!.email);
  sendSuccess(res, { message: "Access key revoked.", data: view });
});

export const approveAgentRequestHandler = adminOnly(async (req, res) => {
  const result = await approveAgentRequest(String(req.params.id ?? ""), req.adminUser!.email, { adminUserId: req.adminUser!.id });
  sendSuccess(res, { message: `Approved. ${result.message}`, data: result });
});

export const rejectAgentRequestHandler = adminOnly(async (req, res) => {
  await rejectAgentRequest(String(req.params.id ?? ""), req.adminUser!.email, (req.body ?? {}).note);
  sendSuccess(res, { message: "Request rejected.", data: null });
});

// The image a pending request would add, so the owner can see it before
// approving. Served only to a signed-in admin, never cached, and with a
// type taken from the file's own bytes (checked when it was received).
export const agentRequestFileHandler = adminOnly(async (req, res) => {
  const file = await getAgentRequestFile(String(req.params.id ?? ""));
  res.setHeader("Content-Type", file.mimeType);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(file.data);
});
