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

function isAutomatic(f) {
  return f.parcelSource === "AUTO_STANDARD" || f.parcelSource === "AUTO_CAPACITY";
}

function isBooked(order) {
  const s = order.shipping || {};
  return Boolean(s.courierShipmentId || s.trackingNumber || s.courierBookedAt);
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
  if (isBooked(order)) return { label: "Courier booked", hint: "Print the waybill, attach it, and hand the parcel to the courier." };
  const verified = Boolean(f.parcel && f.parcelMeasurementsVerified);
  const automatic = isAutomatic(f);
  if (f.packedAt && verified) return { label: "Ready for dispatch", hint: `Check the quote, then approve and book the courier.${paidNote}` };
  if (f.packedAt) return { label: "Packed, measurements not verified", hint: `Booking stays blocked until the packaging and product measurements are verified, or the measured parcel is entered below.${paidNote}` };
  if (automatic && verified) return { label: "Awaiting packing", hint: `Packaging is chosen. Pack the order and confirm.${paidNote}` };
  if (automatic) return { label: "Awaiting packing", hint: `Standard packaging is chosen. Pack the order and confirm. The measurements are an estimate until verified.${paidNote}` };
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
  MANUAL: "Measured by staff",
};

function renderManualForm(f, profiles, { open }) {
  // Only staff-confirmed or verified values are prefilled, so an estimate
  // can't be saved as a measured parcel by accident.
  const parcel = (f.parcelMeasurementsVerified && f.parcel) || {};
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
        <div class="form-grid">
          <div class="form-field"><label class="form-field__label" for="fulfilmentWeight">Packed weight (kg) <span class="form-field__required" aria-hidden="true">*</span></label><input type="number" id="fulfilmentWeight" name="weightKg" class="form-field__input" min="0.01" max="50" step="0.001" inputmode="decimal" value="${numberValue(parcel.weightKg)}" required /></div>
          <div class="form-field"><label class="form-field__label" for="fulfilmentLength">Outside length (cm) <span class="form-field__required" aria-hidden="true">*</span></label><input type="number" id="fulfilmentLength" name="lengthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${numberValue(parcel.lengthCm)}" required /></div>
          <div class="form-field"><label class="form-field__label" for="fulfilmentWidth">Outside width (cm) <span class="form-field__required" aria-hidden="true">*</span></label><input type="number" id="fulfilmentWidth" name="widthCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${numberValue(parcel.widthCm)}" required /></div>
          <div class="form-field"><label class="form-field__label" for="fulfilmentHeight">Outside height (cm) <span class="form-field__required" aria-hidden="true">*</span></label><input type="number" id="fulfilmentHeight" name="heightCm" class="form-field__input" min="1" max="200" step="0.1" inputmode="decimal" value="${numberValue(parcel.heightCm)}" required /></div>
        </div>
        <label class="admin-fulfilment__check"><input type="checkbox" name="confirmPacked" ${f.packedAt ? "checked" : ""} /> This order is packed, and these are the final weight and size</label>
        <p class="admin-fulfilment__muted">Measured values replace the automatic ones for this order only. Booking stays blocked until final values are saved.</p>
        <button type="submit" class="btn btn--primary btn--sm">Save parcel details</button>
      </form>`;
  return open ? form : `<details class="admin-fulfilment__override"><summary>Packed differently? Change the measurements</summary>${form}</details>`;
}

function renderParcelSummary(f) {
  const p = f.parcel || f.parcelEstimate || {};
  const known = (value, unit) => (value === null || value === undefined ? "Unknown" : `${value} ${unit}`);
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

function renderParcelStep(order, f, profiles) {
  if (isBooked(order)) {
    return f.parcel ? `<div class="admin-fulfilment__step"><h4>Parcel</h4>${renderParcelSummary(f)}</div>` : "";
  }
  const ready = f.parcel && f.parcelMeasurementsVerified;
  const automatic = isAutomatic(f);
  const contents = f.contents && f.contents.lines.length ? `<details class="admin-fulfilment__override"${ready || automatic ? "" : " open"}><summary>What's in this parcel</summary>${renderContents(f.contents)}</details>` : "";

  if (ready || automatic) {
    // Standard orders: packaging is chosen automatically. An unverified
    // estimate can still be packed; booking waits for verified values.
    const estimateNote = ready
      ? ""
      : `<p class="admin-fulfilment__warning">${escapeHtml(f.autoPackagingNote || "These measurements are an estimate.")} Booking stays blocked until every value is verified. Update <a href="/admin/courier-settings">packaging</a> or <a href="/admin/courier-products">product measurements</a> (open orders update automatically), or enter the measured parcel below.</p>`;
    return `
      <div class="admin-fulfilment__step">
        <h4>1. Pack the order</h4>
        ${renderParcelSummary(f)}
        ${estimateNote}
        ${
          f.packedAt
            ? `<p class="admin-fulfilment__done">Packed ${formatDateTime(f.packedAt)}.</p>`
            : `<p>Pack the items in this packaging, then confirm. Nothing needs typing.</p>
               <button type="button" class="btn btn--primary btn--sm" data-action="fulfilment-confirm-packed">Confirm packed</button>`
        }
        ${!ready ? `<p class="admin-fulfilment__muted"><button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-recalculate">Choose packaging again</button></p>` : ""}
        ${contents}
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

function renderStoredQuote(f) {
  if (!f.quote || !f.quote.options.length) return "";
  return `
    <p class="admin-fulfilment__muted">Quote fetched ${formatDateTime(f.quote.quotedAt)}. Prices are checked again when you approve.</p>
    <ul class="admin-courier-quote-options">
      ${f.quote.options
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

function renderApproveStep(order, f) {
  if (isBooked(order) || isUnresolved(f) || !f.packedAt || order.paymentStatus !== "PAID") return "";
  if (order.deliveryMethod === "COURIER_LOCKER" && !f.locker) return "";
  const limit = f.courier.bookingCostLimit;
  const approveNote = !f.canApproveDispatch
    ? `<p class="admin-fulfilment__warning">Only an admin can approve a courier booking. Ask an admin to approve this one.</p>`
    : !f.courier.bookingEnabled
      ? `<p class="admin-fulfilment__muted">Booking is switched off, so you can review quotes but not book yet.</p>`
      : "";
  return `
    <div class="admin-fulfilment__step" data-fulfilment-approve>
      <h4>2. Review the quote and approve dispatch</h4>
      <p class="admin-fulfilment__muted">The quote uses the parcel saved above.${limit !== null ? ` Your booking cost limit is ${formatCurrency(limit)}; anything above it needs an extra confirmation.` : " No booking cost limit is set (Courier Settings)."}</p>
      <button type="button" class="btn btn--secondary btn--sm" data-action="fulfilment-quote" ${f.courier.connected ? "" : "disabled"}>${f.quote ? "Refresh quote" : "Get courier quote"}</button>
      <div data-fulfilment-quote-results>${renderStoredQuote(f)}</div>
      ${approveNote}
      ${f.parcel && f.parcelMeasurementsVerified ? "" : `<p class="admin-fulfilment__warning">The parcel measurements are not verified yet, so this order can't be booked. A quote on the estimate is for guidance only.</p>`}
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
  return `
    <div class="admin-fulfilment__step admin-fulfilment__step--alert">
      <h4>Booking outcome unknown</h4>
      <p>The last booking attempt didn't give a clear answer, so a courier booking may already exist. To avoid paying twice, booking is locked.</p>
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

function renderBookedStep(order, f) {
  if (!isBooked(order)) return "";
  const s = order.shipping;
  return `
    <div class="admin-fulfilment__step">
      <h4>Courier booked</h4>
      <div class="order-confirmation__row"><span>Service</span><span>${escapeHtml(s.courierServiceName || "The Courier Guy")}${s.courierServiceCode ? ` (${escapeHtml(s.courierServiceCode)})` : ""}</span></div>
      ${s.trackingNumber ? `<div class="order-confirmation__row"><span>Tracking number</span><span>${escapeHtml(s.trackingNumber)}</span></div>` : ""}
      ${s.trackingUrl ? `<div class="order-confirmation__row"><span>Tracking link</span><a href="${escapeHtml(s.trackingUrl)}" target="_blank" rel="noopener noreferrer">Track shipment</a></div>` : ""}
      ${s.courierBookedAt ? `<div class="order-confirmation__row"><span>Booked</span><span>${formatDateTime(s.courierBookedAt)}</span></div>` : ""}
      ${renderLatestCourierStatus(s)}
      ${s.courierShipmentId ? `<button type="button" class="btn btn--primary btn--sm" data-action="fulfilment-waybill" ${f.courier.connected ? "" : "disabled"}>Open waybill to print</button>` : `<p class="admin-fulfilment__muted">This booking was recorded by hand, so print the waybill from the Courier Guy portal.</p>`}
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
      <div class="form-banner form-banner--error" data-fulfilment-banner hidden></div>
      ${order.paymentStatus === "PAID" ? `${renderLocker(order, f)}${renderParcelStep(order, f, profiles)}${renderApproveStep(order, f)}` : ""}
      ${renderReconcileStep(f)}
      ${renderBookedStep(order, f)}
      ${renderCosts(f)}
      ${renderHistory(f.events)}
    </div>
  `;
}
