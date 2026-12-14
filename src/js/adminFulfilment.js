// Milestone 206: event handlers for the admin fulfilment panel
// (components/adminFulfilmentPanel.js). Delegated on document, so they
// keep working across re-renders. Every action is re-checked server-side.

import * as api from "./api/adminCourierApi.js";
import { updateProductCost } from "./api/adminProfitApi.js";
import { ApiError } from "./apiClient.js";
import { isUnauthenticated, redirectToAdminLogin, setPendingAdminMessage } from "./adminGuard.js";
import { rerenderCurrentRoute } from "./router.js";
import { escapeHtml } from "./search.js";
import { renderQuoteOptionList } from "../components/adminFulfilmentPanel.js";
import { TEST_QUOTE_PRESETS, renderTestQuoteError, renderTestQuoteResults } from "../pages/adminCourierTestQuote.js";
import { renderLockerCheck, renderLockerSelectionPreview, renderTrackingCheck } from "../pages/adminCourierChecks.js";
import { lockerFieldsFromChoice, lockerPickupPointFromFields, renderLockerChoices } from "./lockerChoice.js";
import { buildOrderPayload } from "./api/ordersApi.js";

function panelFor(element) {
  return element.closest("[data-fulfilment-order]");
}

function showError(panel, error) {
  if (isUnauthenticated(error)) {
    redirectToAdminLogin();
    return;
  }
  const banner = panel?.querySelector("[data-fulfilment-banner]");
  const message = error instanceof ApiError && error.message ? error.message : "Something went wrong. Please try again shortly.";
  if (banner) {
    banner.textContent = message;
    banner.hidden = false;
    banner.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function clearError(panel) {
  const banner = panel?.querySelector("[data-fulfilment-banner]");
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
}

function done(message) {
  setPendingAdminMessage(message);
  rerenderCurrentRoute();
}

async function run(button, panel, work) {
  clearError(panel);
  if (button) button.disabled = true;
  try {
    await work();
  } catch (error) {
    showError(panel, error);
  } finally {
    if (button && button.isConnected) button.disabled = false;
  }
}

function errorCode(error) {
  return error instanceof ApiError ? error.errors?.find?.((e) => e.field === "code")?.message : undefined;
}

// Milestone 206.3: the parcels of a hand-measured order. One parcel keeps
// the original single-parcel payload; several are sent as parcels[].
function manualParcelPayload(form, data) {
  const count = Number(data.get("parcelCount") || 1);
  if (!Number.isInteger(count) || count <= 1) {
    return { weightKg: data.get("weightKg"), lengthCm: data.get("lengthCm"), widthCm: data.get("widthCm"), heightCm: data.get("heightCm") };
  }
  const parcels = [{ weightKg: data.get("weightKg"), lengthCm: data.get("lengthCm"), widthCm: data.get("widthCm"), heightCm: data.get("heightCm") }];
  for (let n = 2; n <= count; n += 1) {
    parcels.push({
      weightKg: data.get(`p${n}_weightKg`),
      lengthCm: data.get(`p${n}_lengthCm`),
      widthCm: data.get(`p${n}_widthCm`),
      heightCm: data.get(`p${n}_heightCm`),
    });
  }
  return { parcels };
}

// Reads the allocation table and checks every item is placed exactly
// once. The server checks again; this only gives a quicker message.
function readAllocation(form) {
  const entries = [];
  const problems = [];
  form.querySelectorAll("[data-allocation-item]").forEach((row) => {
    const key = row.dataset.allocationItem;
    const quantity = Number(row.dataset.allocationQuantity);
    let placed = 0;
    row.querySelectorAll("[data-allocation-parcel]").forEach((input) => {
      const raw = String(input.value || "").trim();
      if (raw === "") return;
      const value = Number(raw);
      if (!Number.isInteger(value) || value < 0) {
        problems.push(`${row.dataset.allocationLabel}: use whole numbers.`);
        return;
      }
      if (value === 0) return;
      placed += value;
      entries.push({ key, parcel: Number(input.dataset.allocationParcel), quantity: value });
    });
    if (placed !== quantity) problems.push(`${row.dataset.allocationLabel}: ${placed} of ${quantity} placed.`);
  });
  return { entries, problems };
}

function renderLockerResults(lockers) {
  if (!lockers.length) return `<p class="admin-empty">No lockers found. Try a nearby town or postal code.</p>`;
  return `<ul class="admin-fulfilment__lockers">${lockers
    .map(
      (locker) => `
      <li><button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-pick-locker" data-id="${escapeHtml(locker.id)}" data-name="${escapeHtml(locker.name)}" data-provider="${escapeHtml(locker.provider || "")}" data-address="${escapeHtml(locker.address || "")}">Use</button>
      <span><strong>${escapeHtml(locker.name)}</strong>${locker.address ? `, ${escapeHtml(locker.address)}` : ""}</span></li>`
    )
    .join("")}</ul>`;
}

function showFormError(form, selector, error) {
  if (isUnauthenticated(error)) {
    redirectToAdminLogin();
    return;
  }
  const banner = form.querySelector(selector);
  if (banner) {
    banner.textContent = error instanceof ApiError && error.message ? error.message : "Something went wrong. Please try again shortly.";
    banner.hidden = false;
  }
}

// One service per line: "CODE: weight kg, length x width x height cm",
// either part optional, e.g. "ECO: 2" or "D2LS - ECO: 5 kg, 60 x 41 x 8 cm".
// The server validates codes, weights and sizes; a line that can't be read
// is sent as-is so its error shows.
const num = (raw) => Number(String(raw).replace(",", "."));
export function parseServiceLimitLines(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const colon = line.match(/^([^:=]+?)\s*[:=]\s*(.+)$/);
      if (!colon) {
        // Older form without a colon: "ECO 2".
        const legacy = line.match(/^(\S+)\s+([\d.,]+)\s*(kg)?$/i);
        return legacy ? { code: legacy[1].toUpperCase(), maxWeightKg: num(legacy[2]) } : { code: line, maxWeightKg: null };
      }
      const code = colon[1].trim().toUpperCase();
      const rest = colon[2];
      const size = rest.match(/([\d.,]+)\s*[x×]\s*([\d.,]+)\s*[x×]\s*([\d.,]+)\s*(cm)?/i);
      const withoutSize = size ? rest.replace(size[0], " ") : rest;
      const weight = withoutSize.match(/([\d.,]+)\s*(kg)?/i);
      const limit = { code };
      if (weight) limit.maxWeightKg = num(weight[1]);
      if (size) limit.maxSizeCm = [num(size[1]), num(size[2]), num(size[3])];
      return weight || size ? limit : { code, maxWeightKg: null };
    });
}

async function submitSettingsForm(form, selector, work) {
  const button = form.querySelector('button[type="submit"]');
  const banner = form.querySelector(selector);
  if (banner) banner.hidden = true;
  if (button) button.disabled = true;
  try {
    await work();
  } catch (error) {
    showFormError(form, selector, error);
  } finally {
    if (button && button.isConnected) button.disabled = false;
  }
}

function setupCourierSettingsForms() {
  // Milestone 206.13: release automatic booking after the pilot, or pause it.
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action='courier-automation']");
    if (!button) return;
    const paused = button.dataset.paused === "true";
    if (!paused && !window.confirm("Packed orders will then be booked and charged by The Courier Guy without a second approval, within your per-order and daily limits. Continue?")) return;
    const card = button.closest("[data-courier-automation]");
    const banner = card?.querySelector("[data-courier-automation-banner]");
    if (banner) banner.hidden = true;
    button.disabled = true;
    api
      .setAutomaticBookingPaused(paused)
      .then((response) => done(response.message || "Saved."))
      .catch((error) => {
        if (isUnauthenticated(error)) {
          redirectToAdminLogin();
          return;
        }
        if (banner) {
          banner.textContent = error instanceof ApiError && error.message ? error.message : "Something went wrong. Please try again shortly.";
          banner.hidden = false;
        }
      })
      .finally(() => {
        if (button.isConnected) button.disabled = false;
      });
  });

  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (form.matches("[data-admin-courier-settings-form]")) {
      event.preventDefault();
      const data = new FormData(form);
      submitSettingsForm(form, "[data-admin-courier-settings-banner]", async () => {
        await api.updateCourierSettings({
          defaultPackagingProfileId: data.get("defaultPackagingProfileId") || null,
          bookingCostLimit: data.get("bookingCostLimit") || null,
          ...(form.querySelector('[name="dailyCourierSpendLimit"]') ? { dailyCourierSpendLimit: data.get("dailyCourierSpendLimit") || null } : {}),
          trackingEmailsEnabled: data.get("trackingEmailsEnabled") === "on",
          staffMayApproveDispatch: data.get("staffMayApproveDispatch") === "on",
          ...(form.querySelector('[name="lockerParcelsPerShipment"]') ? { lockerParcelsPerShipment: data.get("lockerParcelsPerShipment") || 1 } : {}),
          ...(form.querySelector('[name="serviceParcelLimits"]') ? { serviceParcelLimits: parseServiceLimitLines(String(data.get("serviceParcelLimits") || "")) } : {}),
        });
        done("Booking rules saved.");
      });
      return;
    }
    if (form.matches("[data-admin-measurement-form]")) {
      event.preventDefault();
      const data = new FormData(form);
      const payload = {
        shippingWeightGrams: data.get("shippingWeightGrams") || null,
        shippingLengthCm: data.get("shippingLengthCm") || null,
        shippingWidthCm: data.get("shippingWidthCm") || null,
        shippingHeightCm: data.get("shippingHeightCm") || null,
        shippingWeightVerified: data.get("shippingWeightVerified") === "on",
        shippingDimensionsVerified: data.get("shippingDimensionsVerified") === "on",
        defaultPackagingProfileId: data.get("defaultPackagingProfileId") || null,
        ...(form.querySelector('[name="shippingWeightBelowScaleResolution"]') ? { shippingWeightBelowScaleResolution: data.get("shippingWeightBelowScaleResolution") === "on" } : {}),
      };
      submitSettingsForm(form, "[data-admin-measurement-banner]", async () => {
        await api.updateProductMeasurements(form.dataset.kind, form.dataset.id, payload);
        done("Measurements saved.");
      });
      return;
    }
    // Milestone 206.7: internal unit cost of a product or option. Never
    // changes a selling price.
    if (form.matches("[data-admin-cost-form]")) {
      event.preventDefault();
      const raw = String(new FormData(form).get("costPrice") ?? "").trim();
      submitSettingsForm(form, "[data-admin-cost-banner]", async () => {
        await updateProductCost(form.dataset.kind, form.dataset.id, raw === "" ? null : raw);
        done("Cost saved. Customer prices are unchanged.");
      });
      return;
    }
    if (form.matches("[data-admin-packaging-profile-form]")) {
      event.preventDefault();
      const data = new FormData(form);
      const flexible = data.get("packagingType") === "FLEXIBLE";
      const payload = {
        name: data.get("name"),
        packagingType: flexible ? "FLEXIBLE" : "RIGID",
        packagingWeightKg: data.get("packagingWeightKg") || null,
        lengthCm: data.get("lengthCm"),
        widthCm: data.get("widthCm"),
        heightCm: flexible ? null : data.get("heightCm") || null,
        heightAllowanceCm: flexible ? data.get("heightAllowanceCm") || null : null,
        packagingCost: data.get("packagingCost") || null,
        innerLengthCm: data.get("innerLengthCm") || null,
        innerWidthCm: data.get("innerWidthCm") || null,
        innerHeightCm: data.get("innerHeightCm") || null,
        maxContentsWeightKg: data.get("maxContentsWeightKg") || null,
        maxPackedWeightKg: data.get("maxPackedWeightKg") || null,
        isVerified: data.get("isVerified") === "on",
        isActive: data.get("isActive") === "on",
      };
      const id = form.dataset.profileId;
      submitSettingsForm(form, "[data-admin-packaging-profile-banner]", async () => {
        if (id) await api.updatePackagingProfile(id, payload);
        else await api.createPackagingProfile(payload);
        done(id ? "Packaging profile saved." : "Packaging profile added.");
      });
    }
  });
}

// --- Milestone 206.5: courier test quote ---------------------------------------
// Prices only: the backend calls Courier Guy's rates endpoint and stores
// nothing. The numbers typed here are never saved anywhere.

function testQuoteParcelCount(form) {
  return Math.max(1, Number(form.querySelector("[data-test-quote-parcel-count]")?.value) || 1);
}

function showTestQuoteParcels(form) {
  const count = testQuoteParcelCount(form);
  form.querySelectorAll("[data-test-quote-parcel]").forEach((group) => {
    group.hidden = Number(group.dataset.testQuoteParcel) > count;
  });
}

function testQuoteProfileOption(form) {
  const select = form.querySelector("[data-test-quote-profile]");
  return select && select.value ? select.selectedOptions[0] : null;
}

function readTestQuotePayload(form) {
  const data = new FormData(form);
  const text = (name) => String(data.get(name) || "").trim();
  const parcels = [];
  for (let n = 1; n <= testQuoteParcelCount(form); n += 1) {
    parcels.push({
      weightKg: text(`p${n}_weightKg`),
      lengthCm: text(`p${n}_lengthCm`),
      widthCm: text(`p${n}_widthCm`),
      heightCm: text(`p${n}_heightCm`),
    });
  }
  return {
    destination: {
      streetAddress: text("streetAddress"),
      suburb: text("suburb"),
      city: text("city"),
      province: text("province"),
      postalCode: text("postalCode"),
      type: text("type") || "residential",
    },
    parcels,
  };
}

function setupCourierTestQuote() {
  document.addEventListener("change", (event) => {
    const countSelect = event.target.closest("[data-test-quote-parcel-count]");
    if (countSelect) showTestQuoteParcels(countSelect.closest("form"));
  });

  document.addEventListener("click", (event) => {
    const preset = event.target.closest("[data-action='test-quote-preset']");
    if (preset) {
      const form = preset.closest("form");
      const values = TEST_QUOTE_PRESETS[preset.dataset.preset];
      if (!form || !values) return;
      for (const name of ["streetAddress", "suburb", "city", "province", "postalCode", "type"]) {
        const field = form.querySelector(`[name="${name}"]`);
        if (field) field.value = values[name];
      }
      return;
    }
    const fill = event.target.closest("[data-action='test-quote-fill-profile']");
    if (fill) {
      const form = fill.closest("form");
      const option = form && testQuoteProfileOption(form);
      if (!option) return;
      for (let n = 1; n <= testQuoteParcelCount(form); n += 1) {
        const set = (name, value) => {
          const input = form.querySelector(`[name="p${n}_${name}"]`);
          if (input && value) input.value = value;
        };
        set("lengthCm", option.dataset.length);
        set("widthCm", option.dataset.width);
        set("heightCm", option.dataset.height);
      }
    }
  });

  document.addEventListener("submit", async (event) => {
    const form = event.target;
    if (!form.matches("[data-courier-test-quote-form]")) return;
    event.preventDefault();
    const button = form.querySelector("[data-test-quote-submit]");
    const errorBox = form.querySelector("[data-test-quote-error]");
    const results = form.querySelector("[data-test-quote-results]");
    const feeOption = form.querySelector("[data-test-quote-fee]")?.selectedOptions[0] || null;
    const profile = testQuoteProfileOption(form);
    const parcelCount = testQuoteParcelCount(form);
    const packagingCost = profile && profile.dataset.cost ? Number(profile.dataset.cost) * parcelCount : 0;

    if (button) {
      button.disabled = true;
      button.textContent = "Asking Courier Guy...";
    }
    errorBox.hidden = true;
    errorBox.innerHTML = "";
    results.innerHTML = "";
    try {
      const response = await api.courierTestQuote(readTestQuotePayload(form));
      results.innerHTML = renderTestQuoteResults(response.data, {
        fee: feeOption && feeOption.dataset.fee !== "" ? Number(feeOption.dataset.fee) : null,
        feeLabel: feeOption?.dataset.label || "",
        packagingCost,
      });
    } catch (error) {
      if (isUnauthenticated(error)) {
        redirectToAdminLogin();
        return;
      }
      errorBox.innerHTML = renderTestQuoteError(error instanceof ApiError ? error : { message: "Could not reach the Seasonedz server. Check your connection and try again." });
      errorBox.hidden = false;
    } finally {
      if (button && button.isConnected) {
        button.disabled = false;
        button.textContent = "Get test quote";
      }
    }
  });
}

// --- Milestone 206.8: owner courier checks (read-only) ---------------------------

function checkBanner(selector, error) {
  const banner = document.querySelector(selector);
  if (!banner) return;
  if (!error) {
    banner.hidden = true;
    banner.textContent = "";
    return;
  }
  banner.textContent = error instanceof ApiError && error.message ? error.message : "Could not reach the Seasonedz server. Check your connection and try again.";
  banner.hidden = false;
}

async function runCheck(button, bannerSelector, work) {
  checkBanner(bannerSelector, null);
  const label = button ? button.textContent : "";
  if (button) {
    button.disabled = true;
    button.textContent = "Asking Courier Guy...";
  }
  try {
    await work();
  } catch (error) {
    if (isUnauthenticated(error)) {
      redirectToAdminLogin();
      return;
    }
    checkBanner(bannerSelector, error);
  } finally {
    if (button && button.isConnected) {
      button.disabled = false;
      button.textContent = label;
    }
  }
}

function setupCourierChecks() {
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (form.matches("[data-courier-check-lockers-form]")) {
      event.preventDefault();
      const data = new FormData(form);
      const output = document.querySelector("[data-courier-check-lockers-output]");
      runCheck(form.querySelector('button[type="submit"]'), "[data-courier-check-lockers-banner]", async () => {
        const response = await api.checkPickupPoints(String(data.get("search") || ""), String(data.get("type") || "locker"));
        if (output) output.innerHTML = renderLockerCheck(response.data);
      });
      return;
    }
    if (form.matches("[data-courier-check-waybill-form]")) {
      event.preventDefault();
      const output = form.querySelector("[data-courier-check-waybill-output]");
      const shipmentId = String(new FormData(form).get("shipmentId") || "").trim();
      runCheck(form.querySelector('button[type="submit"]'), "[data-courier-check-waybill-banner]", async () => {
        if (output) output.innerHTML = "";
        const waybill = await api.openCheckWaybill(shipmentId);
        if (output && waybill.url) {
          output.innerHTML = `<p class="admin-fulfilment__note" data-courier-check-waybill-ok>Courier Guy returned the waybill ${waybill.isBlob ? "as a PDF" : "as a link"}. <a href="${escapeHtml(waybill.url)}" target="_blank" rel="noopener">Open the waybill</a></p>`;
        }
      });
      return;
    }
    if (form.matches("[data-courier-check-checkout-form]")) {
      event.preventDefault();
      const q = String(new FormData(form).get("q") || "").trim();
      const status = document.querySelector("[data-courier-check-checkout-status]");
      const results = document.querySelector("[data-courier-check-checkout-results]");
      const saved = document.querySelector("[data-courier-check-selection-output]");
      runCheck(form.querySelector('button[type="submit"]'), "[data-courier-check-checkout-banner]", async () => {
        if (results) results.innerHTML = "";
        if (saved) saved.innerHTML = "";
        if (status) status.textContent = "";
        const response = await api.previewCheckoutLockers(q);
        const lockers = response?.data?.lockers || [];
        // The same list and wording a customer sees at checkout.
        if (results) results.innerHTML = renderLockerChoices(lockers);
        if (status) status.textContent = lockers.length ? `${lockers.length} locker${lockers.length === 1 ? "" : "s"} found. Pick one.` : "No lockers found. Try a nearby town or postal code.";
      });
      return;
    }
    if (form.matches("[data-courier-check-tracking-form]")) {
      event.preventDefault();
      const output = document.querySelector("[data-courier-check-tracking-output]");
      const reference = String(new FormData(form).get("reference") || "").trim();
      runCheck(form.querySelector('button[type="submit"]'), "[data-courier-check-tracking-banner]", async () => {
        const response = await api.checkTracking(reference);
        if (output) output.innerHTML = renderTrackingCheck(response.data);
      });
    }
  });

  document.addEventListener("click", (event) => {
    const quoteButton = event.target.closest("[data-action='courier-check-locker-quote']");
    if (quoteButton) {
      const output = document.querySelector("[data-courier-check-locker-quote-output]");
      const num = (id) => document.getElementById(id)?.value ?? "";
      const feeRaw = document.querySelector("[data-courier-check-locker-fee]")?.value ?? "";
      runCheck(quoteButton, "[data-courier-check-locker-quote-banner]", async () => {
        if (output) output.innerHTML = "";
        try {
          const response = await api.courierTestQuote({
            destinationType: "locker",
            pickupPoint: { id: quoteButton.dataset.id, provider: quoteButton.dataset.provider || null, name: quoteButton.dataset.name || null },
            parcels: [{ weightKg: num("courierCheckWeight"), lengthCm: num("courierCheckLength"), widthCm: num("courierCheckWidth"), heightCm: num("courierCheckHeight") }],
          });
          if (output) output.innerHTML = renderTestQuoteResults(response.data, { fee: feeRaw === "" ? null : Number(feeRaw), feeLabel: "the locker fee" });
          output?.scrollIntoView({ block: "nearest" });
        } catch (error) {
          if (error instanceof ApiError && !isUnauthenticated(error) && output) {
            output.innerHTML = `<div class="form-banner form-banner--error" data-courier-check-locker-quote-error>${renderTestQuoteError(error)}</div>`;
            return;
          }
          throw error;
        }
      });
      return;
    }
    const modeButton = event.target.closest("[data-action='courier-check-tracking-mode']");
    if (modeButton) {
      const observeOnly = modeButton.dataset.observe === "true";
      if (!observeOnly && !window.confirm("Tracking messages will then change order statuses and may email customers. Only do this once the logged messages look right. Continue?")) return;
      runCheck(modeButton, "[data-courier-check-mode-banner]", async () => {
        const response = await api.setTrackingMode(observeOnly);
        done(response.message || "Saved.");
      });
    }
  });
}

// Milestone 206.9: a locker picked in the preview goes through checkout's own
// field filling and order payload builder, then the server's order check.
function setupCheckoutLockerPreview() {
  document.addEventListener("change", (event) => {
    if (event.target.name !== "lockerChoice" || !event.target.closest("[data-courier-check-checkout-picker]")) return;
    const fields = lockerFieldsFromChoice(event.target);
    const payload = buildOrderPayload({
      customer: { firstName: "", lastName: "", email: "", phone: "" },
      deliveryMethod: "COURIER_LOCKER",
      deliveryAddress: undefined,
      collectionCity: undefined,
      lockerPickupPoint: lockerPickupPointFromFields(fields),
      deliveryNotes: "",
      paymentMethod: undefined,
      items: [],
      couponCode: null,
    });
    const output = document.querySelector("[data-courier-check-selection-output]");
    runCheck(null, "[data-courier-check-selection-banner]", async () => {
      const response = await api.previewLockerSelection(payload.lockerPickupPoint ?? null);
      if (output) output.innerHTML = renderLockerSelectionPreview(response.data, fields);
      output?.scrollIntoView({ block: "nearest" });
    });
  });
}

export function setupAdminFulfilment() {
  setupCourierSettingsForms();
  setupCheckoutLockerPreview();
  setupCourierTestQuote();
  setupCourierChecks();
  document.addEventListener("change", (event) => {
    const typeSelect = event.target.closest("[data-packaging-type-select]");
    if (typeSelect) {
      // Bags and boxes need different measurements.
      const form = typeSelect.closest("form");
      const flexible = typeSelect.value === "FLEXIBLE";
      form?.querySelectorAll("[data-packaging-rigid-only]").forEach((el) => (el.hidden = flexible));
      form?.querySelectorAll("[data-packaging-flexible-only]").forEach((el) => (el.hidden = !flexible));
      return;
    }
    const countSelect = event.target.closest("[data-fulfilment-parcel-count]");
    if (countSelect) {
      // Show the measurement fields for the chosen number of parcels.
      const form = countSelect.closest("form");
      const count = Number(countSelect.value) || 1;
      form?.querySelectorAll("[data-fulfilment-manual-parcel]").forEach((group) => {
        const n = Number(group.dataset.fulfilmentManualParcel);
        if (n > 1) group.hidden = n > count;
      });
      const heading = form?.querySelector("[data-fulfilment-parcel-heading]");
      if (heading) heading.hidden = count <= 1;
      return;
    }
    const select = event.target.closest("[data-packaging-profile]");
    if (select) {
      const option = select.selectedOptions[0];
      const form = select.closest("form");
      if (!option?.value || !form) return;
      // The packaging's outside size is the parcel size; its weight only
      // counts towards the total via "Use estimate".
      for (const [field, key] of [["lengthCm", "length"], ["widthCm", "width"], ["heightCm", "height"]]) {
        const input = form.querySelector(`[name="${field}"]`);
        if (input) input.value = option.dataset[key] || "";
      }
      return;
    }

    if (event.target.name === "fulfilmentService") {
      const panel = panelFor(event.target);
      const area = panel?.querySelector("[data-fulfilment-book-area]");
      const summary = panel?.querySelector("[data-fulfilment-book-summary]");
      if (!area || !summary) return;
      const price = Number(event.target.dataset.price);
      const shipments = Number(event.target.dataset.shipments) || 1;
      const what = shipments > 1 ? `${shipments} real Courier Guy bookings, one per shipment` : "a real Courier Guy booking";
      summary.textContent = `This creates ${what} (${event.target.dataset.name}${Number.isFinite(price) ? `, about R${price.toFixed(2)}${shipments > 1 ? " in total" : ""}` : ""}) that Seasonedz Group pays for. Check the parcels and address first.`;
      area.hidden = false;
    }
  });

  document.addEventListener("submit", (event) => {
    const form = event.target;
    const panel = panelFor(form);
    if (!panel) return;
    const orderNumber = panel.dataset.fulfilmentOrder;

    if (form.matches("[data-fulfilment-parcel-form]")) {
      event.preventDefault();
      const data = new FormData(form);
      const payload = {
        packagingProfileId: data.get("packagingProfileId") || undefined,
        ...manualParcelPayload(form, data),
        confirmPacked: data.get("confirmPacked") === "on",
      };
      run(form.querySelector('button[type="submit"]'), panel, async () => {
        const response = await api.recordParcel(orderNumber, payload);
        done(response.message || "Parcel details saved.");
      });
      return;
    }

    // Milestone 206.15: Pack and confirm with the actual packed weights.
    if (form.matches("[data-fulfilment-weigh-form]")) {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const data = new FormData(form);
      const payload = {
        packagingProfileId: data.get("packagingProfileId") || undefined,
        ...manualParcelPayload(form, data),
        confirmPacked: true,
      };
      run(form.querySelector('button[type="submit"]'), panel, async () => {
        const response = await api.recordParcel(orderNumber, payload);
        done(response.message || "Order confirmed packed.");
      });
      return;
    }

    if (form.matches("[data-fulfilment-allocation-form]")) {
      event.preventDefault();
      const { entries, problems } = readAllocation(form);
      const errorBox = form.querySelector("[data-fulfilment-allocation-error]");
      if (problems.length) {
        if (errorBox) {
          errorBox.textContent = `Every item must be in exactly one parcel. ${problems.join(" ")}`;
          errorBox.hidden = false;
        }
        return;
      }
      if (errorBox) errorBox.hidden = true;
      run(form.querySelector('button[type="submit"]'), panel, async () => {
        const response = await api.saveParcelAllocation(orderNumber, entries);
        done(response.message || "Parcels saved.");
      });
      return;
    }

    if (form.matches("[data-fulfilment-reconcile-created]")) {
      event.preventDefault();
      const data = new FormData(form);
      run(form.querySelector('button[type="submit"]'), panel, async () => {
        await api.reconcileBooking(orderNumber, { outcome: "CREATED", trackingNumber: data.get("trackingNumber"), courierCost: data.get("courierCost") || undefined });
        done("Existing shipment recorded. No new booking was made.");
      });
      return;
    }

    if (form.matches("[data-fulfilment-locker-search]")) {
      event.preventDefault();
      const query = String(new FormData(form).get("q") || "").trim();
      const results = form.querySelector("[data-fulfilment-locker-results]");
      run(form.querySelector('button[type="submit"]'), panel, async () => {
        const response = await api.searchLockersAdmin(query);
        if (results) results.innerHTML = renderLockerResults(response.data.lockers || []);
      });
      return;
    }

    if (form.matches("[data-fulfilment-locker-manual]")) {
      event.preventDefault();
      const data = new FormData(form);
      run(form.querySelector('button[type="submit"]'), panel, async () => {
        await api.setOrderLocker(orderNumber, { id: data.get("id"), name: data.get("name"), address: data.get("address") || undefined });
        done("Locker saved for this order.");
      });
    }
  });

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action^='fulfilment-']");
    if (!button) return;
    const panel = panelFor(button);
    if (!panel) return;
    const orderNumber = panel.dataset.fulfilmentOrder;
    const action = button.dataset.action;

    if (action === "fulfilment-confirm-packed") {
      run(button, panel, async () => {
        // Milestone 206.13: when automatic booking is live this also books
        // the courier; the message says whether it did.
        const response = await api.recordParcel(orderNumber, { confirmPacked: true });
        done(response.message || "Order confirmed packed.");
      });
      return;
    }

    if (action === "fulfilment-tracking-lookup") {
      const output = panel.querySelector("[data-fulfilment-tracking-result]");
      run(button, panel, async () => {
        const response = await api.checkTracking(button.dataset.reference || "");
        if (output) output.innerHTML = renderTrackingCheck(response.data);
      });
      return;
    }

    if (action === "fulfilment-recalculate") {
      run(button, panel, async () => {
        const response = await api.recalculatePackaging(orderNumber);
        done(response.message || "Packaging checked again.");
      });
      return;
    }

    if (action === "fulfilment-use-estimate") {
      const form = panel.querySelector("[data-fulfilment-parcel-form]");
      const note = panel.querySelector("[data-fulfilment-estimate-note]");
      const option = form?.querySelector("[data-packaging-profile]")?.selectedOptions[0];
      const contentsGrams = Number(form?.dataset.contentsGrams);
      if (!form || !option?.value || !Number.isFinite(contentsGrams)) {
        if (note) note.textContent = "Choose the packaging first so its weight and size are included.";
        return;
      }
      for (const [field, key] of [["lengthCm", "length"], ["widthCm", "width"], ["heightCm", "height"]]) {
        form.querySelector(`[name="${field}"]`).value = option.dataset[key] || "";
      }
      // Never treat an unknown packaging weight as zero.
      if (option.dataset.packagingWeight === "") {
        if (note) note.textContent = "Size filled in. This packaging's empty weight is unknown, so weigh the packed parcel.";
        return;
      }
      const totalKg = (contentsGrams + Number(option.dataset.packagingWeight) * 1000) / 1000;
      form.querySelector('[name="weightKg"]').value = String(Math.round(totalKg * 1000) / 1000);
      if (note) note.textContent = `Estimate filled in: ${contentsGrams} g of products plus the packaging.${option.dataset.height ? "" : " Measure the packed height."} Check it on the scale before saving.`;
      return;
    }

    if (action === "fulfilment-quote") {
      const results = panel.querySelector("[data-fulfilment-quote-results]");
      const area = panel.querySelector("[data-fulfilment-book-area]");
      if (area) area.hidden = true;
      run(button, panel, async () => {
        const response = await api.getCourierQuote(orderNumber);
        if (results) {
          results.innerHTML = renderQuoteOptionList(response.data.options || [], {
            deliveryFee: results.dataset.deliveryFee,
            packagingCost: results.dataset.packagingCost,
          });
        }
      });
      return;
    }

    if (action === "fulfilment-book") {
      const selected = panel.querySelector('input[name="fulfilmentService"]:checked');
      if (!selected) return;
      const overLimit = panel.querySelector('[name="confirmOverCostLimit"]');
      run(button, panel, async () => {
        try {
          await api.bookCourier(orderNumber, {
            serviceLevelCode: selected.dataset.code || undefined,
            serviceLevelId: selected.dataset.id || undefined,
            confirmOverCostLimit: overLimit ? overLimit.checked : false,
          });
          done("Courier booked. The customer has been emailed their tracking details.");
        } catch (error) {
          if (errorCode(error) === "COST_LIMIT") {
            const label = panel.querySelector("[data-fulfilment-over-limit]");
            if (label) label.hidden = false;
          }
          throw error;
        }
      });
      return;
    }

    if (action === "fulfilment-waybill") {
      run(button, panel, async () => {
        const waybill = await api.openWaybill(orderNumber, button.dataset.part || undefined);
        if (waybill.url) window.open(waybill.url, "_blank", "noopener");
      });
      return;
    }

    if (action === "fulfilment-allocation-reset") {
      run(button, panel, async () => {
        const response = await api.resetParcelAllocation(orderNumber);
        done(response.message || "Back to the automatic parcel plan.");
      });
      return;
    }

    if (action === "fulfilment-reconcile-none") {
      if (!window.confirm("Only continue if you checked the Courier Guy portal and there is NO shipment for this order. Booking will be allowed again.")) return;
      run(button, panel, async () => {
        await api.reconcileBooking(orderNumber, { outcome: "NOT_CREATED" });
        done("Booking unlocked. You can get a fresh quote and book again.");
      });
      return;
    }

    if (action === "fulfilment-ready-for-collection") {
      if (!window.confirm("Mark this order ready for collection? The customer will be emailed.")) return;
      run(button, panel, async () => {
        await api.markReadyForCollection(orderNumber);
        done("Marked ready for collection. The customer has been emailed.");
      });
      return;
    }

    if (action === "fulfilment-pick-locker") {
      run(button, panel, async () => {
        await api.setOrderLocker(orderNumber, {
          id: button.dataset.id,
          name: button.dataset.name,
          provider: button.dataset.provider || undefined,
          address: button.dataset.address || undefined,
        });
        done("Locker saved for this order.");
      });
    }
  });
}
