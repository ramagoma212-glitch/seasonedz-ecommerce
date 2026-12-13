// Milestone 206.5: owner/admin courier test quote. Prices a test route and
// test parcels with Courier Guy through the backend (POST /rates only).
// Nothing is booked or saved: no order, shipment, email, product or
// packaging measurement changes. Customer delivery fees are only compared,
// never changed.

import { getCourierSettings } from "../js/api/adminCourierApi.js";
import { getPublicDeliverySettings } from "../js/api/deliveryApi.js";
import { isBackendUnavailable, isUnauthenticated, redirectToAdminLogin, renderAdminConnectionError, renderAdminRedirecting } from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { formatCurrency, formatDate, formatDateTime } from "../js/adminFormat.js";
import { escapeHtml } from "../js/search.js";

export const TEST_QUOTE_MAX_PARCELS = 10;

export const TEST_QUOTE_PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "Northern Cape", "North West", "Western Cape"];

// Well-known public addresses, only used to price a test route.
export const TEST_QUOTE_PRESETS = {
  sandton: { label: "Sandton example", streetAddress: "83 Rivonia Road", suburb: "Sandhurst", city: "Sandton", province: "Gauteng", postalCode: "2196", type: "business" },
  "cape-town": { label: "Cape Town example", streetAddress: "19 Dock Road", suburb: "V&A Waterfront", city: "Cape Town", province: "Western Cape", postalCode: "8001", type: "business" },
};

const ERROR_TITLES = {
  NOT_CONNECTED: "Courier Guy is not connected",
  VALIDATION: "Some details need fixing",
  AUTHENTICATION: "Courier Guy rejected the API key",
  ADDRESS: "Courier Guy could not use this address or parcel",
  UNAVAILABLE: "Courier Guy is not answering right now",
  UNREADABLE: "Courier Guy's answer could not be read",
  PROVIDER: "Courier Guy refused the request",
};

function num(value) {
  return value === null || value === undefined ? "" : String(value);
}

function renderParcelFields(n, hidden) {
  const field = (name, label, step) =>
    `<div class="form-field"><label class="form-field__label" for="testQuoteP${n}${name}">${label}</label><input type="number" id="testQuoteP${n}${name}" name="p${n}_${name}" class="form-field__input" min="0" step="${step}" inputmode="decimal" data-test-quote-input="${name}" /></div>`;
  return `
      <div class="form-grid" data-test-quote-parcel="${n}"${hidden ? " hidden" : ""}>
        <p class="admin-product-form__hint"><strong>Parcel ${n}</strong></p>
        <div class="admin-product-form__row">
          ${field("weightKg", "Weight (kg)", "0.001")}
          ${field("heightCm", "Height (cm)", "0.1")}
        </div>
        <div class="admin-product-form__row">
          ${field("lengthCm", "Length (cm)", "0.1")}
          ${field("widthCm", "Width (cm)", "0.1")}
        </div>
      </div>`;
}

function renderFeeOptions(fees) {
  if (!fees) return `<option value="" data-fee="">Customer fee not available</option>`;
  return `
          <option value="door" data-fee="${escapeHtml(num(fees.courierDoorFee))}" data-label="door delivery">Door delivery: ${formatCurrency(fees.courierDoorFee)}</option>
          <option value="locker" data-fee="${escapeHtml(num(fees.courierLockerFee))}" data-label="locker delivery">Locker delivery: ${formatCurrency(fees.courierLockerFee)}</option>
          <option value="free" data-fee="0" data-label="free delivery">Free delivery (orders from ${formatCurrency(fees.freeDeliveryThreshold)}): R0.00</option>`;
}

function renderForm(status, profiles, fees) {
  const a = status.dispatchAddress;
  const from = [a.company, a.streetAddress, a.localArea, a.city, a.zone, a.code].filter(Boolean).map(escapeHtml).join(", ");
  const usable = profiles.filter((p) => p.isActive !== false);
  return `
    <form class="admin-product-form admin-product-form--wide" data-courier-test-quote-form novalidate>
      <div class="order-confirmation__card">
        <h3>From (dispatch address)</h3>
        <p data-test-quote-from>${from || "Not set yet. Add the dispatch address in Render first."}</p>
        <p class="admin-product-form__hint">Set in Render, not on this page.</p>
      </div>

      <div class="order-confirmation__card">
        <h3>To (test destination)</h3>
        <p class="admin-product-form__hint">Fill in any South African address, or start from an example:
          ${Object.entries(TEST_QUOTE_PRESETS)
            .map(([key, p]) => `<button type="button" class="btn btn--secondary btn--sm" data-action="test-quote-preset" data-preset="${key}">${escapeHtml(p.label)}</button>`)
            .join(" ")}
        </p>
        <div class="admin-product-form__row">
          <div class="form-field"><label class="form-field__label" for="testQuoteStreetAddress">Street address</label><input id="testQuoteStreetAddress" class="form-field__input" type="text" name="streetAddress" maxlength="120" autocomplete="off" /></div>
          <div class="form-field"><label class="form-field__label" for="testQuoteSuburb">Suburb</label><input id="testQuoteSuburb" class="form-field__input" type="text" name="suburb" maxlength="80" autocomplete="off" /></div>
        </div>
        <div class="admin-product-form__row">
          <div class="form-field"><label class="form-field__label" for="testQuoteCity">City</label><input id="testQuoteCity" class="form-field__input" type="text" name="city" maxlength="80" autocomplete="off" /></div>
          <div class="form-field"><label class="form-field__label" for="testQuoteProvince">Province</label><select id="testQuoteProvince" class="form-field__input" name="province">
              <option value="">Choose</option>
              ${TEST_QUOTE_PROVINCES.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join("")}
            </select></div>
          <div class="form-field"><label class="form-field__label" for="testQuotePostalCode">Postal code</label><input id="testQuotePostalCode" class="form-field__input" type="text" name="postalCode" maxlength="4" inputmode="numeric" autocomplete="off" /></div>
          <div class="form-field"><label class="form-field__label" for="testQuoteType">Address type</label><select id="testQuoteType" class="form-field__input" name="type"><option value="residential">Home</option><option value="business">Business</option></select></div>
        </div>
      </div>

      <div class="order-confirmation__card">
        <h3>Parcels</h3>
        <p class="admin-product-form__hint">Test numbers only. They are sent to Courier Guy for this quote and never saved: no order, product or packaging measurement changes, and nothing is marked verified.</p>
        <div class="admin-product-form__row">
          <div class="form-field"><label class="form-field__label" for="testQuoteParcelCount">Number of parcels</label><select id="testQuoteParcelCount" class="form-field__input" name="parcelCount" data-test-quote-parcel-count>
              ${Array.from({ length: TEST_QUOTE_MAX_PARCELS }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")}
            </select></div>
          <div class="form-field"><label class="form-field__label" for="testQuoteProfileId">Start from packaging</label><select id="testQuoteProfileId" class="form-field__input" name="profileId" data-test-quote-profile>
              <option value="">None</option>
              ${usable
                .map(
                  (p) =>
                    `<option value="${escapeHtml(p.id)}" data-length="${escapeHtml(num(p.lengthCm))}" data-width="${escapeHtml(num(p.widthCm))}" data-height="${escapeHtml(num(p.heightCm))}" data-weight="${escapeHtml(num(p.packagingWeightKg))}" data-cost="${escapeHtml(num(p.packagingCost))}">${escapeHtml(p.name)} (${escapeHtml(num(p.lengthCm))} x ${escapeHtml(num(p.widthCm))} cm${p.isVerified ? "" : ", not verified"})</option>`
                )
                .join("")}
            </select></div>
        </div>
        <div>
          <button type="button" class="btn btn--secondary btn--sm" data-action="test-quote-fill-profile">Use its size for every parcel</button>
        </div>
        <p class="admin-product-form__hint">The packaging fills in length and width (and height for boxes). Enter each packed weight and, for flyers, the packed thickness yourself.</p>
        ${Array.from({ length: TEST_QUOTE_MAX_PARCELS }, (_, i) => renderParcelFields(i + 1, i > 0)).join("")}
      </div>

      <div class="order-confirmation__card">
        <h3>Compare with what the customer pays</h3>
        <div class="form-field"><label class="form-field__label" for="testQuoteCustomerFee">Customer delivery fee</label><select id="testQuoteCustomerFee" class="form-field__input" name="customerFee" data-test-quote-fee>${renderFeeOptions(fees)}</select></div>
        <p class="admin-product-form__hint">Only a comparison. Customer prices never change from here. This tool prices delivery to an address; locker deliveries can't be priced here until Courier Guy confirms the locker details, so the locker fee is compared with a door price.</p>
      </div>

      <div class="form-banner form-banner--error" data-test-quote-error role="alert" hidden></div>
      <button type="submit" class="btn btn--primary" data-test-quote-submit>Get test quote</button>
      <p class="admin-product-form__hint">Only asks Courier Guy for prices. Nothing is booked or charged.</p>
      <div data-test-quote-results aria-live="polite"></div>
    </form>`;
}

function etaText(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return `${value} day${value === 1 ? "" : "s"}`;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : formatDate(value);
}

export function formatTestQuoteEta(from, to) {
  const a = etaText(from);
  const b = etaText(to);
  if (!a && !b) return "Not given";
  if (!a || !b || a === b) return a || b;
  return `${a} to ${b}`;
}

// Delivery profit (positive) or shortfall (negative) for one quote option:
// the customer fee minus the courier price minus any packaging cost.
export function testQuoteMargin(price, fee, packagingCost = 0) {
  if (fee === null || fee === undefined || fee === "" || !Number.isFinite(Number(fee))) return null;
  return Math.round((Number(fee) - Number(price) - Number(packagingCost || 0)) * 100) / 100;
}

function marginCell(margin) {
  if (margin === null) return `<td data-label="vs customer fee">Not known</td>`;
  if (margin < 0) return `<td data-label="vs customer fee" class="admin-fulfilment__loss" data-test-quote-margin="${margin}">${formatCurrency(-margin)} shortfall</td>`;
  return `<td data-label="vs customer fee" data-test-quote-margin="${margin}">${formatCurrency(margin)} profit</td>`;
}

function diagnosticRows(values) {
  const entries = Object.entries(values || {});
  if (!entries.length) return `<p class="admin-product-form__hint">Nothing else was returned.</p>`;
  return `<dl class="admin-test-quote-details__list">${entries.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(String(v))}</dd>`).join("")}</dl>`;
}

// Milestone 206.6: what was sent to Courier Guy, and its own breakdown of
// each price, for checking a surprising result.
export function renderTestQuoteDiagnostics(diagnostics) {
  if (!diagnostics) return "";
  const sent = diagnostics.sentParcels || [];
  return `
      <details class="admin-test-quote-details" data-test-quote-details>
        <summary>What was sent and Courier Guy's breakdown</summary>
        <p data-test-quote-sent-count><strong>Sent to Courier Guy: ${sent.length} parcel${sent.length === 1 ? "" : "s"}</strong></p>
        <ul data-test-quote-sent>
          ${sent
            .map(
              (p, i) =>
                `<li>Parcel ${i + 1}: ${escapeHtml(String(p.submitted_weight_kg))} kg, ${escapeHtml(String(p.submitted_length_cm))} x ${escapeHtml(String(p.submitted_width_cm))} x ${escapeHtml(String(p.submitted_height_cm))} cm</li>`
            )
            .join("")}
        </ul>
        ${Object.keys(diagnostics.providerSummary || {}).length ? `<p><strong>Answer details</strong></p>${diagnosticRows(diagnostics.providerSummary)}` : ""}
        ${(diagnostics.services || [])
          .map((s) => `<p><strong>${escapeHtml(s.name || "Service")}${s.code ? ` (${escapeHtml(s.code)})` : ""}</strong></p>${diagnosticRows(s.values)}`)
          .join("")}
      </details>`;
}

export function renderTestQuoteResults(result, { fee = null, feeLabel = "", packagingCost = 0 } = {}) {
  // Milestone 206.8: a locker test quote has a locker instead of an address.
  const to = result.deliveryAddress;
  const locker = result.deliveryPickupPoint;
  const toText = locker
    ? `Locker ${escapeHtml(locker.name || locker.id)} (${escapeHtml(locker.id)}${locker.provider ? `, ${escapeHtml(locker.provider)}` : ""})`
    : to
      ? [to.street_address, to.local_area, to.city, to.zone, to.code].filter(Boolean).map(escapeHtml).join(", ")
      : "";
  const parcels = result.parcels || [];
  const parcelText = parcels.map((p, i) => `Parcel ${i + 1}: ${p.weightKg} kg, ${p.lengthCm} x ${p.widthCm} x ${p.heightCm} cm`).map(escapeHtml).join("<br />");
  const cheapest = result.options.find((o) => !o.unavailableReason) || null;
  const preferredCode = result.preferredOption?.code ? String(result.preferredOption.code).toUpperCase() : null;
  const feeNote =
    fee === null || fee === undefined || fee === ""
      ? ""
      : `Compared with ${escapeHtml(feeLabel)} at ${formatCurrency(fee)}${packagingCost ? ` and packaging of ${formatCurrency(packagingCost)}` : ""}.`;

  return `
    <div class="order-confirmation__card" data-test-quote-result>
      <h3>Courier Guy prices</h3>
      <p class="admin-fulfilment__note" data-test-quote-safe>Nothing was booked or saved. Courier charges: R0.</p>
      <div class="order-confirmation__row"><span>To</span><span data-test-quote-to>${toText}</span></div>
      <div class="order-confirmation__row"><span>Parcels</span><span data-test-quote-parcel-total>${parcels.length} (total ${escapeHtml(String(result.totalWeightKg))} kg)</span></div>
      <p class="admin-product-form__hint">${parcelText}</p>
      <div class="order-confirmation__row"><span>Asked at</span><span>${formatDateTime(result.quotedAt)}</span></div>
      ${
        result.options.length
          ? `
      <div class="admin-table-wrap">
        <table class="admin-table admin-test-quote-table" data-test-quote-table>
          <thead><tr><th>Service</th><th>Code</th><th>Price (incl. VAT)</th><th>Excl. VAT</th><th>Delivery estimate</th><th>Customer fee minus cost</th></tr></thead>
          <tbody>
            ${result.options
              .map((o) => {
                const margin = testQuoteMargin(o.price, fee, packagingCost);
                const isPreferred = preferredCode && (o.serviceLevelCode || "").toUpperCase() === preferredCode;
                return `
            <tr data-test-quote-option="${escapeHtml(o.serviceLevelCode || o.serviceName)}"${o.unavailableReason ? ' class="admin-table__row--warning"' : ""}>
              <td data-label="Service">${escapeHtml(o.serviceName)}${isPreferred ? ` <span class="admin-badge admin-badge--success" data-test-quote-preferred-badge>Proposed preferred</span>` : ""}${o.unavailableReason ? `<small data-test-quote-unavailable>${escapeHtml(o.unavailableReason)}</small>` : ""}</td>
              <td data-label="Code">${escapeHtml(o.serviceLevelCode || "")}</td>
              <td data-label="Incl. VAT">${formatCurrency(o.price)}</td>
              <td data-label="Excl. VAT">${typeof o.priceExVat === "number" ? formatCurrency(o.priceExVat) : "Not given"}</td>
              <td data-label="Delivery">${escapeHtml(formatTestQuoteEta(o.etaFrom, o.etaTo))}</td>
              ${marginCell(margin)}
            </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
      ${
        cheapest
          ? `<div class="order-confirmation__row admin-total-row"><span>Cheapest total</span><span data-test-quote-cheapest>${formatCurrency(cheapest.price)} (${escapeHtml(cheapest.serviceLevelCode || cheapest.serviceName)})</span></div>`
          : ""
      }
      ${
        Array.isArray(result.preferredServiceCodes)
          ? `<div class="order-confirmation__row"><span>${result.deliveryPickupPoint ? "Proposed locker compartment" : "Proposed preferred service"}</span><span data-test-quote-preferred>${
              result.preferredOption
                ? `${escapeHtml(result.preferredOption.code || "")} at ${formatCurrency(result.preferredOption.price)}`
                : `None of ${escapeHtml(result.preferredServiceCodes.join(", ") || "the approved services")} was offered`
            }</span></div>${
              result.preferredOption?.note
                ? `<p class="${result.preferredOption.fitChecked ? "admin-fulfilment__note" : "admin-fulfilment__warning"}" data-test-quote-preferred-note>${escapeHtml(result.preferredOption.note)}</p>`
                : ""
            }`
          : ""
      }
      <p class="admin-product-form__hint">${feeNote} Prices are Courier Guy's own figures for this account. "Excl. VAT" shows only when Courier Guy gives it.</p>`
          : `<p class="admin-empty" data-test-quote-empty>${escapeHtml(result.message || "Courier Guy returned no services for this route and parcel.")}</p>`
      }
      ${renderTestQuoteDiagnostics(result.diagnostics)}
    </div>`;
}

export function renderTestQuoteError(error) {
  const errors = Array.isArray(error?.errors) ? error.errors : [];
  const kind = errors.find((e) => e.field === "kind")?.message || null;
  const details = errors.filter((e) => e.field !== "kind");
  const title = (kind && ERROR_TITLES[kind]) || (error?.status === 429 ? "Too many test quotes" : "The test quote did not work");
  return `
    <p><strong data-test-quote-error-title${kind ? ` data-kind="${escapeHtml(kind)}"` : ""}>${escapeHtml(title)}</strong></p>
    <p>${escapeHtml(error?.message || "Something went wrong.")}</p>
    ${details.length ? `<ul>${details.map((e) => `<li>${escapeHtml(e.message)}</li>`).join("")}</ul>` : ""}
    <p class="admin-product-form__hint">Nothing was booked or charged.</p>`;
}

export async function renderAdminCourierTestQuote() {
  try {
    const [settingsResponse, fees] = await Promise.all([getCourierSettings(), getPublicDeliverySettings().then((r) => r.data).catch(() => null)]);
    const { packagingProfiles, status } = settingsResponse.data;
    const connected = status.connected && status.flags.quotes;
    return `
      <section class="container admin-page">
        ${renderAdminNav("courier")}
        <a class="admin-back-link" href="/admin/courier-settings">&larr; Courier Settings</a>
        <h1 class="admin-page__title">Courier Test Quote</h1>
        <p class="admin-page__subtitle">Ask Courier Guy what a delivery would cost, without an order. Only prices are requested: nothing is booked, saved or emailed, and it costs nothing.</p>
        ${
          connected
            ? ""
            : `<p class="admin-fulfilment__warning" data-test-quote-not-connected>Courier Guy quotes are switched off or not fully set up in Render, so a test quote will fail. See <a href="/admin/courier-settings">Courier Settings</a>.</p>`
        }
        ${renderForm(status, packagingProfiles || [], fees)}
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
