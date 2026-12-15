// Milestone 209: ChatGPT page actions (delegated once). The new access key
// is shown in place, once; re-rendering the page would lose it, which is
// intended: it is never stored in the browser.
import { approveAgentRequest, createAgentKey, getAgentRequestImage, rejectAgentRequest, revokeAgentKey } from "./api/adminAgentApi.js";
import { setPendingAdminMessage } from "./adminGuard.js";
import { rerenderCurrentRoute } from "./router.js";
import { ApiError } from "./apiClient.js";
import { escapeHtml } from "./search.js";

let wired = false;
const errorText = (error) => (error instanceof ApiError ? error.message : "Could not reach the server. Please try again.");

function showBanner(message) {
  const banner = document.querySelector("[data-agent-banner]");
  if (!banner) return window.alert(message);
  banner.hidden = false;
  banner.textContent = message;
}

async function createKey(form) {
  const banner = form.querySelector("[data-agent-key-banner]");
  if (banner) banner.hidden = true;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const { data } = await createAgentKey({
      name: form.querySelector("[name=name]").value,
      expiresInDays: Number(form.querySelector("[name=expiresInDays]").value),
      scopes: [...form.querySelectorAll("[name=scopes]:checked")].map((el) => el.value),
    });
    const box = document.querySelector("[data-agent-new-key]");
    box.hidden = false;
    box.innerHTML = `
      <div class="chatgpt-new-key" role="status">
        <p><strong>Copy this key now. It will not be shown again.</strong> Paste it only into the ChatGPT Site's secret settings as <code>SEASONEDZ_AGENT_KEY</code>.</p>
        <code class="chatgpt-new-key__value" data-agent-key-value>${escapeHtml(data.key)}</code>
        <button type="button" class="btn btn--secondary btn--sm" data-action="agent-copy-key">Copy</button>
        <button type="button" class="btn btn--secondary btn--sm" data-action="agent-key-done">Done, I've saved it</button>
      </div>`;
    form.hidden = true;
  } catch (error) {
    if (banner) {
      banner.hidden = false;
      banner.textContent = errorText(error);
    }
  } finally {
    button.disabled = false;
  }
}

async function run(button, work, message) {
  button.disabled = true;
  try {
    const result = await work();
    setPendingAdminMessage(typeof message === "function" ? message(result) : message);
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    showBanner(errorText(error));
  }
}

export function setupAdminChatgptActions() {
  if (wired) return;
  wired = true;
  document.addEventListener("submit", (event) => {
    const form = event.target.closest?.("[data-agent-key-form]");
    if (!form) return;
    event.preventDefault();
    createKey(form);
  });
  document.addEventListener("click", (event) => {
    const approve = event.target.closest?.('[data-action="agent-approve"]');
    if (approve) {
      if (!window.confirm(`Approve this change now?\n\n${approve.dataset.summary}`)) return;
      run(approve, () => approveAgentRequest(approve.dataset.requestId), (result) => result?.message || "Approved.");
      return;
    }
    const show = event.target.closest?.('[data-action="agent-show-image"]');
    if (show) {
      const slot = document.querySelector(`[data-agent-image-slot="${CSS.escape(show.dataset.requestId)}"]`);
      show.disabled = true;
      getAgentRequestImage(show.dataset.requestId).then(
        (url) => {
          if (slot) slot.innerHTML = `<img src="${escapeHtml(url)}" alt="Image ChatGPT asked to add" />`;
          show.hidden = true;
        },
        (error) => {
          show.disabled = false;
          showBanner(errorText(error));
        }
      );
    }
    const reject = event.target.closest?.('[data-action="agent-reject"]');
    if (reject) {
      const note = window.prompt("Reason (optional):", "");
      if (note === null) return;
      run(reject, () => rejectAgentRequest(reject.dataset.requestId, note), "Request rejected. Nothing was changed.");
      return;
    }
    const revoke = event.target.closest?.('[data-action="agent-revoke"]');
    if (revoke) {
      if (!window.confirm(`Revoke "${revoke.dataset.keyName}"? ChatGPT loses access immediately and its waiting requests are rejected.`)) return;
      run(revoke, () => revokeAgentKey(revoke.dataset.keyId), "Key revoked. ChatGPT can no longer reach Seasonedz with it.");
      return;
    }
    if (event.target.closest?.('[data-action="agent-key-done"]')) {
      rerenderCurrentRoute();
      return;
    }
    const copy = event.target.closest?.('[data-action="agent-copy-key"]');
    if (copy) {
      const value = document.querySelector("[data-agent-key-value]")?.textContent ?? "";
      navigator.clipboard?.writeText(value).then(() => (copy.textContent = "Copied"), () => (copy.textContent = "Select and copy it manually"));
    }
  });
}
