// Milestone 209: ChatGPT connection (ADMIN role only).
import { adminRequest } from "./adminApiClient.js";

export const getAgentOverview = () => adminRequest("/admin/agent", { method: "GET" });
export const createAgentKey = (input) => adminRequest("/admin/agent/keys", { method: "POST", body: JSON.stringify(input) });
export const revokeAgentKey = (id) => adminRequest(`/admin/agent/keys/${encodeURIComponent(id)}/revoke`, { method: "POST", body: "{}" });
export const approveAgentRequest = (id) => adminRequest(`/admin/agent/requests/${encodeURIComponent(id)}/approve`, { method: "POST", body: "{}" });
export const rejectAgentRequest = (id, note) => adminRequest(`/admin/agent/requests/${encodeURIComponent(id)}/reject`, { method: "POST", body: JSON.stringify({ note }) });
