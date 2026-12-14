// Milestone 206: the admin order page's fulfilment panel. Renders the
// steps for one order (parcel, approval, booking, waybill, tracking,
// costs, history); js/adminFulfilment.js handles the buttons. The server
// re-checks every rule, so this only decides what to show.

import { escapeHtml } from "../js/search.js";
import { formatCurrency, formatDateTime, humanizeEnum } from "../js/adminFormat.js";

const STALE_MS = 2 * 60 * 1000;
// Courier statuses that need a person to look (display only; the backend
// decides real status changes).
const COURIER_STATUS_NEEDS_ATTENTION = ["cancelled", "undeliverable", "returned-to-sender", "ready-for-pickup"];

function renderLatestCourierStatus(s) {
  if (!s.lastCourierStatus) return "";
  const needsAttention = COURIER_STATUS_NEEDS_ATTENTION.includes(s.lastCourierStatus);
  return `
    <div class="order-confirmation__row">
      <span>Latest Courier Guy Status</span>
      <span><span class="admin-badge ${needsAttention ? "admin-badge--danger" : "admin-badge--neutral"}">${escapeHtml(humanizeEnum(String(s.lastCourierStatus).replace(/-/g, "_")))}</span>${s.lastCourierStatusAt ? `, ${formatDateTime(s.lastCourierStatusAt)}` : ""}</span>
    </div>
    ${needsAttention ? `<p class="admin-status-update__payment-note">This status may need admin attention. Automatic sync will not change the order or shipping status for it.</p>` : ""}
  `;
}

// Milestone 206.11: one shipment's own latest courier status (split orders).
function renderPartCourierStatus(p) {
  if (!p.lastCourierStatus) return "";
  const needsAttention = COURIER_STATUS_NEEDS_ATTENTION.includes(p.lastCourierStatus);
  const label = humanizeEnum(String(p.lastCourierStatus).replace(/-/g, "_"));
  return `<br><span class="admin-badge ${needsAttention ? "admin-badge--danger" : "admin-badge--neutral"}" data-fulfilment-shipment-courier-status>${escapeHtml(label)}</span>${p.lastCourierStatusAt ? `<br><span class="admin-fulfilment__muted">${formatDateTime(p.lastCourierStatusAt)}</span>` : ""}`;
}

function isAutomatic(f) {
  return f.parcelSource === "AUTO_STANDARD" || f.parcelSource === "AUTO_CAPACITY" || f.parcelSource === "STAFF_ALLOCATION";
}

function isBooked(order) {
  const s = order.shipping || {};
  return Boolean(s.courierShipmentId || s.trackingNumber || s.courierBookedAt);
}

// Milestone 206.3: every parcel of the order. Older responses (and
// single-parcel orders saved before 206.3) only have f.parcel.
function parcelsOf(f) {
  return Array.isArray(f.parcels) ? f.parcels : [];
}

const parcelComplete = (p) => [p.weightKg, p.lengthCm, p.widthCm, p.heightCm].every((v) => v !== null && v !== undefined);

function isVerifiedPlan(f) {
  const parcels = parcelsOf(f);
  if (!f.parcelMeasurementsVerified) return false;
  if (parcels.length === 0) return Boolean(f.parcel);
  return parcels.every((p) => p.verified && parcelComplete(p));
}

function bookedShipments(f) {
  return (f.shipments || []).filter((p) => p.status === "BOOKED");
}

function shipmentGroups(f) {
  return Array.isArray(f.shipmentGroups) ? f.shipmentGroups : [];
}

function isUnresolved(f) {
  if (!f) return false;
  if (f.bookingOutcomeUncertain) return true;
  return Boolean(f.bookingInFlightAt && Date.now() - new Date(f.bookingInFlightAt).getTime() > STALE_MS);
}

export function fulfilmentStage(order) {
  const f = order.fulfilment || {};
  const s = order.shipping || {};
  if (order.status === "CANCELLED" || order.status === "REFUNDED") return { label: "Closed", hint: "This order is cancelled or refunded. Nothing more to do." };
  if (order.paymentStatus !== "PAID") return { label: "Awaiting payment", hint: "Nothing to prepare until payment is confirmed." };
  const paidNote = order.fulfilment?.zeroTotal ? " Paid in full by discount (R0 order)." : "";
  if (order.deliveryMethod === "COLLECTION") {
    if (order.status === "DELIVERED") return { label: "Collected", hint: "The customer has their order." };
    if (f.readyForCollectionAt) return { label: "Ready for collection", hint: "The customer has been emailed. Agree a time with them." };
    return { label: "Preparing for collection", hint: "Prepare the order, then mark it ready. The customer gets an email." };
  }
  if (s.status === "DELIVERED" || order.status === "DELIVERED") return { label: "Delivered", hint: "Courier confirmed delivery." };
  if (s.status === "RETURNED") return { label: "Delivery exception", hint: "The parcel was returned. Contact the customer." };
  if (s.status === "SHIPPED") return { label: "In transit", hint: "The courier has the parcel." };
  if (isUnresolved(f)) return { label: "Booking needs checking", hint: "A booking attempt has an unknown outcome. Check the Courier Guy portal, then reconcile below." };
  if (isBooked(order)) {
    const many = (f.shipments || []).length > 1 || parcelsOf(f).length > 1;
    return { label: "Courier booked", hint: many ? "Print every waybill, attach each to its parcel, and hand the parcels to the courier." : "Print the waybill, attach it, and hand the parcel to the courier." };
  }
  if (bookedShipments(f).length > 0) {
    return { label: "Partly booked", hint: `${bookedShipments(f).length} of ${(f.shipments || []).length} shipments are booked. Approve again to book only the rest; booked shipments are never sent twice.` };
  }
  const verified = isVerifiedPlan(f);
  const automatic = isAutomatic(f);
  if (f.packedAt && verified) return { label: "Ready for dispatch", hint: `Check the quote, then approve and book the courier.${paidNote}` };
  if (f.packedAt) return { label: "Packed, measurements not verified", hint: `Booking stays blocked until the packaging and product measurements are verified, or the measured parcel is entered below.${paidNote}` };
  if (automatic && verified) return { label: "Awaiting packing", hint: `Packaging is chosen. Pack the order and confirm.${paidNote}` };
  if (automatic) return { label: "Awaiting packing", hint: `Standard packaging is chosen. Pack the order, weigh it and press Pack and confirm.${paidNote}` };
  if (f.packagingNeedsStaff) return { label: "Needs staff", hint: `Automatic packaging can't handle this order. Pack it and enter the measured parcel.${paidNote}` };
  return { label: "Awaiting packing", hint: `This order needs its parcel measured by hand.${paidNote}` };
}

function renderCourierStatusNotice(courier) {
  if (!courier.connected) {
    return `<p class="admin-fulfilment__note">Courier Guy is not connected yet, so quotes and bookings are switched off. You can still record parcels now. See <a href="/admin/courier-settings">Courier Settings</a>.</p>`;
  }
  if (!courier.bookingEnabled) {
    return `<p class="admin-fulfilment__note">Quotes work, but booking is switched off until the owner approves a live test booking. See <a href="/admin/courier-settings">Courier Settings</a>.</p>`;
  }
  return "";
}

function renderLocker(order, f) {
  if (order.deliveryMethod !== "COURIER_LOCKER") return "";
  const locker = f.locker;
  const booked = isBooked(order);
  const current = locker
    ? `<p><strong>${escapeHtml(locker.name || locker.id)}</strong>${locker.address ? `<br>${escapeHtml(locker.address)}` : ""}<br><span class="admin-fulfilment__muted">Locker id: ${escapeHtml(locker.id)}</span></p>`
    : `<p class="admin-fulfilment__warning">No locker chosen yet. Choose one with the customer before booking.</p>`;
  if (booked) return `<div class="admin-fulfilment__step"><h4>Locker</h4>${current}</div>`;

  const search = f.courier.lockerPickerEnabled
    ? `
      <form class="admin-fulfilment__inline-form" data-fulfilment-locker-search novalidate>
        <label class="form-field__label" for="fulfilmentLockerQuery">Find a locker by town, suburb or postal code</label>
        <div class="admin-fulfilment__row">
          <input id="fulfilmentLockerQuery" name="q" class="form-field__input" minlength="2" maxlength="60" autocomplete="off" />
          <button type="submit" class="btn btn--secondary btn--sm">Search</button>
        </div>
        <div data-fulfilment-locker-results></div>
      </form>`
    : `
      <form class="admin-fulfilment__inline-form" data-fulfilment-locker-manual novalidate>
        <p class="admin-fulfilment__muted">Locker search is switched off. Find the locker in the Courier Guy portal and enter it here.</p>
        <div class="form-grid">
          <div class="form-field"><label class="form-field__label" for="lockerManualId">Locker id</label><input id="lockerManualId" name="id" class="form-field__input" maxlength="100" required /></div>
          <div class="form-field"><label class="form-field__label" for="lockerManualName">Locker name</label><input id="lockerManualName" name="name" class="form-field__input" maxlength="120" required /></div>
          <div class="form-field form-field--full"><label class="form-field__label" for="lockerManualAddress">Address <span class="form-field__optional">(optional)</span></label><input id="lockerManualAddress" name="address" class="form-field__input" maxlength="200" /></div>
        </div>
        <button type="submit" class="btn btn--secondary btn--sm">Save locker</button>
      </form>`;
  return `<div class="admin-fulfilment__step"><h4>Locker</h4>${current}${search}</div>`;
}

function numberValue(value) {
  return value === null || value === undefined ? "" : String(value);
}

const STATUS_BADGES = {
  verified: `<span class="admin-badge admin-badge--success">Verified</span>`,
  unverified: `<span class="admin-badge admin-badge--neutral">Not verified</span>`,
  missing: `<span class="admin-badge admin-badge--danger">Not measured</span>`,
};

function grams(value) {
  return value === null || value === undefined ? "Unknown" : `${value} g`;
}

// What the order contains and what it should weigh, from the recorded
// product weights. Staff still weigh the packed parcel and confirm it.
function renderContents(contents) {
  if (!contents || contents.lines.length === 0) return "";
  const summary =
    contents.contentsWeightGrams !== null
      ? `Products in this order weigh <strong>${contents.contentsWeightGrams} g</strong> before packaging.`
      : `Products weigh <strong>at least ${contents.knownWeightGrams} g</strong>. ${contents.missingCount} item${contents.missingCount === 1 ? " has" : "s have"} no recorded weight, so weigh the packed parcel.`;
  return `
    <div class="admin-fulfilment__contents">
      <p>${summary}</p>
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead><tr><th>Item</th><th>Qty</th><th>Each</th><th>Total</th><th>Measurement</th></tr></thead>
          <tbody>
            ${contents.lines
              .map(
                (line) => `
              <tr>
                <td>${escapeHtml(line.label)}${line.partOf ? `<br><span class="admin-fulfilment__muted">in ${escapeHtml(line.partOf)}</span>` : ""}</td>
                <td>${line.quantity}</td>
                <td>${grams(line.unitWeightGrams)}</td>
                <td>${grams(line.totalWeightGrams)}</td>
                <td>${STATUS_BADGES[line.status] || ""}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
      ${contents.missingCount || contents.unverifiedCount ? `<p class="admin-fulfilment__muted">Record missing product weights in <a href="/admin/courier-products">Product measurements</a>.</p>` : ""}
    </div>
  `;
}

const SOURCE_LABELS = {
  AUTO_STANDARD: "Chosen automatically (standard packaging)",
  AUTO_CAPACITY: "Chosen automatically (smallest verified packaging that fits)",
  STAFF_ALLOCATION: "Parcels chosen by staff, measured automatically",
  MANUAL: "Measured by staff",
};

const MAX_MANUAL_PARCELS = 10;

// Parcels 2 and up of a hand-measured order. Hidden until "Number of
// parcels" asks for them; hidden parcels are never sent.
function renderExtraParcelFields(n, values, hidden) {
  const v = values || {};
  const field = (name, label, attrs) =>
    `<div class="form-field"><label class="form-field__label" for="fulfilmentP${n}${name}">${label}</label><input type="number" id="fulfilmentP${n}${name}" name="p${n}_${name}" class="form-field__input" ${attrs} inputmode="decimal" value="${numberValue(v[name])}" /></div>`;
  return `
    <div class="form-grid" data-fulfilment-manual-parcel="${n}" ${hidden ? "hidden" : ""}>
      <p class="form-field form-field--full"><strong>Parcel ${n}</strong></p>
      ${field("weightKg", "Packed weight (kg)", 'min="0.01" max="50" step="0.001"')}
      ${field("lengthCm", "Outside length (cm)", 'min="1" max="200" step="0.1"')}
      ${field("widthCm", "Outside width (cm)", 'min="1" max="200" step="0.1"')}
      ${field("heightCm", "Outside height (cm)", 'min="1" max="200" step="0.1"')}
    </div>`;
}

function renderManualForm(f, profiles, { open }) {
  // Only staff-confirmed or verified values are prefilled, so an estimate
  // can't be saved as a measured parcel by accident.
  const measuredParcels = f.parcelMeasurementsVerified && f.parcelSource === "MANUAL" ? parcelsOf(f) : [];
  const manualCount = Math.min(MAX_MANUAL_PARCELS, Math.max(1, measuredParcels.length));
  const parcel = measuredParcels[0] || (f.parcelMeasurementsVerified && f.parcel) || {};
  const contentsGrams = f.contents?.contentsWeightGrams ?? null;
  const describe = (p) => {
    const weight = p.packagingWeightKg === null || p.packagingWeightKg === undefined ? "empty weight unknown" : `empty ${p.packagingWeightKg} kg`;
    const size = p.packagingType === "FLEXIBLE" ? `bag ${p.lengthCm}×${p.widthCm} cm` : `outside ${p.lengthCm}×${p.widthCm}×${p.heightCm} cm`;
    return `${weight}, ${size}`;
  };
  const profileOptions = profiles
    .map(
      (p) =>
        `<option value="${escapeHtml(p.id)}" data-packaging-weight="${numberValue(p.packagingWeightKg)}" data-length="${p.lengthCm}" data-width="${p.widthCm}" data-height="${numberValue(p.heightCm)}" ${f.packagingProfileId === p.id ? "selected" : ""}>${escapeHtml(p.name)}${p.isVerified ? "" : " (not verified)"} (${escapeHtml(describe(p))})</option>`
    )
    .join("");
  const form = `
      <form data-fulfilment-parcel-form data-contents-grams="${contentsGrams === null ? "" : contentsGrams}" novalidate>
        <div class="form-grid">
          <div class="form-field form-field--full">
            <label class="form-field__label" for="fulfilmentProfile">Packaging used</label>
            <select id="fulfilmentProfile" name="packagingProfileId" class="form-field__input" data-packaging-profile>
              <option value="">${profiles.length ? "Choose the bag or box" : "No packaging profiles yet (add them in Courier Settings)"}</option>
              ${profileOptions}
            </select>
          </div>
        </div>
        ${
          contentsGrams !== null && profiles.length
            ? `<p><button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-use-estimate">Use estimate (products + packaging)</button> <span class="admin-fulfilment__muted" data-fulfilment-estimate-note></span></p>`
            : ""
        }
        <div class="form-field">
          <label class="form-field__label" for="fulfilmentParcelCount">Number of parcels</label>
          <select id="fulfilmentParcelCount" name="parcelCount" class="form-field__input" data-fulfilment-parcel-count>
            ${Array.from({ length: MAX_MANUAL_PARCELS }, (_, i) => `<option value="${i + 1}" ${i + 1 === manualCount ? "selected" : ""}>${i + 1}</option>`).join("")}
          </select>
        </div>
        <div class="form-grid" data-fulfilment-manual-parcel="1">
          <p class="form-field form-field--full" data-fulfilment-parcel-heading ${manualCount > 1 ? "" : "hidden"}><strong>Parcel 1</strong></p>
          <div class="form-field"><label class="form-field__label" for="fulfilmentWeight">Packed weight (kg) <span class="form-field__required" aria-hidden="true">*</span></label><input type="number" id="fulfilmentWeight" name="weightKg" class="form-field__input" min="0.01" max="50" step="0.001" inputmode="decimal" value="${numberValue(parcel.weightKg)}" required /></div>
          <div class="form-field"><label class="form-field__label" for="fulfilmentLength">Outside length (cm) <span class="form-field__required" aria-hidden="true">*</span></label><input type="number" id="fulfilmentLength" name="lengthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${numberValue(parcel.lengthCm)}" required /></div>
          <div class="form-field"><label class="form-field__label" for="fulfilmentWidth">Outside width (cm) <span class="form-field__required" aria-hidden="true">*</span></label><input type="number" id="fulfilmentWidth" name="widthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${numberValue(parcel.widthCm)}" required /></div>
          <div class="form-field"><label class="form-field__label" for="fulfilmentHeight">Outside height (cm) <span class="form-field__required" aria-hidden="true">*</span></label><input type="number" id="fulfilmentHeight" name="heightCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${numberValue(parcel.heightCm)}" required /></div>
        </div>
        ${Array.from({ length: MAX_MANUAL_PARCELS - 1 }, (_, i) => renderExtraParcelFields(i + 2, measuredParcels[i + 1], i + 2 > manualCount)).join("")}
        <label class="admin-fulfilment__check"><input type="checkbox" name="confirmPacked" ${f.packedAt ? "checked" : ""} /> This order is packed, and these are the final weight and size</label>
        <p class="admin-fulfilment__muted">Measured values replace the automatic ones for this order only. Booking stays blocked until final values are saved.</p>
        <button type="submit" class="btn btn--primary btn--sm">Save parcel details</button>
      </form>`;
  return open ? form : `<details class="admin-fulfilment__override"><summary>Packed differently? Change the measurements</summary>${form}</details>`;
}

const known = (value, unit) => (value === null || value === undefined ? "Unknown" : `${value} ${unit}`);

// Milestone 206.15: when the automatic parcel is only an estimate (product or
// flyer measurements not verified), Pack and confirm asks for the actual
// packed weight of each flyer. Sizes come from the automatic plan and can be
// corrected. The weights become the order's staff-confirmed parcels, so the
// courier can then be booked (automatically when that is on).
function renderWeighForm(f) {
  const planned = parcelsOf(f);
  const list = planned.length ? planned : [f.parcelEstimate || f.parcel || {}];
  const fields = list
    .map((p, i) => {
      const n = i + 1;
      const name = (field) => (n === 1 ? field : `p${n}_${field}`);
      const input = (field, label, attrs, value, required) =>
        `<div class="form-field"><label class="form-field__label" for="fulfilmentWeigh${n}${field}">${label}${required ? ' <span class="form-field__required" aria-hidden="true">*</span>' : ""}</label><input type="number" id="fulfilmentWeigh${n}${field}" name="${name(field)}" class="form-field__input" ${attrs} inputmode="decimal" value="${numberValue(value)}" required /></div>`;
      return `
        <div class="form-grid" data-fulfilment-weigh-parcel="${n}">
          ${list.length > 1 ? `<p class="form-field form-field--full"><strong>Parcel ${n}</strong></p>` : ""}
          ${input("weightKg", "Packed weight (kg)", 'min="0.01" max="50" step="0.001"', p.verified ? p.weightKg : null, true)}
          ${input("lengthCm", "Length (cm)", 'min="1" max="200" step="0.1"', p.lengthCm, false)}
          ${input("widthCm", "Width (cm)", 'min="1" max="200" step="0.1"', p.widthCm, false)}
          ${input("heightCm", "Height (cm)", 'min="1" max="200" step="0.1"', p.heightCm, false)}
        </div>`;
    })
    .join("");
  return `
    <form data-fulfilment-weigh-form novalidate>
      <input type="hidden" name="parcelCount" value="${list.length}" />
      <input type="hidden" name="packagingProfileId" value="${escapeHtml(f.packagingProfileId || "")}" />
      <p>${list.length > 1 ? `Pack the items into ${list.length} flyers as listed and write the parcel number on each. Weigh each packed flyer and enter its weight.` : "Pack the order, weigh the packed parcel and enter its weight."} The sizes come from the automatic plan; correct them if the parcel came out different.${f.courier.autoBookingActive ? " Pack and confirm then books the courier automatically within your limits, and the waybill is ready to print." : ""}</p>
      ${fields}
      <button type="submit" class="btn btn--primary btn--sm">Pack and confirm</button>
    </form>`;
}

function describeContents(p) {
  if (!p.contents || p.contents.length === 0) return `<span class="admin-fulfilment__muted">Not recorded (measured by hand)</span>`;
  return p.contents
    .map((c) => `${c.quantity} x ${escapeHtml(c.label)}${c.partOf ? ` <span class="admin-fulfilment__muted">(in ${escapeHtml(c.partOf)})</span>` : ""}`)
    .join("<br>");
}

// Milestone 206.3: one row per flyer with what goes in it.
function renderParcelTable(f) {
  const groups = shipmentGroups(f);
  const rows = parcelsOf(f)
    .map(
      (p) => `
      <tr data-fulfilment-parcel-row="${p.index}">
        <td>${p.index}${p.profileName ? `<br><span class="admin-fulfilment__muted">${escapeHtml(p.profileName)}</span>` : ""}</td>
        <td>${describeContents(p)}</td>
        <td>${known(p.weightKg, "kg")}${p.contentsWeightGrams !== null && p.contentsWeightGrams !== undefined ? `<br><span class="admin-fulfilment__muted">products ${p.contentsWeightGrams} g${p.packagingWeightKg !== null && p.packagingWeightKg !== undefined ? ` + flyer ${p.packagingWeightKg} kg` : ""}</span>` : ""}</td>
        <td>${known(p.lengthCm, "cm")} × ${known(p.widthCm, "cm")} × ${known(p.heightCm, "cm")}${p.heightAllowanceCm ? `<br><span class="admin-fulfilment__muted">includes ${p.heightAllowanceCm} cm packing allowance</span>` : ""}</td>
        <td>${p.verified ? STATUS_BADGES.verified : `<span class="admin-badge admin-badge--warning">Not verified</span>`}${p.issues && p.issues.length ? `<br><span class="admin-fulfilment__muted">${p.issues.map((i) => escapeHtml(i)).join("<br>")}</span>` : ""}</td>
      </tr>`
    )
    .join("");
  return `
    <div class="admin-table-wrap">
      <table class="admin-table" data-fulfilment-parcels>
        <thead><tr><th>Parcel</th><th>Contents</th><th>Packed weight</th><th>Size (L × W × H)</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${
      groups.length > 1
        ? `<p class="admin-fulfilment__muted" data-fulfilment-shipment-plan>Locker delivery: Courier Guy has not confirmed that one locker booking can hold several parcels, so this order goes as ${groups.length} separate shipments (${groups.map((g, i) => `shipment ${i + 1}: parcel ${g.join(", ")}`).join("; ")}), each with its own cost, tracking number and waybill.</p>`
        : ""
    }
  `;
}

function renderParcelSummary(f) {
  const parcels = parcelsOf(f);
  if (parcels.length > 1) {
    const verifiedBadge = isVerifiedPlan(f) ? STATUS_BADGES.verified : `<span class="admin-badge admin-badge--warning">Estimate, not verified</span>`;
    return `
      <div class="admin-fulfilment__parcel">
        <p><strong>${escapeHtml(SOURCE_LABELS[f.parcelSource] || "Parcels")}</strong> ${verifiedBadge}</p>
        <div class="order-confirmation__row"><span>Parcels</span><span data-fulfilment-parcel-total>${parcels.length}${f.packagingProfileName ? ` x ${escapeHtml(f.packagingProfileName)}` : ""}</span></div>
        ${f.contentsWeightGrams !== null && f.contentsWeightGrams !== undefined ? `<div class="order-confirmation__row"><span>Products</span><span>${f.contentsWeightGrams} g in total</span></div>` : ""}
        ${renderParcelTable(f)}
      </div>
    `;
  }
  const p = f.parcel || f.parcelEstimate || {};
  const badge = f.parcelMeasurementsVerified && f.parcel
    ? `<span class="admin-badge admin-badge--success">Verified</span>`
    : `<span class="admin-badge admin-badge--warning">Estimate, not verified</span>`;
  return `
    <div class="admin-fulfilment__parcel">
      <p><strong>${escapeHtml(SOURCE_LABELS[f.parcelSource] || "Parcel")}</strong> ${badge}</p>
      ${f.packagingProfileName ? `<div class="order-confirmation__row"><span>Packaging</span><span>${escapeHtml(f.packagingProfileName)}</span></div>` : ""}
      <div class="order-confirmation__row"><span>Packed weight</span><span>${known(p.weightKg, "kg")}</span></div>
      <div class="order-confirmation__row"><span>Length × width</span><span>${known(p.lengthCm, "cm")} × ${known(p.widthCm, "cm")}</span></div>
      <div class="order-confirmation__row"><span>Packed height</span><span>${known(p.heightCm, "cm")}</span></div>
      ${f.contentsWeightGrams !== null && f.contentsWeightGrams !== undefined ? `<div class="order-confirmation__row"><span>Products</span><span>${f.contentsWeightGrams} g${f.packagingWeightKg !== null && f.packagingWeightKg !== undefined ? ` + packaging ${f.packagingWeightKg} kg` : ""}</span></div>` : ""}
    </div>
  `;
}

// Milestone 206.3: for unusual orders staff decide which items go in
// which flyer. Every item must be placed exactly once (checked here and
// again on the server); each flyer is then measured automatically.
function renderAllocationEditor(f) {
  const allocation = f.allocation;
  if (!allocation || !allocation.available || !allocation.items.length) return "";
  const totalUnits = allocation.items.reduce((sum, item) => sum + item.quantity, 0);
  if (totalUnits < 2) return "";
  const parcels = parcelsOf(f);
  const columns = Math.min(20, totalUnits, Math.max(2, parcels.length + 1));
  const placed = (key, index) => parcels[index - 1]?.contents?.find((c) => c.key === key)?.quantity || 0;
  const rows = allocation.items
    .map(
      (item) => `
      <tr data-allocation-item="${escapeHtml(item.key)}" data-allocation-quantity="${item.quantity}" data-allocation-label="${escapeHtml(item.label)}">
        <td>${escapeHtml(item.label)}${item.partOf ? `<br><span class="admin-fulfilment__muted">in ${escapeHtml(item.partOf)}</span>` : ""}</td>
        <td>${item.quantity}</td>
        ${Array.from({ length: columns }, (_, i) => `<td><input type="number" class="form-field__input admin-fulfilment__allocation-input" min="0" max="${item.quantity}" step="1" inputmode="numeric" aria-label="${escapeHtml(item.label)} in parcel ${i + 1}" data-allocation-parcel="${i + 1}" value="${placed(item.key, i + 1) || ""}" /></td>`).join("")}
      </tr>`
    )
    .join("");
  return `
    <details class="admin-fulfilment__override" data-fulfilment-allocation>
      <summary>Unusual order? Choose which items go in each flyer</summary>
      <form data-fulfilment-allocation-form novalidate>
        <p class="admin-fulfilment__muted">Put every item in exactly one parcel. Leave unused parcels empty. Each flyer is checked and measured with the same rules as the automatic plan.</p>
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Item</th><th>Qty</th>${Array.from({ length: columns }, (_, i) => `<th>Parcel ${i + 1}</th>`).join("")}</tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <p class="admin-fulfilment__warning" data-fulfilment-allocation-error hidden></p>
        <button type="submit" class="btn btn--primary btn--sm">Save parcels</button>
      </form>
    </details>
  `;
}

function renderParcelStep(order, f, profiles) {
  if (isBooked(order) || bookedShipments(f).length > 0) {
    const many = parcelsOf(f).length > 1;
    return f.parcel || many ? `<div class="admin-fulfilment__step"><h4>${many ? "Parcels" : "Parcel"}</h4>${renderParcelSummary(f)}</div>` : "";
  }
  const ready = isVerifiedPlan(f);
  const automatic = isAutomatic(f);
  const parcelCount = parcelsOf(f).length;
  const contents = f.contents && f.contents.lines.length ? `<details class="admin-fulfilment__override"${ready || automatic ? "" : " open"}><summary>What's in this parcel</summary>${renderContents(f.contents)}</details>` : "";

  if (ready || automatic) {
    // Standard orders: packaging is chosen automatically. An unverified
    // estimate can still be packed; booking waits for verified values.
    const estimateNote = ready
      ? ""
      : `<p class="admin-fulfilment__warning">${escapeHtml(f.autoPackagingNote || "These measurements are an estimate.")} The actual packed weight is needed before booking: enter it below. Verified <a href="/admin/courier-settings">packaging</a> and <a href="/admin/courier-products">product measurements</a> make this one click.</p>`;
    return `
      <div class="admin-fulfilment__step">
        <h4>1. Pack the order</h4>
        ${renderParcelSummary(f)}
        ${estimateNote}
        ${
          !ready
            ? `${f.packedAt ? `<p class="admin-fulfilment__muted">Packed ${formatDateTime(f.packedAt)}. Enter the actual weight to allow booking.</p>` : ""}${renderWeighForm(f)}`
            : f.packedAt
              ? `<p class="admin-fulfilment__done">Packed ${formatDateTime(f.packedAt)}.</p>`
              : `<p>${parcelCount > 1 ? `Pack the items into ${parcelCount} flyers as listed, write the parcel number on each, then press Pack and confirm.` : "Pack the items in this packaging, then press Pack and confirm."} Nothing needs typing.${f.courier.autoBookingActive ? " The courier is then booked automatically within your limits, and the waybill is ready to print." : ""}</p>
               <button type="button" class="btn btn--primary btn--sm" data-action="fulfilment-confirm-packed">Pack and confirm</button>`
        }
        ${!ready ? `<p class="admin-fulfilment__muted"><button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-recalculate">Choose packaging again</button></p>` : ""}
        ${f.parcelSource === "STAFF_ALLOCATION" ? `<p class="admin-fulfilment__muted">Staff chose these parcels. <button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-allocation-reset">Back to the automatic plan</button></p>` : ""}
        ${contents}
        ${renderAllocationEditor(f)}
        ${renderManualForm(f, profiles, { open: false })}
      </div>
    `;
  }

  return `
    <div class="admin-fulfilment__step">
      <h4>1. Pack and measure the parcel</h4>
      ${f.packagingNeedsStaff ? `<p><span class="admin-badge admin-badge--danger">Needs staff</span></p>` : ""}
      <p class="admin-fulfilment__warning">${escapeHtml(f.autoPackagingNote || "No packaging was chosen automatically for this order.")}</p>
      <p class="admin-fulfilment__muted">Weigh and measure this parcel by hand, or add the missing verified measurements and packaging, then <button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-recalculate">Choose packaging again</button></p>
      ${contents}
      ${renderManualForm(f, profiles, { open: true })}
    </div>
  `;
}

// Shared with js/adminFulfilment.js (fresh quotes). Each price is the
// total for the whole order; split locker orders also list every
// shipment's price. A service that can't carry a parcel is shown but
// can't be chosen. Options costing more than the delivery fee the
// customer paid (packaging included) are flagged.
export function renderQuoteOptionList(options, { deliveryFee = null, packagingCost = null } = {}) {
  if (!options.length) return `<p class="admin-empty">No courier options came back for this parcel.</p>`;
  const fee = deliveryFee === null || deliveryFee === undefined || deliveryFee === "" ? null : Number(deliveryFee);
  const packaging = Number(packagingCost) || 0;
  return `
    <ul class="admin-courier-quote-options">
      ${options
        .map((option, index) => {
          const price = Number(option.price);
          const shipments = Array.isArray(option.shipments) ? option.shipments : [];
          const unavailable = option.unavailableReason ? String(option.unavailableReason) : "";
          const overFee = Number.isFinite(price) && fee !== null && Number.isFinite(fee) && price + packaging > fee;
          return `
          <li class="admin-courier-quote-option">
            <label class="admin-courier-quote-option__label">
              <input type="radio" name="fulfilmentService" value="${index}" data-code="${escapeHtml(option.serviceLevelCode || "")}" data-id="${escapeHtml(option.serviceLevelId || "")}" data-name="${escapeHtml(option.serviceName)}" data-price="${Number.isFinite(price) ? price : ""}" data-shipments="${shipments.length || 1}" ${unavailable ? "disabled" : ""} />
              <span class="admin-courier-quote-option__name">${escapeHtml(option.serviceName)}</span>
              ${option.serviceLevelCode ? `<span class="admin-courier-quote-option__code">${escapeHtml(option.serviceLevelCode)}</span>` : ""}
              <span class="admin-courier-quote-option__price">${Number.isFinite(price) ? `R${price.toFixed(2)}` : "N/A"}${shipments.length > 1 ? " total" : ""}</span>
            </label>
            ${shipments.length > 1 ? `<p class="admin-fulfilment__muted" data-fulfilment-quote-shipments>${shipments.map((sh, i) => `Shipment ${i + 1} (parcel ${(sh.parcels || []).join(", ")}): R${Number(sh.price).toFixed(2)}`).join("; ")}</p>` : ""}
            ${unavailable ? `<p class="admin-fulfilment__warning" data-fulfilment-quote-unavailable>${escapeHtml(unavailable)}</p>` : ""}
            ${overFee && !unavailable ? `<p class="admin-fulfilment__warning" data-fulfilment-over-fee>Costs more than the ${formatCurrency(fee)} delivery fee the customer paid${packaging ? " (packaging included)" : ""}.</p>` : ""}
          </li>`;
        })
        .join("")}
    </ul>
  `;
}

function renderStoredQuote(f) {
  if (!f.quote || !f.quote.options.length) return "";
  return `
    <p class="admin-fulfilment__muted">Quote fetched ${formatDateTime(f.quote.quotedAt)}. Prices are checked again when you approve.</p>
    ${renderQuoteOptionList(f.quote.options, { deliveryFee: f.costs?.deliveryCharged, packagingCost: f.costs?.packagingCost })}
  `;
}

function renderApproveStep(order, f) {
  if (isBooked(order) || isUnresolved(f) || !f.packedAt || order.paymentStatus !== "PAID") return "";
  if (order.deliveryMethod === "COURIER_LOCKER" && !f.locker) return "";
  const limit = f.courier.bookingCostLimit;
  const parcelCount = parcelsOf(f).length || 1;
  const groupCount = shipmentGroups(f).length || 1;
  const covers =
    parcelCount > 1 ? `The quote covers all ${parcelCount} parcels${groupCount > 1 ? ` as ${groupCount} separate shipments` : " in one shipment"}.` : "The quote uses the parcel saved above.";
  const autoNote = f.courier.autoBookingActive
    ? `<p class="admin-fulfilment__muted" data-fulfilment-auto-note>Automatic booking is on: packed orders book themselves within your limits${limit !== null ? ` (${formatCurrency(limit)} per order` : ""}${f.courier.dailyCourierSpendLimit !== null && f.courier.dailyCourierSpendLimit !== undefined ? `, ${formatCurrency(f.courier.dailyCourierSpendLimit)} per day)` : limit !== null ? ")" : ""}. Approve here only an order it left for a person.</p>`
    : "";
  const approveNote = !f.canApproveDispatch
    ? `<p class="admin-fulfilment__warning">Only an admin can approve a courier booking. Ask an admin to approve this one.</p>`
    : !f.courier.bookingEnabled
      ? `<p class="admin-fulfilment__muted">Booking is switched off, so you can review quotes but not book yet.</p>`
      : "";
  return `
    <div class="admin-fulfilment__step" data-fulfilment-approve>
      <h4>2. Review the quote and approve dispatch</h4>
      ${autoNote}
      <p class="admin-fulfilment__muted">${covers}${limit !== null ? ` Your booking cost limit is ${formatCurrency(limit)} for the whole order; anything above it needs an extra confirmation.` : " No booking cost limit is set (Courier Settings)."}</p>
      <button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-quote" ${f.courier.connected ? "" : "disabled"}>${f.quote ? "Refresh quote" : "Get courier quote"}</button>
      <div data-fulfilment-quote-results data-delivery-fee="${numberValue(f.costs?.deliveryCharged)}" data-packaging-cost="${numberValue(f.costs?.packagingCost)}">${renderStoredQuote(f)}</div>
      ${approveNote}
      ${isVerifiedPlan(f) ? "" : `<p class="admin-fulfilment__warning">The parcel measurements are not verified yet, so this order can't be booked. A quote on the estimate is for guidance only.</p>`}
      <div class="admin-fulfilment__confirm" data-fulfilment-book-area hidden>
        <p class="admin-fulfilment__warning" data-fulfilment-book-summary></p>
        <label class="admin-fulfilment__check" data-fulfilment-over-limit hidden><input type="checkbox" name="confirmOverCostLimit" /> I accept this cost above our booking limit</label>
        <button type="button" class="btn btn--primary btn--sm" data-action="fulfilment-book" ${f.canApproveDispatch && f.courier.bookingEnabled ? "" : "disabled"}>Approve &amp; book courier</button>
      </div>
    </div>
  `;
}

function renderReconcileStep(f) {
  if (!isUnresolved(f)) return "";
  const unresolvedPart = (f.shipments || []).find((p) => p.status === "UNCERTAIN" || p.status === "IN_FLIGHT");
  return `
    <div class="admin-fulfilment__step admin-fulfilment__step--alert">
      <h4>Booking outcome unknown</h4>
      <p>The last booking attempt didn't give a clear answer, so a courier booking may already exist. To avoid paying twice, booking is locked.</p>
      ${unresolvedPart ? `<p data-fulfilment-unresolved-part><strong>Shipment ${unresolvedPart.partIndex} of ${(f.shipments || []).length}</strong> (parcel ${unresolvedPart.parcels.join(", ")}) is the one to check. Shipments already booked are not affected.</p>` : ""}
      <ol class="admin-fulfilment__list">
        <li>Log in to the Courier Guy portal and search for this order number.</li>
        <li>Tell this page what you found.</li>
      </ol>
      <div class="admin-fulfilment__row">
        <button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-reconcile-none" ${f.canApproveDispatch ? "" : "disabled"}>No shipment exists, allow booking again</button>
      </div>
      <form class="admin-fulfilment__inline-form" data-fulfilment-reconcile-created novalidate>
        <p><strong>A shipment exists:</strong> record it without booking again.</p>
        <div class="form-grid">
          <div class="form-field"><label class="form-field__label" for="reconcileTracking">Tracking number</label><input id="reconcileTracking" name="trackingNumber" class="form-field__input" maxlength="100" required /></div>
          <div class="form-field"><label class="form-field__label" for="reconcileCost">Courier cost <span class="form-field__optional">(optional)</span></label><input type="number" id="reconcileCost" name="courierCost" class="form-field__input" min="0" step="0.01" inputmode="decimal" /></div>
        </div>
        <button type="submit" class="btn btn--secondary btn--sm" ${f.canApproveDispatch ? "" : "disabled"}>Record existing shipment</button>
      </form>
    </div>
  `;
}

const SHIPMENT_STATUS = {
  BOOKED: `<span class="admin-badge admin-badge--success">Booked</span>`,
  FAILED: `<span class="admin-badge admin-badge--danger">Not booked</span>`,
  UNCERTAIN: `<span class="admin-badge admin-badge--danger">Check portal</span>`,
  IN_FLIGHT: `<span class="admin-badge admin-badge--warning">Booking</span>`,
  PENDING: `<span class="admin-badge admin-badge--neutral">Waiting</span>`,
};

// Milestone 206.3: a split locker order lists every shipment with its own
// tracking number, cost and waybill.
function renderShipmentsStep(order, f) {
  const shipments = f.shipments || [];
  const booked = isBooked(order);
  const total = bookedShipments(f).reduce((sum, p) => sum + (Number(p.courierCost) || 0), 0);
  const rows = shipments
    .map(
      (p) => `
      <tr data-fulfilment-shipment="${p.partIndex}">
        <td>${p.partIndex}</td>
        <td>${p.parcels.join(", ")}</td>
        <td>${SHIPMENT_STATUS[p.status] || escapeHtml(p.status)}${p.error && p.status !== "BOOKED" ? `<br><span class="admin-fulfilment__muted">${escapeHtml(p.error)}</span>` : ""}${renderPartCourierStatus(p)}</td>
        <td>${p.trackingNumber ? escapeHtml(p.trackingNumber) : ""}${p.trackingUrl ? `<br><a href="${escapeHtml(p.trackingUrl)}" target="_blank" rel="noopener noreferrer">Track</a>` : ""}${p.parcelReferences && p.parcelReferences.length ? `<br><span class="admin-fulfilment__muted">${p.parcelReferences.map((r) => escapeHtml(r)).join(", ")}</span>` : ""}</td>
        <td>${p.courierCost !== null && p.courierCost !== undefined ? formatCurrency(p.courierCost) : p.quotedCost !== null && p.quotedCost !== undefined ? `${formatCurrency(p.quotedCost)} quoted` : ""}</td>
        <td>${p.status === "BOOKED" ? `<button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-waybill" data-part="${p.partIndex}" ${f.courier.connected ? "" : "disabled"}>Waybill ${p.partIndex}</button>` : ""}</td>
      </tr>`
    )
    .join("");
  return `
    <div class="admin-fulfilment__step" data-fulfilment-shipments>
      <h4>${booked ? "Courier booked" : "Shipments"}: ${shipments.length} separate shipments</h4>
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead><tr><th>Shipment</th><th>Parcels</th><th>Status</th><th>Tracking</th><th>Cost</th><th>Waybill</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="order-confirmation__row"><span>Booked so far</span><span>${bookedShipments(f).length} of ${shipments.length}, ${formatCurrency(total)}</span></div>
      ${bookedShipments(f).length ? renderWaybillState(f) : ""}
      ${f.courier.connected ? renderTrackingLookup(bookedShipments(f).map((p) => p.trackingNumber)) : ""}
      ${booked ? `<p class="admin-fulfilment__muted">Each shipment shows its own latest Courier Guy status. When automatic tracking is set to apply updates, the order moves on only once every shipment has reached that stage, so it is marked delivered only when all of them are delivered. While tracking is observe only, mark this order shipped and delivered yourself.</p>` : ""}
    </div>
  `;
}

// Milestone 206.13: after a booking the server checks that Courier Guy has
// the waybill; the latest result per shipment is shown here.
function renderWaybillState(f) {
  // Events come newest first. A split order has one check per shipment, so
  // every check since the last booking counts: any not ready is shown.
  const events = f.events || [];
  const lastBooked = events.findIndex((e) => e.type === "BOOKED");
  const checks = (lastBooked === -1 ? events : events.slice(0, lastBooked)).filter((e) => e.type === "WAYBILL_READY" || e.type === "WAYBILL_NOT_READY");
  if (!checks.length) return "";
  const notReady = checks.filter((e) => e.type === "WAYBILL_NOT_READY");
  return notReady.length
    ? notReady.map((e) => `<p class="admin-fulfilment__warning" data-fulfilment-waybill-state="not-ready">${escapeHtml(e.message)}</p>`).join("")
    : `<p data-fulfilment-waybill-state="ready"><span class="admin-badge admin-badge--success">Waybill ready to print</span></p>`;
}

// Milestone 206.13: a read-only Courier Guy tracking lookup (admins only).
function renderTrackingLookup(references) {
  const refs = references.filter(Boolean);
  if (!refs.length) return "";
  return `
    <div class="admin-fulfilment__row" data-fulfilment-tracking-lookup>
      ${refs.map((ref, i) => `<button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-tracking-lookup" data-reference="${escapeHtml(ref)}">Look up tracking${refs.length > 1 ? ` ${i + 1}` : ""}</button>`).join("")}
    </div>
    <div data-fulfilment-tracking-result></div>`;
}

function renderBookedStep(order, f) {
  if ((f.shipments || []).length > 0) return renderShipmentsStep(order, f);
  if (!isBooked(order)) return "";
  const s = order.shipping;
  return `
    <div class="admin-fulfilment__step">
      <h4>Courier booked</h4>
      <div class="order-confirmation__row"><span>Service</span><span>${escapeHtml(s.courierServiceName || "The Courier Guy")}${s.courierServiceCode ? ` (${escapeHtml(s.courierServiceCode)})` : ""}</span></div>
      ${s.trackingNumber ? `<div class="order-confirmation__row"><span>Tracking number</span><span>${escapeHtml(s.trackingNumber)}</span></div>` : ""}
      ${parcelsOf(f).length > 1 ? `<div class="order-confirmation__row"><span>Parcels</span><span>${parcelsOf(f).length} in this shipment${(f.courierParcelReferences || []).length ? ` (${f.courierParcelReferences.map((r) => escapeHtml(r)).join(", ")})` : ""}</span></div>` : ""}
      ${s.trackingUrl ? `<div class="order-confirmation__row"><span>Tracking link</span><a href="${escapeHtml(s.trackingUrl)}" target="_blank" rel="noopener noreferrer">Track shipment</a></div>` : ""}
      ${s.courierBookedAt ? `<div class="order-confirmation__row"><span>Booked</span><span>${formatDateTime(s.courierBookedAt)}</span></div>` : ""}
      ${renderLatestCourierStatus(s)}
      ${(f.courierParcelsDelivered || []).length && (f.courierParcelReferences || []).length > 1 && s.status !== "DELIVERED" ? `<div class="order-confirmation__row" data-fulfilment-parcels-delivered><span>Parcels delivered</span><span>${f.courierParcelsDelivered.length} of ${f.courierParcelReferences.length}. The order is marked delivered once every parcel is.</span></div>` : ""}
      ${s.courierShipmentId ? `${renderWaybillState(f)}<button type="button" class="btn btn--primary btn--sm" data-action="fulfilment-waybill" ${f.courier.connected ? "" : "disabled"}>Open waybill to print</button>` : `<p class="admin-fulfilment__muted">This booking was recorded by hand, so print the waybill from the Courier Guy portal.</p>`}
      ${f.courier.connected ? renderTrackingLookup([s.trackingNumber]) : ""}
    </div>
  `;
}

function renderCosts(f) {
  const c = f.costs;
  const money = (value) => (value === null || value === undefined ? "Not known yet" : formatCurrency(value));
  return `
    <div class="admin-fulfilment__step">
      <h4>Delivery costs</h4>
      <div class="order-confirmation__row"><span>Charged to customer</span><span>${formatCurrency(c.deliveryCharged)}</span></div>
      <div class="order-confirmation__row"><span>Courier estimate</span><span>${money(c.estimatedCourierCost)}</span></div>
      <div class="order-confirmation__row"><span>Courier actual</span><span>${money(c.actualCourierCost)}</span></div>
      <div class="order-confirmation__row"><span>Packaging</span><span>${money(c.packagingCost)}</span></div>
      <div class="order-confirmation__row"><span>Delivery profit or loss</span><span class="${c.profitOrLoss !== null && c.profitOrLoss < 0 ? "admin-fulfilment__loss" : ""}">${money(c.profitOrLoss)}</span></div>
      ${c.costExceedsCharge ? `<p class="admin-fulfilment__warning">Delivery costs more than the customer paid for delivery on this order.</p>` : ""}
      ${!c.costExceedsCharge && f.quoteCheck?.exceedsDeliveryFee ? `<p class="admin-fulfilment__warning" data-fulfilment-quote-over-fee>The cheapest courier quote (${formatCurrency(f.quoteCheck.cheapestTotal)}${c.packagingCost ? " plus packaging" : ""}) is more than the ${formatCurrency(c.deliveryCharged)} delivery fee the customer paid.</p>` : ""}
    </div>
  `;
}

function renderHistory(events) {
  if (!events || events.length === 0) return `<div class="admin-fulfilment__step"><h4>Courier history</h4><p class="admin-fulfilment__muted">Nothing recorded yet.</p></div>`;
  return `
    <div class="admin-fulfilment__step">
      <h4>Courier history</h4>
      <ul class="admin-status-timeline">
        ${events
          .map(
            (event) => `
          <li class="admin-status-timeline__item">
            <p class="admin-status-timeline__meta">${formatDateTime(event.createdAt)}, ${escapeHtml(humanizeEnum(event.type))}${event.actorEmail ? `, ${escapeHtml(event.actorEmail)}` : `, ${escapeHtml(humanizeEnum(event.source))}`}</p>
            <p class="admin-status-timeline__note">${escapeHtml(event.message)}</p>
          </li>`
          )
          .join("")}
      </ul>
    </div>
  `;
}

function renderCollectionPanel(order, f) {
  const stage = fulfilmentStage(order);
  const canMark = order.paymentStatus === "PAID" && !f.readyForCollectionAt && order.status !== "CANCELLED" && order.status !== "REFUNDED" && order.status !== "DELIVERED";
  return `
    <div class="admin-fulfilment" data-fulfilment-order="${escapeHtml(order.orderNumber)}">
      <h3>Collection</h3>
      <p class="admin-fulfilment__stage"><span class="admin-badge admin-badge--neutral">${escapeHtml(stage.label)}</span> ${escapeHtml(stage.hint)}</p>
      <div class="form-banner form-banner--error" data-fulfilment-banner hidden></div>
      <p>Collection point: <strong>${escapeHtml(order.collectionCity || "To be confirmed")}</strong>. No courier is ever booked for collection orders.</p>
      ${f.readyForCollectionAt ? `<p class="admin-fulfilment__done">Marked ready ${formatDateTime(f.readyForCollectionAt)}.</p>` : ""}
      ${canMark ? `<button type="button" class="btn btn--primary btn--sm" data-action="fulfilment-ready-for-collection">Mark ready for collection and email the customer</button>` : ""}
      ${renderHistory(f.events)}
    </div>
  `;
}

// Milestone 206.13: automatic booking left this packed order for a person.
// Milestone 206.15: these holds clear themselves (the order books itself once
// the pilot is verified or automatic booking is resumed).
const WAITING_HOLDS = ["Waiting for the first automatic booking to be verified", "Automatic booking is paused"];

function renderAutoHeld(order, f) {
  if (!f.autoBookingHeldReason || isBooked(order)) return "";
  const waiting = WAITING_HOLDS.some((prefix) => f.autoBookingHeldReason.startsWith(prefix));
  const when = f.autoBookingHeldAt ? ` (held ${formatDateTime(f.autoBookingHeldAt)})` : "";
  return `
    <div class="admin-fulfilment__step admin-fulfilment__step--alert" data-fulfilment-auto-held data-waiting="${waiting ? "true" : "false"}">
      <h4>${waiting ? "Waiting to book" : "Needs a person"}</h4>
      <p>${escapeHtml(f.autoBookingHeldReason)}</p>
      <p class="admin-fulfilment__muted">${waiting ? `Nothing to do: it books itself, or approve it below now${when}.` : `Approve the booking below, or fix the cause and press Pack and confirm again${when}.`}</p>
    </div>`;
}

export function renderFulfilmentPanel(order, profiles = []) {
  const f = order.fulfilment;
  if (!f) return "";
  if (order.deliveryMethod === "COLLECTION") return renderCollectionPanel(order, f);
  const stage = fulfilmentStage(order);
  return `
    <div class="admin-fulfilment" data-fulfilment-order="${escapeHtml(order.orderNumber)}">
      <h3>Fulfilment</h3>
      <p class="admin-fulfilment__stage"><span class="admin-badge admin-badge--neutral">${escapeHtml(stage.label)}</span> ${escapeHtml(stage.hint)}</p>
      ${renderCourierStatusNotice(f.courier)}
      ${renderAutoHeld(order, f)}
      <div class="form-banner form-banner--error" data-fulfilment-banner hidden></div>
      ${order.paymentStatus === "PAID" ? `${renderLocker(order, f)}${renderParcelStep(order, f, profiles)}${renderApproveStep(order, f)}` : ""}
      ${renderReconcileStep(f)}
      ${renderBookedStep(order, f)}
      ${renderCosts(f)}
      ${renderHistory(f.events)}
    </div>
  `;
}
