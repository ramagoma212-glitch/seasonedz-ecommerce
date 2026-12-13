// Milestone 206.9: the checkout locker list and the locker an order sends,
// in one place. Checkout uses these, and so does the owner's preview on the
// Courier checks page, so the preview shows exactly what checkout does.
import { escapeHtml } from "./search.js";

// Results come from the server (which cleans them); they are still escaped.
export function renderLockerChoices(lockers) {
  return lockers
    .map(
      (locker) => `
      <li>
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
