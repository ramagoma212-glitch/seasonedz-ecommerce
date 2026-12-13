// Milestone 206: product shipping measurements. One unit of each product
// or variant; bundles show the weight of their parts (their own weight is
// never used). Missing and unverified measurements are flagged.

import { listPackagingProfiles, listProductMeasurements } from "../js/api/adminCourierApi.js";
import {
  consumePendingAdminMessage,
  isBackendUnavailable,
  isUnauthenticated,
  redirectToAdminLogin,
  renderAdminConnectionError,
  renderAdminRedirecting,
} from "../js/adminGuard.js";
import { renderAdminNav } from "../components/adminNav.js";
import { escapeHtml } from "../js/search.js";

function value(v) {
  return v === null || v === undefined ? "" : String(v);
}

function flag(row) {
  // Milestone 206.3: a 0.00 reading is below the scale's resolution, not a
  // weight of zero. Still blocks booking until weighed more precisely.
  if (row.shippingWeightGrams === null && row.shippingWeightBelowScaleResolution) return `<span class="admin-badge admin-badge--warning">Too light for the scale (read 0.00)</span>`;
  if (row.shippingWeightGrams === null) return `<span class="admin-badge admin-badge--danger">Weight not measured</span>`;
  if (!row.shippingWeightVerified) return `<span class="admin-badge admin-badge--neutral">Weight not verified</span>`;
  return `<span class="admin-badge admin-badge--success">Weight verified</span>`;
}

let packagingProfilesForPage = [];
let storeDefaultProfileId = null;

const profileName = (id) => packagingProfilesForPage.find((p) => p.id === id)?.name || null;

// An empty choice is not "nothing": a variant uses its product's
// packaging, and a product uses the store's standard packaging.
function inheritedLabel(inheritFromProductId) {
  if (inheritFromProductId !== undefined) {
    const name = profileName(inheritFromProductId ?? storeDefaultProfileId);
    return name ? `Same as the product (${name})` : "Same as the product";
  }
  const name = profileName(storeDefaultProfileId);
  return name ? `Store standard (${name})` : "None (staff measure by hand)";
}

function renderPackagingSelect(row, profiles, inheritFromProductId) {
  const options = profiles
    .map((p) => `<option value="${escapeHtml(p.id)}" ${row.defaultPackagingProfileId === p.id ? "selected" : ""}>${escapeHtml(p.name)}${p.isVerified ? "" : " (not verified yet)"}</option>`)
    .join("");
  const effectiveId = row.defaultPackagingProfileId ?? (inheritFromProductId !== undefined ? inheritFromProductId ?? storeDefaultProfileId : storeDefaultProfileId);
  const effective = profiles.find((p) => p.id === effectiveId);
  return `
    <div class="form-field form-field--full">
      <label class="form-field__label">Packaging</label>
      <select name="defaultPackagingProfileId" class="form-field__input">
        <option value="">${escapeHtml(inheritedLabel(inheritFromProductId))}</option>
        ${options}
      </select>
      ${effective && !effective.isVerified ? `<p class="admin-fulfilment__warning">${escapeHtml(effective.name)} is not verified yet, so its parcels are estimates only and can't be booked until it is verified.</p>` : ""}
    </div>
  `;
}

function sizeBadge(row) {
  if (row.shippingDimensionsVerified) return `<span class="admin-badge admin-badge--success">Size verified</span>`;
  if (row.shippingLengthCm !== null && row.shippingWidthCm !== null && row.shippingHeightCm === null) return `<span class="admin-badge admin-badge--danger">Thickness not measured</span>`;
  return `<span class="admin-badge admin-badge--neutral">Size not verified</span>`;
}

function renderForm(kind, id, label, row, inheritFromProductId) {
  return `
    <form class="admin-measurement" data-admin-measurement-form data-kind="${kind}" data-id="${escapeHtml(id)}" novalidate>
      <div class="admin-measurement__head"><strong>${escapeHtml(label)}</strong> ${flag(row)} ${sizeBadge(row)}</div>
      <div class="admin-packaging-profile__fields">
        <div class="form-field"><label class="form-field__label">Weight (g)</label><input type="number" name="shippingWeightGrams" class="form-field__input" min="1" max="50000" step="1" inputmode="numeric" value="${value(row.shippingWeightGrams)}" /></div>
        <div class="form-field"><label class="form-field__label">Length (cm)</label><input type="number" name="shippingLengthCm" class="form-field__input" min="0.1" max="200" step="0.1" inputmode="decimal" value="${value(row.shippingLengthCm)}" /></div>
        <div class="form-field"><label class="form-field__label">Width (cm)</label><input type="number" name="shippingWidthCm" class="form-field__input" min="0.1" max="200" step="0.1" inputmode="decimal" value="${value(row.shippingWidthCm)}" /></div>
        <div class="form-field"><label class="form-field__label">Height or thickness (cm)</label><input type="number" name="shippingHeightCm" class="form-field__input" min="0.1" max="200" step="0.1" inputmode="decimal" value="${value(row.shippingHeightCm)}" /></div>
      </div>
      ${renderPackagingSelect(row, packagingProfilesForPage, inheritFromProductId)}
      <label class="admin-fulfilment__check"><input type="checkbox" name="shippingWeightVerified" ${row.shippingWeightVerified ? "checked" : ""} /> Weight measured on a scale</label>
      <label class="admin-fulfilment__check"><input type="checkbox" name="shippingWeightBelowScaleResolution" ${row.shippingWeightBelowScaleResolution ? "checked" : ""} /> The scale read 0.00 (too light to weigh). Leave the weight empty; orders with this item stay blocked from booking until it is weighed on a more precise scale.</label>
      <label class="admin-fulfilment__check"><input type="checkbox" name="shippingDimensionsVerified" ${row.shippingDimensionsVerified ? "checked" : ""} /> Length, width and height measured</label>
      <div class="form-banner form-banner--error" data-admin-measurement-banner hidden></div>
      <button type="submit" class="btn btn--secondary btn--sm">Save</button>
    </form>
  `;
}

function renderBundleForm(product) {
  return `
    <form class="admin-fulfilment__inline-form" data-admin-measurement-form data-kind="product" data-id="${escapeHtml(product.id)}" novalidate>
      <input type="hidden" name="shippingWeightGrams" value="" />
      ${renderPackagingSelect(product, packagingProfilesForPage)}
      <div class="form-banner form-banner--error" data-admin-measurement-banner hidden></div>
      <button type="submit" class="btn btn--secondary btn--sm">Save default packaging</button>
    </form>
  `;
}

function renderBundle(product) {
  const b = product.bundle;
  const total = b.weightGrams !== null ? `<strong>${b.weightGrams} g</strong> from its parts` : `<span class="admin-badge admin-badge--danger">Incomplete</span> a part has no recorded weight`;
  return `
    <div class="admin-measurement">
      <div class="admin-measurement__head"><strong>${escapeHtml(product.name)}</strong> <span class="admin-badge admin-badge--neutral">Bundle</span></div>
      <p>${total}.</p>
      <ul class="admin-fulfilment__list">
        ${b.components.map((c) => `<li>${c.quantity} × ${escapeHtml(c.label)}: ${c.weightGrams === null ? "not measured" : `${c.weightGrams} g${c.status === "unverified" ? " (not verified)" : ""}`}</li>`).join("")}
      </ul>
      <p class="admin-fulfilment__muted">A bundle's weight always comes from its parts, so it is never counted twice.</p>
      ${renderBundleForm(product)}
    </div>
  `;
}

export async function renderAdminCourierProducts() {
  try {
    const [response, profilesResponse] = await Promise.all([listProductMeasurements(), listPackagingProfiles().catch(() => null)]);
    const products = response.data.products || [];
    packagingProfilesForPage = profilesResponse?.data?.profiles || [];
    storeDefaultProfileId = response.data.storeDefaultPackagingProfileId ?? null;
    const successMessage = consumePendingAdminMessage();
    const singles = products.filter((p) => !p.bundle);
    const bundles = products.filter((p) => p.bundle);
    const missing = singles.reduce((n, p) => n + (p.variants.length ? p.variants.filter((v) => v.shippingWeightGrams === null && p.shippingWeightGrams === null).length : p.shippingWeightGrams === null ? 1 : 0), 0);

    return `
      <section class="container admin-page">
        ${renderAdminNav("courier")}
        <a class="admin-back-link" href="/admin/courier-settings">&larr; Courier Settings</a>
        <h1 class="admin-page__title">Product measurements</h1>
        <p class="admin-page__subtitle">The weight and size of one unit of each product. Paid orders get their packed weight and size from these automatically; a parcel can only be booked once every value it uses is verified. For books in the A4 flyer, measure the thickness too. ${missing ? `<strong>${missing} item${missing === 1 ? " has" : "s have"} no weight yet.</strong>` : ""}</p>
        ${successMessage ? `<div class="form-banner form-banner--success">${escapeHtml(successMessage)}</div>` : ""}
        <h2 class="admin-section-title">Products</h2>
        ${singles
          .map((p) =>
            p.variants.length
              ? `<h3>${escapeHtml(p.name)}</h3>${p.variants.map((v) => renderForm("variant", v.id, v.label, v, p.defaultPackagingProfileId ?? null)).join("")}`
              : renderForm("product", p.id, p.name, p)
          )
          .join("")}
        <h2 class="admin-section-title">Bundles</h2>
        ${bundles.length ? bundles.map(renderBundle).join("") : `<p class="admin-empty">No bundles.</p>`}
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
