// Milestone 207: delegated Admin actions for the checkout lifecycle pages
// (settings, PayFast lookup check, payment exceptions, payment attempts,
// test orders). The backend re-checks every rule and the admin's role.

import { acceptPaymentException, confirmAttemptNotPaid, resolvePaymentException, setTestOrder, updateCheckoutSettings, verifyPayfastLookup } from "./api/adminCheckoutApi.js";
import { setPendingAdminMessage } from "./adminGuard.js";
import { rerenderCurrentRoute } from "./router.js";
import { ApiError } from "./apiClient.js";
import { escapeHtml } from "./search.js";

function errorText(error) {
  return error instanceof ApiError ? error.message : "Could not reach the server. Please try again.";
}

function showBanner(el, message) {
  if (!el) return;
  el.hidden = false;
  el.textContent = message;
}

async function saveSettings(form) {
  const banner = form.querySelector("[data-admin-checkout-settings-banner]");
  if (banner) banner.hidden = true;
  const enabledBox = form.querySelector("#checkoutProvisionalEnabled");
  const changes = {
    reservationMinutes: Number(form.querySelector("#checkoutReservationMinutes")?.value),
    bankTransferReminderDays: Number(form.querySelector("#checkoutBankReminderDays")?.value),
    bankTransferRemindersEnabled: Boolean(form.querySelector("#checkoutBankRemindersEnabled")?.checked),
  };
  if (enabledBox && !enabledBox.disabled) changes.provisionalCheckoutEnabled = enabledBox.checked;
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    await updateCheckoutSettings(changes);
    setPendingAdminMessage("Checkout settings saved.");
    rerenderCurrentRoute();
  } catch (error) {
    showBanner(banner, errorText(error));
  } finally {
    if (button) button.disabled = false;
  }
}

async function runLookupCheck(button) {
  const out = document.querySelector("[data-payfast-lookup-result]");
  button.disabled = true;
  if (out) out.innerHTML = "<p>Checking with PayFast…</p>";
  try {
    const { data } = await verifyPayfastLookup();
    const columns = data.columns?.length ? `<p><small>Columns PayFast sent: ${escapeHtml(data.columns.join(", "))}</small></p>` : "";
    const outcomeText = { found: "found", not_found: "not found", found_with_different_payment_id: "found, different PayFast id" };
    const checks = data.checks?.length
      ? `<table class="admin-table"><thead><tr><th>Order</th><th>Store record</th><th>PayFast history</th><th>Agrees</th></tr></thead><tbody>${data.checks
          .map((c) => `<tr><td>${escapeHtml(c.orderNumber)}</td><td>${c.expected === "paid" ? "Paid" : "Not paid"}</td><td>${escapeHtml(outcomeText[c.outcome] || c.outcome)}</td><td>${c.passed ? "Yes" : "<strong>No</strong>"}</td></tr>`)
          .join("")}</tbody></table>`
      : "";
    const d = data.diagnostics;
    const resultText = { accepted: "Accepted", refused: "Refused", unreachable: "Could not reach PayFast", readable: "Readable", not_run: "Not checked" };
    const diagnostics = d
      ? `<details class="admin-diagnostics"${data.verified ? "" : " open"}><summary>Diagnostics (safe to share)</summary><dl>
          <dt>PayFast mode</dt><dd>${escapeHtml(d.mode)}</dd>
          <dt>API host</dt><dd>${escapeHtml(d.apiHost)}</dd>
          <dt>Merchant ID</dt><dd>${escapeHtml(d.merchantIdEnding || "not set")}</dd>
          <dt>Passphrase configured</dt><dd>${d.passphraseConfigured ? "Yes" : "No"}</dd>
          <dt>Timestamp format</dt><dd>${escapeHtml(d.timestampFormat)}</dd>
          <dt>Credentials (PayFast ping)</dt><dd>${escapeHtml(resultText[d.credentials.result] || d.credentials.result)}${d.credentials.httpStatus ? ` (HTTP ${d.credentials.httpStatus})` : ""}. ${escapeHtml(d.credentials.detail)}</dd>
          <dt>Transaction history</dt><dd>${escapeHtml(resultText[d.history.result] || d.history.result)}${d.history.httpStatus ? ` (HTTP ${d.history.httpStatus})` : ""}. ${escapeHtml(d.history.detail)}</dd>
        </dl></details>`
      : "";
    if (out) out.innerHTML = `<div class="form-banner ${data.verified ? "form-banner--success" : "form-banner--error"}">${escapeHtml(data.message)}</div>${checks}${diagnostics}${columns}`;
    if (data.verified) {
      setPendingAdminMessage(data.message);
      rerenderCurrentRoute();
    }
  } catch (error) {
    if (out) out.innerHTML = `<div class="form-banner form-banner--error">${escapeHtml(errorText(error))}</div>`;
  } finally {
    button.disabled = false;
  }
}

async function decideException(form, action) {
  const id = form.dataset.paymentExceptionForm;
  const note = form.querySelector('[name="note"]')?.value.trim() || "";
  const banner = form.querySelector("[data-payment-exception-banner]");
  if (banner) banner.hidden = true;
  if (note.length < 3) {
    showBanner(banner, "Please add a short note explaining the decision.");
    return;
  }
  const confirmText = action === "accept" ? "Accept this payment and confirm the order? Stock will be re-checked and reserved." : "Resolve this exception without confirming an order?";
  if (!window.confirm(confirmText)) return;
  form.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    if (action === "accept") await acceptPaymentException(id, note);
    else await resolvePaymentException(id, note);
    setPendingAdminMessage(action === "accept" ? "Payment accepted and order confirmed." : "Payment exception resolved.");
    rerenderCurrentRoute();
  } catch (error) {
    showBanner(banner, errorText(error));
    form.querySelectorAll("button").forEach((b) => (b.disabled = false));
  }
}

async function attemptNotPaid(button) {
  const note = window.prompt("You checked the PayFast dashboard and this attempt was not paid. Add a short note:");
  if (!note || note.trim().length < 3) return;
  button.disabled = true;
  try {
    await confirmAttemptNotPaid(button.dataset.reference, note.trim());
    setPendingAdminMessage("Payment attempt confirmed as not paid.");
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    showBanner(document.querySelector("[data-checkout-panel-error]"), errorText(error));
  }
}

async function toggleTestOrder(button) {
  const makeTest = button.dataset.isTest !== "true";
  const note = window.prompt(makeTest ? "Why is this an internal test order?" : "Why should this no longer be a test order?");
  if (!note || note.trim().length < 3) return;
  button.disabled = true;
  try {
    await setTestOrder(button.dataset.orderNumber, makeTest, note.trim());
    setPendingAdminMessage(makeTest ? "Marked as an internal test order." : "No longer marked as a test order.");
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    showBanner(document.querySelector("[data-checkout-panel-error]"), errorText(error));
  }
}

export function setupAdminCheckoutActions() {
  document.addEventListener("submit", (event) => {
    const settingsForm = event.target.closest("[data-admin-checkout-settings-form]");
    if (settingsForm) {
      event.preventDefault();
      saveSettings(settingsForm);
      return;
    }
    const exceptionForm = event.target.closest("[data-payment-exception-form]");
    if (exceptionForm) {
      event.preventDefault();
      decideException(exceptionForm, event.submitter?.dataset.exceptionAction === "accept" ? "accept" : "resolve");
    }
  });

  document.addEventListener("click", (event) => {
    const el = event.target.closest("[data-action]");
    if (!el) return;
    const action = el.dataset.action;
    if (action === "verify-payfast-lookup") runLookupCheck(el);
    else if (action === "confirm-attempt-not-paid") attemptNotPaid(el);
    else if (action === "toggle-test-order") toggleTestOrder(el);
  });
}
