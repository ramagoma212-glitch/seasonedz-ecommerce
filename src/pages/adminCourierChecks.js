// Milestone 206.8: owner courier checks. Read-only lookups against the
// live Courier Guy account (lockers, locker prices, a waybill and tracking
// for a shipment already booked in the Courier Guy portal) and the
// tracking webhook log with its observe-only switch. Nothing here books a
// shipment or costs anything. ADMIN role only (backend-enforced).

import { getCourierChecks } from "../js/api/adminCourierApi.js";
import { getPublicDeliverySettings } from "../js/api/deliveryApi.js";
import {
  consumePendingAdminMessage,
  isBackendUnavailable,
  isForbidden,
  isUnauthenticated,
  redirectToAdminLogin,
  renderAdminConnectionError,
  renderAdminForbidden,
  renderAdminRedirecting,
} from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { formatDateTime } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

const OUTCOME_LABELS = {
  OBSERVED: "Logged only (observe mode)",
  APPLIED: "Applied to the order",
  UNRESOLVED: "No matching order",
  UNMAPPED: "Status word not recognised",
  INFORMATIONAL: "Noted for staff",
  NOT_APPLIED: "Not applied",
};

function valueRows(values) {
  const entries = Object.entries(values || {});
  if (!entries.length) return "";
  return `<dl class="admin-test-quote-details__list">${entries.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(String(v))}</dd>`).join("")}</dl>`;
}

function httpText(status) {
  return status === null || status === undefined ? "no answer" : `HTTP ${status}`;
}

// --- Locker search result --------------------------------------------------------------

export function renderLockerCheck(result) {
  const sent = result.sent || {};
  const lockers = result.lockers || [];
  // Older answers have no readableCount; treat every listed point as readable.
  const readable = Number.isFinite(result.readableCount) ? result.readableCount : lockers.length;
  return `
    <div class="order-confirmation__card" data-courier-check-locker-result>
      <p class="admin-fulfilment__note">Read-only search. Nothing was booked or saved.</p>
      <div class="order-confirmation__row"><span>Asked</span><span>GET ${escapeHtml(sent.path || "/pickup-points")}?search=${escapeHtml(sent.search || "")}${sent.type === "locker" ? "&amp;type=locker" : ""}</span></div>
      <div class="order-confirmation__row"><span>Courier Guy answered</span><span data-courier-check-locker-status>${escapeHtml(httpText(result.status))}${result.ok ? `, ${result.returnedCount} returned` : ""}</span></div>
      ${result.message ? `<p class="admin-fulfilment__warning" data-courier-check-locker-message>${escapeHtml(result.message)}</p>` : ""}
      ${
        lockers.length
          ? `<ul class="admin-courier-check__lockers" data-courier-check-lockers>
          ${lockers
            .map(
              (l) => `
            <li data-locker-id="${escapeHtml(l.id)}">
              <div><strong>${escapeHtml(l.name)}</strong> <small>${escapeHtml(l.id)}${l.provider ? `, ${escapeHtml(l.provider)}` : ""}</small></div>
              ${l.address ? `<div><small>${escapeHtml(l.address)}</small></div>` : ""}
              <button type="button" class="btn btn--secondary btn--sm" data-action="courier-check-locker-quote" data-id="${escapeHtml(l.id)}" data-provider="${escapeHtml(l.provider || "")}" data-name="${escapeHtml(l.name)}">Price the test parcel to this locker</button>
            </li>`
            )
            .join("")}
        </ul>`
          : result.ok
            ? `<p class="admin-empty">No pickup points matched. Try a suburb or postal code, or "All pickup points".</p>`
            : ""
      }
      ${
        result.ok && readable > lockers.length
          ? `<p class="admin-fulfilment__note" data-courier-check-locker-shown>Showing the first ${lockers.length} of ${readable}. Search a suburb or postal code to narrow the list.</p>`
          : ""
      }
      ${
        result.ok && result.returnedCount > readable
          ? `<p class="admin-fulfilment__warning" data-courier-check-locker-unread>${result.returnedCount - readable} returned point(s) could not be read with the field names this site expects. See the raw fields below.</p>`
          : ""
      }
      ${
        Object.keys(result.firstEntryValues || {}).length || (result.topLevelFields || []).length
          ? `<details class="admin-test-quote-details" data-courier-check-locker-raw>
          <summary>Courier Guy's raw fields (first result)</summary>
          ${(result.topLevelFields || []).length ? `<p>Top-level fields: ${result.topLevelFields.map(escapeHtml).join(", ")}</p>` : ""}
          ${valueRows(result.firstEntryValues)}
        </details>`
          : ""
      }
    </div>`;
}

// --- Tracking lookup result ---------------------------------------------------------------

export function renderTrackingCheck(result) {
  return `
    <div class="order-confirmation__card" data-courier-check-tracking-result>
      <p class="admin-fulfilment__note">Read-only lookup. No order was changed and no email was sent.</p>
      ${(result.attempts || [])
        .map((a) => `<div class="order-confirmation__row"><span>GET ${escapeHtml(a.query)}</span><span>${escapeHtml(httpText(a.status))}</span></div>`)
        .join("")}
      ${result.message ? `<p class="admin-fulfilment__warning">${escapeHtml(result.message)}</p>` : ""}
      ${result.ok ? `<div class="order-confirmation__row admin-total-row"><span>Current status</span><span data-courier-check-tracking-status>${escapeHtml(result.status || "Not given")}</span></div>` : ""}
      ${
        (result.events || []).length
          ? `<div class="admin-table-wrap"><table class="admin-table admin-table--stack" data-courier-check-tracking-events>
          <thead><tr><th>When</th><th>Status</th><th>Where</th><th>Note</th></tr></thead>
          <tbody>${result.events
            .map(
              (e) =>
                `<tr><td data-label="When">${escapeHtml(e.date || "")}</td><td data-label="Status">${escapeHtml(e.status || "")}</td><td data-label="Where">${escapeHtml(e.location || "")}</td><td data-label="Note">${escapeHtml(e.message || "")}</td></tr>`
            )
            .join("")}</tbody></table></div>`
          : ""
      }
      ${Object.keys(result.values || {}).length ? `<details class="admin-test-quote-details"><summary>Courier Guy's raw answer</summary>${valueRows(result.values)}</details>` : ""}
    </div>`;
}

// --- Checkout locker choice preview (Milestone 206.9) ----------------------------------------

const SAVED_LABELS = {
  lockerPickupPointId: "Locker id (sent to Courier Guy)",
  lockerPickupPointProvider: "Locker provider",
  lockerPickupPointName: "Locker name",
  lockerPickupPointAddress: "Locker address",
};

export function renderLockerSelectionPreview(result, picked) {
  if (!result.valid || !result.wouldSave) {
    return `<div class="form-banner form-banner--error" data-courier-check-selection-invalid>Checkout would refuse this choice: ${escapeHtml((result.errors || []).join(" ") || "not a valid locker")}</div>`;
  }
  const matches = result.wouldSave.lockerPickupPointId === picked.lockerId;
  return `
    <div class="order-confirmation__card" data-courier-check-selection-result>
      <p class="admin-fulfilment__note">An order for this choice would save these fields. No order was created.</p>
      ${Object.entries(result.wouldSave)
        .map(([key, value]) => `<div class="order-confirmation__row"><span>${escapeHtml(SAVED_LABELS[key] || key)}</span><span data-saved-field="${escapeHtml(key)}">${escapeHtml(value ?? "None")}</span></div>`)
        .join("")}
      <div class="order-confirmation__row"><span>Came from the locker search (signature check)</span><span data-courier-check-selection-signature>${result.choiceCheck === "ok" ? "Passed" : escapeHtml(String(result.choiceCheck || "Not checked"))}</span></div>
      <div class="order-confirmation__row admin-total-row"><span>Saved id matches the locker picked</span><span data-courier-check-selection-match>${matches ? "Yes" : "No"}</span></div>
    </div>`;
}

// --- Webhook log ---------------------------------------------------------------------------

// Milestone 206.11: whether a status word would be understood once
// tracking is applied (unknown words are never acted on).
function statusWordNote(rawStatus, knownStatuses) {
  if (!rawStatus || !Array.isArray(knownStatuses)) return "";
  const known = knownStatuses.includes(String(rawStatus).trim().toLowerCase());
  return ` <span class="admin-badge ${known ? "admin-badge--neutral" : "admin-badge--danger"}" data-courier-check-status-known="${known}">${known ? "recognised" : "not recognised"}</span>`;
}

function renderReceipts(receipts, knownStatuses) {
  if (!receipts.length) return `<p class="admin-empty" data-courier-check-no-receipts>No tracking messages received yet.</p>`;
  return `
    <div class="admin-table-wrap">
      <table class="admin-table admin-table--stack" data-courier-check-receipts>
        <thead><tr><th>Received</th><th>Result</th><th>Status word</th><th>Waybill references</th><th>Matching order</th><th>Fields sent</th></tr></thead>
        <tbody>
          ${receipts
            .map(
              (r) => `
          <tr>
            <td data-label="Received">${formatDateTime(r.receivedAt)}</td>
            <td data-label="Result">${escapeHtml(OUTCOME_LABELS[r.outcome] || r.outcome)}</td>
            <td data-label="Status word">${escapeHtml(r.rawStatus || "")}${statusWordNote(r.rawStatus, knownStatuses)}</td>
            <td data-label="References">${escapeHtml(r.references || "")}</td>
            <td data-label="Order">${r.orderNumber ? `<a href="/admin/orders/${encodeURIComponent(r.orderNumber)}">${escapeHtml(r.orderNumber)}</a>` : "None"}</td>
            <td data-label="Fields"><small>${escapeHtml(r.payloadShape || "")}</small></td>
          </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function renderTrackingSection(status, observeOnly, receipts, knownStatuses) {
  const webhook = status.webhook || {};
  const syncOn = Boolean(status.flags?.statusSync);
  return `
    <h2 class="admin-section-title">4. Tracking messages (webhook)</h2>
    <div class="order-confirmation__card" data-courier-check-webhook>
      <div class="order-confirmation__row"><span>Tracking updates in Render</span><span data-courier-check-sync>${syncOn ? "On" : "Off (the address answers 404)"}</span></div>
      <div class="order-confirmation__row"><span>Webhook secret stored</span><span>${webhook.secretConfigured ? "Yes" : "No"}</span></div>
      <div class="order-confirmation__row"><span>Address to register in the Courier Guy portal</span><span><code>${escapeHtml(webhook.url || "")}</code></span></div>
      <div class="order-confirmation__row admin-total-row"><span>What happens to a message</span><span data-courier-check-mode>${
        observeOnly ? "Observe only: logged here, nothing changed, no emails" : "Applied: updates the order and may email the customer"
      }</span></div>
      <button type="button" class="btn btn--${observeOnly ? "secondary" : "primary"} btn--sm" data-action="courier-check-tracking-mode" data-observe="${observeOnly ? "false" : "true"}">${
        observeOnly ? "Start applying tracking to orders" : "Go back to observe only"
      }</button>
      <div class="form-banner form-banner--error" data-courier-check-mode-banner hidden></div>
      <ol class="admin-fulfilment__list">
        <li>In the Courier Guy portal: Settings, Webhook subscriptions, Add. Topic <strong>Parcel tracking event</strong>, the address above, authentication <strong>Static bearer token</strong> with the same secret as <code>COURIER_GUY_WEBHOOK_SECRET</code>.</li>
        <li>In Render set <code>COURIER_GUY_STATUS_SYNC_ENABLED=true</code>. Messages are then only logged here (observe only).</li>
        <li>When a shipment booked in the portal moves, its message should appear below within minutes. Check the status word and the order it matches.</li>
        <li>Only when the messages look right, start applying tracking to orders.</li>
      </ol>
    </div>
    <h3>Last 20 tracking messages</h3>
    ${renderReceipts(receipts, knownStatuses)}`;
}

export async function renderAdminCourierChecks() {
  try {
    const [response, fees] = await Promise.all([getCourierChecks(), getPublicDeliverySettings().then((r) => r.data).catch(() => null)]);
    const { status, trackingSyncObserveOnly, receipts = [], knownStatuses = [] } = response.data;
    const successMessage = consumePendingAdminMessage();
    const connected = status.connected && status.flags.quotes;
    const lockerFee = fees?.courierLockerFee ?? "";

    return `
      <section class="container admin-page" data-admin-courier-checks>
        ${renderAdminNav("courier")}
        <a class="admin-back-link" href="/admin/courier-settings">&larr; Courier Settings</a>
        <h1 class="admin-page__title">Courier checks</h1>
        <p class="admin-page__subtitle">Read-only checks against your live Courier Guy account, so lockers, waybills and tracking can be confirmed before they are switched on. Nothing here books a shipment, saves an order or costs anything. Checkout is not affected.</p>
        ${successMessage ? `<div class="form-banner form-banner--success">${escapeHtml(successMessage)}</div>` : ""}
        ${connected ? "" : `<p class="admin-fulfilment__warning" data-courier-check-not-connected>Courier Guy is switched off or not fully set up in Render, so these checks will fail.</p>`}
        <p class="admin-product-form__hint">Locker picker at checkout: <strong data-courier-check-locker-flag>${status.flags.lockerPicker ? "On" : "Off"}</strong>. Booking: <strong>${status.flags.booking ? "On" : "Off"}</strong>. Automatic booking: <strong>${status.flags.autoBooking ? "On" : "Off"}</strong>.</p>

        <h2 class="admin-section-title">1. Find lockers</h2>
        <form class="admin-product-form admin-product-form--wide" data-courier-check-lockers-form novalidate>
          <div class="admin-packaging-profile__fields">
            <div class="form-field"><label class="form-field__label" for="courierCheckSearch">Suburb, town, postal code or locker name</label><input id="courierCheckSearch" name="search" class="form-field__input" maxlength="60" value="Sandton" /></div>
            <div class="form-field"><label class="form-field__label" for="courierCheckType">Show</label><select id="courierCheckType" name="type" class="form-field__input"><option value="locker">Lockers only</option><option value="all">All pickup points</option></select></div>
          </div>
          <div class="form-banner form-banner--error" data-courier-check-lockers-banner hidden></div>
          <button type="submit" class="btn btn--primary btn--sm">Search lockers</button>
        </form>
        <div data-courier-check-lockers-output></div>

        <h2 class="admin-section-title">2. Price a parcel to a locker</h2>
        <p class="admin-product-form__hint">Choose a locker above. The price request sends the locker exactly as a locker order would (prices only, nothing booked). Test parcel:</p>
        <div class="admin-packaging-profile__fields" data-courier-check-locker-parcel>
          <div class="form-field"><label class="form-field__label" for="courierCheckWeight">Weight (kg)</label><input id="courierCheckWeight" type="number" class="form-field__input" min="0.01" max="50" step="0.01" value="0.5" /></div>
          <div class="form-field"><label class="form-field__label" for="courierCheckLength">Length (cm)</label><input id="courierCheckLength" type="number" class="form-field__input" min="1" max="200" step="0.1" value="35" /></div>
          <div class="form-field"><label class="form-field__label" for="courierCheckWidth">Width (cm)</label><input id="courierCheckWidth" type="number" class="form-field__input" min="1" max="200" step="0.1" value="25" /></div>
          <div class="form-field"><label class="form-field__label" for="courierCheckHeight">Height (cm)</label><input id="courierCheckHeight" type="number" class="form-field__input" min="1" max="200" step="0.1" value="3" /></div>
        </div>
        <input type="hidden" data-courier-check-locker-fee value="${escapeHtml(String(lockerFee))}" />
        <div class="form-banner form-banner--error" data-courier-check-locker-quote-banner hidden></div>
        <div data-courier-check-locker-quote-output></div>

        <h2 class="admin-section-title">3. Waybill and tracking for a shipment booked in the portal</h2>
        <p class="admin-product-form__hint">Use a shipment you already booked yourself in the Courier Guy portal. These only read it: nothing is booked, changed or charged.</p>
        <form class="admin-product-form admin-product-form--wide" data-courier-check-waybill-form novalidate>
          <div class="form-field"><label class="form-field__label" for="courierCheckShipmentId">Shipment number (from the portal)</label><input id="courierCheckShipmentId" name="shipmentId" class="form-field__input" maxlength="40" /></div>
          <div class="form-banner form-banner--error" data-courier-check-waybill-banner hidden></div>
          <button type="submit" class="btn btn--secondary btn--sm">Get the waybill</button>
          <div data-courier-check-waybill-output></div>
        </form>
        <form class="admin-product-form admin-product-form--wide" data-courier-check-tracking-form novalidate>
          <div class="form-field"><label class="form-field__label" for="courierCheckReference">Waybill or tracking number</label><input id="courierCheckReference" name="reference" class="form-field__input" maxlength="40" /></div>
          <div class="form-banner form-banner--error" data-courier-check-tracking-banner hidden></div>
          <button type="submit" class="btn btn--secondary btn--sm">Look up tracking</button>
        </form>
        <div data-courier-check-tracking-output></div>

        ${renderTrackingSection(status, trackingSyncObserveOnly, receipts, knownStatuses)}

        <h2 class="admin-section-title">5. Checkout locker choice (preview)</h2>
        <p class="admin-product-form__hint">Runs checkout's own locker search and list while the picker is still off for customers. Pick a locker to see exactly what an order would save for it. No order is created and nothing is saved.</p>
        <form class="admin-product-form admin-product-form--wide" data-courier-check-checkout-form novalidate>
          <div class="form-field"><label class="form-field__label" for="courierCheckCheckoutSearch">Town, suburb or postal code (as a customer would type it)</label><input id="courierCheckCheckoutSearch" name="q" class="form-field__input" maxlength="60" value="Pretoria" /></div>
          <div class="form-banner form-banner--error" data-courier-check-checkout-banner hidden></div>
          <button type="submit" class="btn btn--primary btn--sm">Search like checkout</button>
        </form>
        <div class="locker-picker" data-courier-check-checkout-picker>
          <p class="form-field__hint" data-courier-check-checkout-status aria-live="polite"></p>
          <ul class="locker-picker__results" data-courier-check-checkout-results></ul>
        </div>
        <div class="form-banner form-banner--error" data-courier-check-selection-banner hidden></div>
        <div data-courier-check-selection-output></div>
      </section>
    `;
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return renderAdminRedirecting();
    }
    if (isForbidden(error)) return renderAdminForbidden();
    return renderAdminConnectionError(isBackendUnavailable(error));
  }
}
