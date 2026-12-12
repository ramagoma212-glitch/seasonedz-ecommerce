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
      <div class="order-confirmation__row"><span>Automatic booking after packing</span>${onOff(status.flags.autoBooking)}</div>
      <div class="order-confirmation__row"><span>Checkout locker picker</span>${onOff(status.flags.lockerPicker)}</div>
      <div class="order-confirmation__row"><span>Tracking updates (webhook)</span>${onOff(status.flags.statusSync)}</div>
      <p class="admin-product-form__hint">These switches are set in Render, not here, so a mistake on this page can never start spending money.</p>
    </div>

    <div class="order-confirmation__card">
      <h3>Dispatch address</h3>
      <p>${address || "Not set yet."}</p>
      <div class="order-confirmation__row"><span>Dispatch contact set</span>${onOff(status.dispatchContactConfigured)}</div>
      <div class="order-confirmation__row"><span>Services allowed for automatic booking</span><span>${status.approvedServiceCodes.length ? status.approvedServiceCodes.map(escapeHtml).join(", ") : "None"}</span></div>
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

function renderSettingsForm(settings) {
  return `
    <form class="admin-product-form" data-admin-courier-settings-form novalidate>
      <h2 class="admin-section-title">Booking rules</h2>
      <div class="admin-product-form__row">
        <div class="form-field">
          <label class="form-field__label" for="courierCostLimit">Booking cost limit (R) <span class="form-field__optional">(optional)</span></label>
          <input type="number" id="courierCostLimit" name="bookingCostLimit" class="form-field__input" min="1" max="10000" step="0.01" inputmode="decimal" value="${settings.bookingCostLimit ?? ""}" />
          <p class="admin-product-form__hint">A booking quoted above this needs an extra confirmation. Automatic booking never runs without a limit and never goes over it.</p>
        </div>
      </div>
      <label class="admin-fulfilment__check"><input type="checkbox" name="trackingEmailsEnabled" ${settings.trackingEmailsEnabled ? "checked" : ""} /> Email customers their tracking number when a courier is booked</label>
      <label class="admin-fulfilment__check"><input type="checkbox" name="staffMayApproveDispatch" ${settings.staffMayApproveDispatch ? "checked" : ""} /> Allow staff (not only admins) to approve courier bookings</label>
      <div class="form-banner form-banner--error" data-admin-courier-settings-banner hidden></div>
      <button type="submit" class="btn btn--primary">Save booking rules</button>
    </form>
  `;
}

function renderProfileRow(profile) {
  return `
    <form class="admin-packaging-profile" data-admin-packaging-profile-form data-profile-id="${escapeHtml(profile?.id || "")}" novalidate>
      <div class="admin-packaging-profile__fields">
        <div class="form-field"><label class="form-field__label">Name</label><input name="name" class="form-field__input" maxlength="80" value="${escapeHtml(profile?.name || "")}" required /></div>
        <div class="form-field"><label class="form-field__label">Empty packaging weight (kg)</label><input type="number" name="packagingWeightKg" class="form-field__input" min="0.001" max="10" step="0.001" inputmode="decimal" value="${profile?.packagingWeightKg ?? ""}" required /></div>
        <div class="form-field"><label class="form-field__label">Outside length (cm)</label><input type="number" name="lengthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.lengthCm ?? ""}" required /></div>
        <div class="form-field"><label class="form-field__label">Outside width (cm)</label><input type="number" name="widthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.widthCm ?? ""}" required /></div>
        <div class="form-field"><label class="form-field__label">Outside height (cm)</label><input type="number" name="heightCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.heightCm ?? ""}" required /></div>
        <div class="form-field"><label class="form-field__label">Packaging cost (R)</label><input type="number" name="packagingCost" class="form-field__input" min="0" max="1000" step="0.01" inputmode="decimal" value="${profile?.packagingCost ?? ""}" /></div>
      </div>
      <p class="admin-product-form__hint">For orders with several items, also give the inside size and the most it can safely hold:</p>
      <div class="admin-packaging-profile__fields">
        <div class="form-field"><label class="form-field__label">Inside length (cm)</label><input type="number" name="innerLengthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.innerLengthCm ?? ""}" /></div>
        <div class="form-field"><label class="form-field__label">Inside width (cm)</label><input type="number" name="innerWidthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${profile?.innerWidthCm ?? ""}" /></div>
        <div class="form-field"><label class="form-field__label">Inside height (cm)</label><input type="number" name="innerHeightCm" class="form-field__input" min="0.1" max="200" step="0.1" inputmode="decimal" value="${profile?.innerHeightCm ?? ""}" /></div>
        <div class="form-field"><label class="form-field__label">Max contents weight (kg)</label><input type="number" name="maxContentsWeightKg" class="form-field__input" min="0.01" max="50" step="0.01" inputmode="decimal" value="${profile?.maxContentsWeightKg ?? ""}" /></div>
      </div>
      <label class="admin-fulfilment__check"><input type="checkbox" name="isVerified" ${profile?.isVerified ? "checked" : ""} /> Verified: weighed and measured from the real packaging (only verified profiles are used automatically)</label>
      <label class="admin-fulfilment__check"><input type="checkbox" name="isActive" ${profile === null || profile.isActive ? "checked" : ""} /> Active</label>
      <div class="form-banner form-banner--error" data-admin-packaging-profile-banner hidden></div>
      <button type="submit" class="btn btn--secondary btn--sm">${profile ? "Save profile" : "Add profile"}</button>
    </form>
  `;
}

export async function renderAdminCourierSettings() {
  try {
    const response = await getCourierSettings();
    const { settings, packagingProfiles, status } = response.data;
    const successMessage = consumePendingAdminMessage();

    return `
      <section class="container admin-page">
        ${renderAdminNav("courier")}
        <h1 class="admin-page__title">Courier Settings</h1>
        <p class="admin-page__subtitle">The Courier Guy connection, booking rules and packaging sizes. <a href="/admin/courier-products">Product measurements</a> · <a href="/admin/courier-costs">Courier costs</a></p>
        ${successMessage ? `<div class="form-banner form-banner--success">${escapeHtml(successMessage)}</div>` : ""}
        <div class="admin-order-detail__grid">${renderStatus(status)}</div>
        ${renderSettingsForm(settings)}
        <h2 class="admin-section-title">Packaging profiles</h2>
        <p class="admin-product-form__hint">Save each real box or envelope you use: its weight when empty and its outside size when packed. Staff pick one per order; the order page adds the products' recorded weights to give an estimate, which staff confirm on the scale. ${packagingProfiles.length ? "" : "None saved yet."}</p>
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
