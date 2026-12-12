// Milestone 206: event handlers for the admin fulfilment panel
// (components/adminFulfilmentPanel.js). Delegated on document, so they
// keep working across re-renders. Every action is re-checked server-side.

import * as api from "./api/adminCourierApi.js";
import { ApiError } from "./apiClient.js";
import { isUnauthenticated, redirectToAdminLogin, setPendingAdminMessage } from "./adminGuard.js";
import { rerenderCurrentRoute } from "./router.js";
import { escapeHtml } from "./search.js";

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

function renderQuoteOptions(options) {
  if (!options.length) return `<p class="admin-empty">No courier options came back for this parcel.</p>`;
  return `
    <ul class="admin-courier-quote-options">
      ${options
        .map((option, index) => {
          const price = Number(option.price);
          return `
          <li class="admin-courier-quote-option">
            <label class="admin-courier-quote-option__label">
              <input type="radio" name="fulfilmentService" value="${index}" data-code="${escapeHtml(option.serviceLevelCode || "")}" data-id="${escapeHtml(option.serviceLevelId || "")}" data-name="${escapeHtml(option.serviceName)}" data-price="${Number.isFinite(price) ? price : ""}" />
              <span class="admin-courier-quote-option__name">${escapeHtml(option.serviceName)}</span>
              ${option.serviceLevelCode ? `<span class="admin-courier-quote-option__code">${escapeHtml(option.serviceLevelCode)}</span>` : ""}
              <span class="admin-courier-quote-option__price">${Number.isFinite(price) ? `R${price.toFixed(2)}` : "N/A"}</span>
            </label>
          </li>`;
        })
        .join("")}
    </ul>
  `;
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
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (form.matches("[data-admin-courier-settings-form]")) {
      event.preventDefault();
      const data = new FormData(form);
      submitSettingsForm(form, "[data-admin-courier-settings-banner]", async () => {
        await api.updateCourierSettings({
          defaultPackagingProfileId: data.get("defaultPackagingProfileId") || null,
          bookingCostLimit: data.get("bookingCostLimit") || null,
          trackingEmailsEnabled: data.get("trackingEmailsEnabled") === "on",
          staffMayApproveDispatch: data.get("staffMayApproveDispatch") === "on",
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
      };
      submitSettingsForm(form, "[data-admin-measurement-banner]", async () => {
        await api.updateProductMeasurements(form.dataset.kind, form.dataset.id, payload);
        done("Measurements saved.");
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

export function setupAdminFulfilment() {
  setupCourierSettingsForms();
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
      summary.textContent = `This creates a real Courier Guy booking (${event.target.dataset.name}${Number.isFinite(price) ? `, about R${price.toFixed(2)}` : ""}) that Seasonedz Group pays for. Check the parcel and address first.`;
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
        weightKg: data.get("weightKg"),
        lengthCm: data.get("lengthCm"),
        widthCm: data.get("widthCm"),
        heightCm: data.get("heightCm"),
        confirmPacked: data.get("confirmPacked") === "on",
      };
      run(form.querySelector('button[type="submit"]'), panel, async () => {
        const response = await api.recordParcel(orderNumber, payload);
        done(response.message || "Parcel details saved.");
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
        await api.recordParcel(orderNumber, { confirmPacked: true });
        done("Order confirmed packed.");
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
        if (results) results.innerHTML = renderQuoteOptions(response.data.options || []);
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
        const waybill = await api.openWaybill(orderNumber);
        if (waybill.url) window.open(waybill.url, "_blank", "noopener");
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
