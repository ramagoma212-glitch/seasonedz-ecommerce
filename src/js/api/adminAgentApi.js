// Milestone 209: ChatGPT connection (ADMIN role only).
import { adminRequest, ADMIN_API_BASE_URL } from "./adminApiClient.js";
import { ApiError, ApiUnavailableError } from "../apiClient.js";

export const getAgentOverview = () => adminRequest("/admin/agent", { method: "GET" });
export const createAgentKey = (input) => adminRequest("/admin/agent/keys", { method: "POST", body: JSON.stringify(input) });
export const revokeAgentKey = (id) => adminRequest(`/admin/agent/keys/${encodeURIComponent(id)}/revoke`, { method: "POST", body: "{}" });
export const approveAgentRequest = (id) => adminRequest(`/admin/agent/requests/${encodeURIComponent(id)}/approve`, { method: "POST", body: "{}" });
export const rejectAgentRequest = (id, note) => adminRequest(`/admin/agent/requests/${encodeURIComponent(id)}/reject`, { method: "POST", body: JSON.stringify({ note }) });

// The image a pending request would add. Fetched with the admin session
// and shown from a temporary in-browser URL; never cached or stored.
export async function getAgentRequestImage(id) {
  let response;
  try {
    response = await fetch(`${ADMIN_API_BASE_URL}/admin/agent/requests/${encodeURIComponent(id)}/file`, { credentials: "include", cache: "no-store" });
  } catch {
    throw new ApiUnavailableError();
  }
  if (!response.ok) throw new ApiError(`Could not load the image (${response.status}).`, { status: response.status });
  return URL.createObjectURL(await response.blob());
}
