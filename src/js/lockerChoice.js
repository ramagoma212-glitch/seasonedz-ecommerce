// Milestone 206.9: the checkout locker list and the locker an order sends,
// in one place. Checkout uses these, and so does the owner's preview on the
// Courier checks page, so the preview shows exactly what checkout does.
import { escapeHtml } from "./search.js";

// Results come from the server (which cleans them); they are still escaped.
// Milestone 206.10: `visible` lists only the first few; checkout's "Show
// more lockers" button reveals the rest. The owner's preview shows them all.
export function renderLockerChoices(lockers, { visible = Infinity } = {}) {
  return lockers
    .map(
      (locker, index) => `
      <li${index >= visible ? " hidden" : ""}>
        <label class="locker-option">
          <input type="radio" name="lockerChoice" value="${escapeHtml(locker.id)}" data-name="${escapeHtml(locker.name)}" data-provider="${escapeHtml(locker.provider || "")}" data-address="${escapeHtml(locker.address || "")}" data-token="${escapeHtml(locker.token || "")}" />
          <span class="locker-option__text">
            <strong>${escapeHtml(locker.name)}</strong>
            ${locker.address ? `<span class="locker-option__address">${escapeHtml(locker.address)}</span>` : ""}
          </span>
        </label>
      </li>`
    )
    .join("");
}

// The hidden checkout fields a picked locker fills.
export function lockerFieldsFromChoice(choice) {
  return {
    lockerId: choice.value,
    lockerName: choice.dataset.name || "",
    lockerProvider: choice.dataset.provider || "",
    lockerAddress: choice.dataset.address || "",
    // The locker search's signature: the server only accepts a locker
    // that comes back with it (Milestone 206.9).
    lockerToken: choice.dataset.token || "",
  };
}

// The lockerPickupPoint an order sends, from those fields.
export function lockerPickupPointFromFields(data) {
  return { id: data.lockerId, name: data.lockerName, provider: data.lockerProvider || undefined, address: data.lockerAddress || undefined, token: data.lockerToken || undefined };
}

// Milestone 206.10: the locker a customer picked is kept for this browser
// tab only (sessionStorage), so leaving checkout and coming back, or the
// page redrawing, does not lose it. It holds only what the search returned
// (the locker's public details and the search's signature), never anything
// about the customer. The server still checks the signature on every
// order, so a stored choice is never trusted on its own.
const SAVED_LOCKER_KEY = "seasonedz_checkout_locker";
// The server accepts a signature for 48 hours; a stored one is dropped an
// hour sooner so a customer never submits one that expires mid-checkout.
const SAVED_LOCKER_MAX_AGE_MS = 47 * 60 * 60 * 1000;
export const LOCKER_RESULTS_FIRST = 5;
export const LOCKER_RESULTS_STEP = 5;

function lockerTokenIssuedAt(token) {
  const match = /^(\d{10,16})\.[0-9a-f]+$/i.exec(String(token || ""));
  return match ? Number(match[1]) : null;
}

export function saveCheckoutLocker(fields) {
  try {
    if (!fields?.lockerId || !fields.lockerToken) return;
    const { lockerId, lockerName, lockerProvider, lockerAddress, lockerToken } = fields;
    sessionStorage.setItem(SAVED_LOCKER_KEY, JSON.stringify({ lockerId, lockerName, lockerProvider, lockerAddress, lockerToken }));
  } catch {
    // Storage blocked (private mode, quota): the choice simply is not kept.
  }
}

export function clearCheckoutLocker() {
  try {
    sessionStorage.removeItem(SAVED_LOCKER_KEY);
  } catch {
    // Nothing stored, or storage blocked.
  }
}

export function loadCheckoutLocker(now = Date.now()) {
  let saved;
  try {
    saved = JSON.parse(sessionStorage.getItem(SAVED_LOCKER_KEY) || "null");
  } catch {
    saved = null;
  }
  if (!saved || typeof saved !== "object") return null;
  const issuedAt = lockerTokenIssuedAt(saved.lockerToken);
  const shapeOk =
    typeof saved.lockerId === "string" && /^[A-Za-z0-9_.:-]{1,100}$/.test(saved.lockerId) && typeof saved.lockerName === "string" && saved.lockerName.trim() !== "";
  if (!shapeOk || issuedAt === null || now - issuedAt > SAVED_LOCKER_MAX_AGE_MS || issuedAt - now > 5 * 60 * 1000) {
    clearCheckoutLocker();
    return null;
  }
  return {
    lockerId: saved.lockerId,
    lockerName: saved.lockerName,
    lockerProvider: typeof saved.lockerProvider === "string" ? saved.lockerProvider : "",
    lockerAddress: typeof saved.lockerAddress === "string" ? saved.lockerAddress : "",
    lockerToken: saved.lockerToken,
  };
}
