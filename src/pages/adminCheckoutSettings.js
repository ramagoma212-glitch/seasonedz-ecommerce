// Milestone 207: checkout payment lifecycle settings. The PayFast
// transaction lookup is optional: payment is always confirmed by PayFast's
// verified ITN, and the lookup only adds an automatic "not paid" answer
// for attempts that never got one.

import { getCheckoutSettings } from "../js/api/adminCheckoutApi.js";
import { consumePendingAdminMessage, isBackendUnavailable, isUnauthenticated, redirectToAdminLogin, renderAdminConnectionError, renderAdminRedirecting } from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { formatDate } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

export async function renderAdminCheckoutSettings() {
  try {
    const { data: s } = await getCheckoutSettings();
    const message = consumePendingAdminMessage();
    const lookupVerified = Boolean(s.payfastLookupVerifiedAt);
    return `
      <section class="container admin-page">
        ${renderAdminNav("checkout")}
        <h1 class="admin-page__title">Checkout Settings</h1>
        <p class="admin-page__subtitle">How PayFast checkouts are held while a customer pays, and the internal bank transfer reminder.</p>
        ${message ? `<div class="form-banner form-banner--success">${escapeHtml(message)}</div>` : ""}
        ${s.openExceptions ? `<div class="form-banner form-banner--error"><a href="/admin/payment-exceptions">${s.openExceptions} payment exception${s.openExceptions === 1 ? "" : "s"} need review.</a></div>` : ""}

        <h2 class="admin-section-title">1. Checkout lifecycle</h2>
        <form class="admin-product-form" data-admin-checkout-settings-form novalidate>
          <div class="form-field">
            <label class="form-field__label">
              <input type="checkbox" id="checkoutProvisionalEnabled" ${s.provisionalCheckoutEnabled ? "checked" : ""} />
              Provisional PayFast checkout ${s.provisionalCheckoutEnabled ? `(on since ${s.provisionalCheckoutActivatedAt ? formatDate(s.provisionalCheckoutActivatedAt) : "earlier"})` : "(off)"}
            </label>
            <p class="admin-product-form__hint">When on, a PayFast order is only a provisional payment record until PayFast confirms payment. Customers keep their cart until then. A payment PayFast has not answered (even after a cancel) blocks a new charge until you use Confirm not paid on the order.</p>
          </div>
          <div class="admin-product-form__row">
            <div class="form-field">
              <label class="form-field__label" for="checkoutReservationMinutes">Stock and coupon reservation (minutes)</label>
              <input type="number" id="checkoutReservationMinutes" class="form-field__input" min="${s.ranges.reservationMinutes.min}" max="${s.ranges.reservationMinutes.max}" step="1" value="${s.reservationMinutes}" />
              <p class="admin-product-form__hint">How long a provisional checkout holds its stock and coupon. Each new payment attempt extends it.</p>
            </div>
          </div>

          <h2 class="admin-section-title">2. Bank transfer follow-up</h2>
          <div class="form-field">
            <label class="form-field__label">
              <input type="checkbox" id="checkoutBankRemindersEnabled" ${s.bankTransferRemindersEnabled ? "checked" : ""} />
              Email the store about unpaid bank transfer orders
            </label>
            <p class="admin-product-form__hint">An internal reminder to the store only, once per order, never to the customer. It covers orders placed after it is switched on${s.bankTransferRemindersEnabledAt ? ` (on since ${formatDate(s.bankTransferRemindersEnabledAt)})` : ""}.</p>
          </div>
          <div class="admin-product-form__row">
            <div class="form-field">
              <label class="form-field__label" for="checkoutBankReminderDays">Remind after (days)</label>
              <input type="number" id="checkoutBankReminderDays" class="form-field__input" min="${s.ranges.bankTransferReminderDays.min}" max="${s.ranges.bankTransferReminderDays.max}" step="1" value="${s.bankTransferReminderDays}" />
            </div>
          </div>

          <div class="form-banner form-banner--error" data-admin-checkout-settings-banner hidden></div>
          <button type="submit" class="btn btn--primary">Save Settings</button>
        </form>
        <p class="admin-page__subtitle">Abandoned checkout reminder emails to customers are switched off. ${s.updatedByAdminEmail ? `Last changed by ${escapeHtml(s.updatedByAdminEmail)}.` : ""}</p>
        <p><a href="/admin/abandoned-checkouts">Abandoned checkouts</a> &middot; <a href="/admin/payment-exceptions">Payment exceptions</a></p>

        <h2 class="admin-section-title">3. PayFast transaction lookup (optional)</h2>
        <p>
          Status: <strong>${lookupVerified ? `Verified ${formatDate(s.payfastLookupVerifiedAt)}` : "Not in use"}</strong>.
          Not needed for checkout. When PayFast enables transaction history access for this account, the lookup can confirm that a payment attempt with no PayFast notification was not paid, so the customer can try again without waiting for you.
          It reads PayFast's transaction history only. It never charges or refunds anything.
        </p>
        <p><button type="button" class="btn btn--secondary" data-action="verify-payfast-lookup">Run lookup check</button></p>
        <div data-payfast-lookup-result></div>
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
