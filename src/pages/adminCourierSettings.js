// Milestone 206: Courier Settings. Read-only connection status (from
// Render environment variables, never a secret value), plus the settings
// admins may change: booking cost limit, tracking emails, staff
// approvals, and packaging profiles.

import { getCourierSettings } from "../js/api/adminCourierApi.js";
import {
  consumePendingAdminMessage,
  isBackendUnavailable,
  isUnauthenticated,
  redirectToAdminLogin,
  renderAdminConnectionError,
  renderAdminRedirecting,
} from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { formatCurrency, formatDateTime, humanizeEnum } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

function onOff(value) {
  return value ? `<span class="admin-badge admin-badge--success">On</span>` : `<span class="admin-badge admin-badge--neutral">Off</span>`;
}

function renderStatus(status) {
  const a = status.dispatchAddress;
  const address = [a.company, a.streetAddress, a.localArea, a.city, a.zone, a.code].filter(Boolean).map(escapeHtml).join(", ");
  return `
    <div class="order-confirmation__card">
      <h3>Connection</h3>
      <div class="order-confirmation__row"><span>Courier Guy connected</span>${onOff(status.connected)}</div>
      <div class="order-confirmation__row"><span>API key stored on the server</span>${onOff(status.apiKeyConfigured)}</div>
      <div class="order-confirmation__row"><span>Mode</span><span>${escapeHtml(humanizeEnum(status.mode))}${status.baseUrlHost ? ` (${escapeHtml(status.baseUrlHost)})` : ""}</span></div>
      <div class="order-confirmation__row"><span>Quotes</span>${onOff(status.flags.quotes)}</div>
      <div class="order-confirmation__row"><span>Booking (chargeable)</span>${onOff(status.flags.booking)}</div>
      <div class="order-confirmation__row"><span>Automatic booking after packing (Render switch)</span>${onOff(status.flags.autoBooking)}</div>
      <div class="order-confirmation__row"><span>Checkout locker picker</span>${onOff(status.flags.lockerPicker)}</div>
      <div class="order-confirmation__row"><span>Tracking updates (webhook)</span>${onOff(status.flags.statusSync)}</div>
      <p class="admin-product-form__hint">These switches are set in Render, not here, so a mistake on this page can never start spending money.</p>
    </div>

    <div class="order-confirmation__card">
      <h3>Dispatch address</h3>
      <p>${address || "Not set yet."}</p>
      <div class="order-confirmation__row"><span>Dispatch contact set</span>${onOff(status.dispatchContactConfigured)}</div>
      <div class="order-confirmation__row"><span>Services allowed for automatic booking</span><span>${status.approvedServiceCodes.length ? status.approvedServiceCodes.map(escapeHtml).join(", ") : "None"}</span></div>
      <div class="order-confirmation__row"><span>Locker compartments, smallest first</span><span data-courier-locker-codes>${(status.lockerServiceCodes || []).length ? status.lockerServiceCodes.map(escapeHtml).join(", ") : "None"}</span></div>
    </div>

    <div class="order-confirmation__card">
      <h3>Tracking webhook</h3>
      <div class="order-confirmation__row"><span>Webhook secret stored on the server</span>${onOff(status.webhook.secretConfigured)}</div>
      <div class="order-confirmation__row"><span>Webhook address</span><code>${escapeHtml(status.webhook.url)}</code></div>
      <div class="order-confirmation__row"><span>Last courier update received</span><span>${status.webhook.lastEventAt ? formatDateTime(status.webhook.lastEventAt) : "Never"}</span></div>
    </div>

    <div class="order-confirmation__card">
      <h3>Recent courier problems</h3>
      ${
        status.recentErrors.length
          ? `<ul class="admin-status-timeline">${status.recentErrors
              .map(
                (e) => `<li class="admin-status-timeline__item"><p class="admin-status-timeline__meta">${formatDateTime(e.createdAt)}, <a href="/admin/orders/${encodeURIComponent(e.orderNumber)}">${escapeHtml(e.orderNumber)}</a>, ${escapeHtml(humanizeEnum(e.type))}</p><p class="admin-status-timeline__note">${escapeHtml(e.message)}</p></li>`
              )
              .join("")}</ul>`
          : `<p class="admin-empty">None.</p>`
      }
    </div>
  `;
}

// Milestone 206.13: the pilot checklist and the release switch for
// automatic booking.
// Milestone 206.15: the automatic production pilot. The first eligible paid
// order books itself; once its booking and waybill are verified, automatic
// booking is released on its own. Pause and Resume stay here.
const AUTOMATION_STAGES = {
  OFF: ["admin-badge--neutral", "Off", "Every booking is approved by a person."],
  PAUSED: ["admin-badge--danger", "Paused", "Nothing books itself until you press Resume. Bookings can still be approved on each order."],
  PILOT_WAITING: ["admin-badge--warning", "Pilot ready", "The next eligible paid order books itself when staff press Pack and confirm. That first booking is the production pilot."],
  PILOT_RUNNING: ["admin-badge--warning", "Pilot running", "The first automatic booking is being verified. Other packed orders wait and then book themselves."],
  RELEASED: ["admin-badge--success", "On", "Packed orders book themselves within your limits."],
};

function renderAutomation(automation) {
  if (!automation) return "";
  const [badge, label, text] = AUTOMATION_STAGES[automation.stage] || AUTOMATION_STAGES.OFF;
  const pilot = automation.pilotOrderNumber ? ` Pilot order: ${escapeHtml(automation.pilotOrderNumber)}.` : "";
  const paused = automation.paused && automation.pausedReason ? `<p class="admin-fulfilment__warning" data-courier-automation-paused>${escapeHtml(automation.pausedReason)}</p>` : "";
  const rows = automation.checks
    .map(
      (c) =>
        `<li class="admin-automation-check" data-courier-automation-check="${escapeHtml(c.key)}" data-ok="${c.ok ? "true" : "false"}"><span class="admin-badge ${c.ok ? "admin-badge--success" : "admin-badge--neutral"}">${c.ok ? "Done" : "Not yet"}</span> <strong>${escapeHtml(c.label)}</strong><br><span class="admin-fulfilment__muted">${escapeHtml(c.detail)}</span></li>`
    )
    .join("");
  const button = automation.paused
    ? `<button type="button" class="btn btn--primary" data-action="courier-automation" data-paused="false">Resume automatic booking</button>`
    : `<button type="button" class="btn btn--secondary" data-action="courier-automation" data-paused="true">Pause automatic booking</button>`;
  return `
    <div class="order-confirmation__card" data-courier-automation data-stage="${escapeHtml(automation.stage || "OFF")}" data-active="${automation.active ? "true" : "false"}">
      <h3>Automatic booking</h3>
      <p data-courier-automation-state><span class="admin-badge ${badge}">${label}</span> ${text}${pilot}</p>
      ${paused}
      <p class="admin-product-form__hint">If a check fails (the pilot is refused, its waybill can't be fetched, or a booking ends without a clear answer) automatic booking pauses itself and the administrator is emailed. Tracking stays observe only until a genuine tracking message for a booked order is recognised, then switches on by itself.</p>
      <ul class="admin-automation-checks">${rows}</ul>
      <p class="admin-product-form__hint">Courier spending today: ${formatCurrency(automation.spentToday)}${automation.dailyCourierSpendLimit !== null ? ` of ${formatCurrency(automation.dailyCourierSpendLimit)}` : ""}. Tracking messages are ${automation.trackingSyncObserveOnly ? "only logged (observe only)" : "applied to orders"}.</p>
      <div class="form-banner form-banner--error" data-courier-automation-banner hidden></div>
      ${button}
    </div>`;
}

function renderDefaultPackagingSelect(settings, profiles) {
  const options = profiles
    .filter((p) => p.isActive || p.id === settings.defaultPackagingProfileId)
    .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === settings.defaultPackagingProfileId ? "selected" : ""}>${escapeHtml(p.name)}${p.isVerified ? "" : " (not verified yet)"}</option>`)
    .join("");
  return `
      <div class="admin-product-form__row">
        <div class="form-field">
          <label class="form-field__label" for="courierDefaultPackaging">Standard packaging for every order</label>
          <select id="courierDefaultPackaging" name="defaultPackagingProfileId" class="form-field__input" data-admin-default-packaging>
            <option value="">None (staff choose packaging for each order)</option>
            ${options}
          </select>
          <p class="admin-product-form__hint">Used for every product that has no packaging of its own, including new products. Orders that don't fit are flagged for staff.</p>
        </div>
      </div>`;
}

function renderSettingsForm(settings, profiles) {
  return `
    <form class="admin-product-form" data-admin-courier-settings-form novalidate>
      <h2 class="admin-section-title">Booking rules</h2>
      ${renderDefaultPackagingSelect(settings, profiles)}
      <div class="admin-product-form__row">
        <div class="form-field">
          <label class="form-field__label" for="courierCostLimit">Per-order courier limit (R) <span class="form-field__optional">(optional)</span></label>
          <input type="number" id="courierCostLimit" name="bookingCostLimit" class="form-field__input" min="1" max="10000" step="0.01" inputmode="decimal" value="${settings.bookingCostLimit ?? ""}" />
          <p class="admin-product-form__hint">A booking quoted above this needs an extra confirmation. Automatic booking never runs without a limit and never goes over it. For orders with several parcels the limit applies to the whole order.</p>
        </div>
        <div class="form-field">
          <label class="form-field__label" for="courierDailyLimit">Daily courier limit (R) <span class="form-field__optional">(optional)</span></label>
          <input type="number" id="courierDailyLimit" name="dailyCourierSpendLimit" class="form-field__input" min="1" max="10000" step="0.01" inputmode="decimal" value="${settings.dailyCourierSpendLimit ?? ""}" data-courier-daily-limit />
          <p class="admin-product-form__hint">The most spent on courier bookings in one day (South African time), counting bookings in progress. Automatic booking stops for the day at this limit and leaves orders for a person; a person booking over it confirms first.</p>
        </div>
        <div class="form-field">
          <label class="form-field__label" for="courierLockerParcels">Parcels per locker shipment</label>
          <input type="number" id="courierLockerParcels" name="lockerParcelsPerShipment" class="form-field__input" min="1" max="20" step="1" inputmode="numeric" value="${settings.lockerParcelsPerShipment ?? 1}" />
          <p class="admin-product-form__hint">Keep this at 1 until Courier Guy confirms one locker booking can hold more parcels. Locker orders with more parcels are sent as separate shipments, each with its own cost and tracking number.</p>
        </div>
      </div>
      <div class="form-field">
        <label class="form-field__label" for="courierServiceLimits">Service limits per parcel <span class="form-field__optional">(optional)</span></label>
        <textarea id="courierServiceLimits" name="serviceParcelLimits" class="form-field__input" rows="4" placeholder="D2LS - ECO: weight kg, length x width x height cm">${escapeHtml((settings.serviceParcelLimits || []).map(formatServiceLimit).join("\n"))}</textarea>
        <p class="admin-product-form__hint">One Courier Guy service code per line with its heaviest parcel in kg, its largest parcel (length x width x height in cm), or both. For example "ECO: 2", or for a locker compartment "D2LS - ECO: weight kg, length x width x height cm" with the real figures. A service is shown but can't be booked when a parcel is heavier or larger. For lockers, enter each compartment's inside size and weight limit as confirmed by Courier Guy: a locker order then uses the smallest compartment the parcel fits, and is only booked automatically once those limits are entered.</p>
      </div>
      <label class="admin-fulfilment__check"><input type="checkbox" name="trackingEmailsEnabled" ${settings.trackingEmailsEnabled ? "checked" : ""} /> Email customers their tracking number when a courier is booked</label>
      <label class="admin-fulfilment__check"><input type="checkbox" name="staffMayApproveDispatch" ${settings.staffMayApproveDispatch ? "checked" : ""} /> Allow staff (not only admins) to approve courier bookings</label>
      <div class="form-banner form-banner--error" data-admin-courier-settings-banner hidden></div>
      <button type="submit" class="btn btn--primary">Save booking rules</button>
    </form>
  `;
}

function renderProfileRow(profile) {
  const flexible = profile?.packagingType === "FLEXIBLE";
  const status = profile
    ? profile.isVerified
      ? `<span class="admin-badge admin-badge--success">Verified</span>`
      : `<span class="admin-badge admin-badge--warning">Not verified yet: estimates only, booking blocked</span>`
    : "";
  return `
    <form class="admin-packaging-profile" data-admin-packaging-profile-form data-profile-id="${escapeHtml(profile?.id || "")}" data-packaging-type="${flexible ? "FLEXIBLE" : "RIGID"}" novalidate>
      ${status ? `<p>${status}</p>` : ""}
      <div class="admin-packaging-profile__fields">
        <div class="form-field"><label class="form-field__label">Name</label><input name="name" class="form-field__input" maxlength="80" value="${escapeHtml(profile?.name || "")}" required /></div>
        <div class="form-field"><label class="form-field__label">Type</label>
          <select name="packagingType" class="form-field__input" data-packaging-type-select>
            <option value="RIGID" ${flexible ? "" : "selected"}>Box (fixed size)</option>
            <option value="FLEXIBLE" ${flexible ? "selected" : ""}>Flexible plastic bag</option>
          </select>
        </div>
        <div class="form-field"><label class="form-field__label">Empty packaging weight (kg) <span class="form-field__optional">(needed to verify)</span></label><input type="number" name="packagingWeightKg" class="form-field__input" min="0.001" max="10" step="0.001" inputmode="decimal" value="${profile?.packagingWeightKg ?? ""}" /></div>
        <div class="form-field"><label class="form-field__label">${flexible ? "Usable flat length (cm)" : "Outside length (cm)"}</label><input type="number" name="lengthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.lengthCm ?? ""}" required /></div>
        <div class="form-field"><label class="form-field__label">${flexible ? "Usable flat width (cm)" : "Outside width (cm)"}</label><input type="number" name="widthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.widthCm ?? ""}" required /></div>
        <div class="form-field" data-packaging-rigid-only ${flexible ? "hidden" : ""}><label class="form-field__label">Outside height (cm)</label><input type="number" name="heightCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.heightCm ?? ""}" /></div>
        <div class="form-field" data-packaging-flexible-only ${flexible ? "" : "hidden"}><label class="form-field__label">Height allowance (cm) <span class="form-field__optional">(optional)</span></label><input type="number" name="heightAllowanceCm" class="form-field__input" min="0" max="20" step="0.1" inputmode="decimal" value="${profile?.heightAllowanceCm ?? ""}" /></div>
        <div class="form-field"><label class="form-field__label">Packaging cost (R) <span class="form-field__optional">(optional)</span></label><input type="number" name="packagingCost" class="form-field__input" min="0" max="1000" step="0.01" inputmode="decimal" value="${profile?.packagingCost ?? ""}" /></div>
      </div>
      <p class="admin-product-form__hint" data-packaging-flexible-only ${flexible ? "" : "hidden"}>A bag's packed height is worked out from the items inside (their stacked thickness plus the allowance). An item fits when its length plus the stack thickness fits the bag's length, and its width plus the stack thickness fits the bag's width. Measure the usable flat size, without the seal flap.</p>
      <p class="admin-product-form__hint">${flexible ? "How heavy one bag may get. Orders that are heavier go into more bags automatically:" : "For orders with several items, also give the inside size and the most it can safely hold:"}</p>
      <div class="admin-packaging-profile__fields">
        <div class="form-field" data-packaging-rigid-only ${flexible ? "hidden" : ""}><label class="form-field__label">Inside length (cm)</label><input type="number" name="innerLengthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.innerLengthCm ?? ""}" /></div>
        <div class="form-field" data-packaging-rigid-only ${flexible ? "hidden" : ""}><label class="form-field__label">Inside width (cm)</label><input type="number" name="innerWidthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.innerWidthCm ?? ""}" /></div>
        <div class="form-field" data-packaging-rigid-only ${flexible ? "hidden" : ""}><label class="form-field__label">Inside height (cm)</label><input type="number" name="innerHeightCm" class="form-field__input" min="0.1" max="200" step="0.1" inputmode="decimal" value="${profile?.innerHeightCm ?? ""}" /></div>
        <div class="form-field"><label class="form-field__label">Max contents weight (kg)</label><input type="number" name="maxContentsWeightKg" class="form-field__input" min="0.01" max="50" step="0.01" inputmode="decimal" value="${profile?.maxContentsWeightKg ?? ""}" /></div>
        <div class="form-field"><label class="form-field__label">Max packed weight (kg) <span class="form-field__optional">(products + packaging)</span></label><input type="number" name="maxPackedWeightKg" class="form-field__input" min="0.05" max="50" step="0.01" inputmode="decimal" value="${profile?.maxPackedWeightKg ?? ""}" /></div>
      </div>
      <label class="admin-fulfilment__check"><input type="checkbox" name="isVerified" ${profile?.isVerified ? "checked" : ""} /> Verified: I weighed the empty packaging and measured the real thing. Until then its parcels are estimates and can't be booked.</label>
      <label class="admin-fulfilment__check"><input type="checkbox" name="isActive" ${profile === null || profile.isActive ? "checked" : ""} /> Active</label>
      <div class="form-banner form-banner--error" data-admin-packaging-profile-banner hidden></div>
      <button type="submit" class="btn btn--secondary btn--sm">${profile ? "Save profile" : "Add profile"}</button>
    </form>
  `;
}

// Milestone 206.9: "CODE: 5 kg, 60 x 41 x 8 cm" (either part may be missing).
function formatServiceLimit(limit) {
  const parts = [];
  if (limit.maxWeightKg !== null && limit.maxWeightKg !== undefined) parts.push(`${limit.maxWeightKg} kg`);
  if (Array.isArray(limit.maxSizeCm)) parts.push(`${limit.maxSizeCm.join(" x ")} cm`);
  return `${limit.code}: ${parts.join(", ")}`;
}

export async function renderAdminCourierSettings() {
  try {
    const response = await getCourierSettings();
    const { settings, packagingProfiles, status, automation } = response.data;
    const successMessage = consumePendingAdminMessage();

    return `
      <section class="container admin-page">
        ${renderAdminNav("courier")}
        <h1 class="admin-page__title">Courier Settings</h1>
        <p class="admin-page__subtitle">The Courier Guy connection, booking rules and packaging sizes. <a href="/admin/courier-test-quote">Test quote</a> · <a href="/admin/courier-products">Product measurements</a> · <a href="/admin/courier-costs">Courier costs</a> · <a href="/admin/courier-checks">Courier checks</a></p>
        ${successMessage ? `<div class="form-banner form-banner--success">${escapeHtml(successMessage)}</div>` : ""}
        <div class="admin-order-detail__grid">${renderStatus(status)}${renderAutomation(automation)}</div>
        ${renderSettingsForm(settings, packagingProfiles)}
        <h2 class="admin-section-title">Packaging profiles</h2>
        <p class="admin-product-form__hint">Save each real bag or box you use. Paid orders get packaging and a packed weight and size automatically: the products' recorded weights plus the empty packaging. Staff only pack, confirm and approve. ${packagingProfiles.length ? "" : "None saved yet."}</p>
        ${packagingProfiles.map(renderProfileRow).join("")}
        <h3>Add a packaging profile</h3>
        ${renderProfileRow(null)}
        ${settings.bookingCostLimit !== null ? `<p class="admin-product-form__hint">Current booking cost limit: ${formatCurrency(settings.bookingCostLimit)}.</p>` : ""}
      </section>
    `;
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return renderAdminRedirecting();
    }
    return renderAdminConnectionError(isBackendUnavailable(error));
  }
}
