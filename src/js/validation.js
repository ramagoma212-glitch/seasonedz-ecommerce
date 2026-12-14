// Generic form validation helpers, plus a checkout-specific validator
// that ties them together. Kept intentionally simple (plain functions,
// one error message per field) so new fields are easy to add later.

export function isRequired(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Accepts common South African phone formats once spaces/dashes are
// stripped: a local number starting with 0 (e.g. "082 123 4567") or an
// international number starting with +27 (e.g. "+27 82 123 4567").
export function isValidSAPhone(phone) {
  const cleaned = phone.replace(/[\s-]/g, "");
  return /^(0\d{9}|\+27\d{9})$/.test(cleaned);
}

// South African postal codes are 4 digits.
export function isValidPostalCode(postalCode) {
  return /^\d{4}$/.test(postalCode.trim());
}

// Validates the guest checkout form's data (a plain object read from
// the form via FormData). Returns { isValid, errors } where errors is
// a { fieldName: message } map — empty when the form is valid.
export function validateCheckoutForm(data) {
  const errors = {};

  // One "Full name" field, split into first and last name on submit. The
  // courier label and PayFast both need a first and a last name.
  if (!isRequired(data.fullName)) {
    errors.fullName = "Please enter your full name.";
  } else if (data.fullName.trim().split(/\s+/).length < 2) {
    errors.fullName = "Please enter your first and last name.";
  }

  if (!isRequired(data.email)) {
    errors.email = "Email address is required.";
  } else if (!isValidEmail(data.email)) {
    errors.email = "Please enter a valid email address.";
  }

  if (!isRequired(data.phone)) {
    errors.phone = "Phone number is required.";
  } else if (!isValidSAPhone(data.phone)) {
    errors.phone = "Please enter a valid South African phone number, e.g. 082 123 4567.";
  }

  // Version 7, Milestone 168C.1: which of the three owner-approved
  // delivery methods was chosen decides which fields are required
  // below — mirrors the backend's own branching in order.validator.ts.
  // COURIER_DOOR delivers to a written address (needs the full set).
  // COURIER_LOCKER has no real per-locker picker yet, so it only needs
  // city/province — enough for staff to arrange the nearest locker
  // manually — never a full street address that would misleadingly
  // imply it's the delivery destination.
  if (!isRequired(data.deliveryMethod)) {
    errors.deliveryMethod = "Please select a delivery method.";
  }

  const requiresFullAddress = data.deliveryMethod === "COURIER_DOOR";
  // Milestone 206: with the locker picker on, a chosen locker replaces
  // city/province; without it the area fields stay the fallback.
  const lockerPickerOn = data.lockerPickerAvailable === "true";
  const requiresAreaOnly = data.deliveryMethod === "COURIER_LOCKER" && !lockerPickerOn;
  const requiresCollectionCity = data.deliveryMethod === "COLLECTION";

  if (data.deliveryMethod === "COURIER_LOCKER" && lockerPickerOn && !isRequired(data.lockerId)) {
    errors.lockerId = "Please choose a Courier Guy locker.";
  }

  if (requiresFullAddress || requiresAreaOnly) {
    if (!isRequired(data.city)) errors.city = "City is required.";
    if (!isRequired(data.province)) errors.province = "Please select a province.";
  }

  if (requiresFullAddress) {
    if (!isRequired(data.street)) errors.street = "Street address is required.";
    if (!isRequired(data.suburb)) errors.suburb = "Suburb is required.";

    if (!isRequired(data.postalCode)) {
      errors.postalCode = "Postal code is required.";
    } else if (!isValidPostalCode(data.postalCode)) {
      errors.postalCode = "Postal code must be 4 digits.";
    }
  }

  if (requiresCollectionCity && !isRequired(data.collectionCity)) {
    errors.collectionCity = "Please choose a collection location.";
  }

  if (!isRequired(data.paymentMethod)) errors.paymentMethod = "Please select a payment method.";

  return { isValid: Object.keys(errors).length === 0, errors };
}

// Version 7, Milestone 128: customer account forms. Password minimum
// length (8) matches the backend's own validatePasswordStrength() in
// customerAuth.service.ts — kept in sync by convention, not by a
// shared constant, since these are two genuinely separate layers (this
// is only ever a client-side head start; the backend always re-checks
// independently regardless of what this says).
const MIN_PASSWORD_LENGTH = 8;

export function validateCustomerRegisterForm(data) {
  const errors = {};

  if (!isRequired(data.firstName)) errors.firstName = "First name is required.";
  if (!isRequired(data.lastName)) errors.lastName = "Last name is required.";

  if (!isRequired(data.email)) {
    errors.email = "Email address is required.";
  } else if (!isValidEmail(data.email)) {
    errors.email = "Please enter a valid email address.";
  }

  // Phone is optional here, matching the backend's own registerCustomer()
  // — only validated for format if the visitor actually entered one.
  if (isRequired(data.phone) && !isValidSAPhone(data.phone)) {
    errors.phone = "Please enter a valid South African phone number, e.g. 082 123 4567.";
  }

  if (!isRequired(data.password)) {
    errors.password = "Password is required.";
  } else if (data.password.length < MIN_PASSWORD_LENGTH) {
    errors.password = `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }

  if (!isRequired(data.confirmPassword)) {
    errors.confirmPassword = "Please confirm your password.";
  } else if (data.password !== data.confirmPassword) {
    errors.confirmPassword = "Passwords do not match.";
  }

  return { isValid: Object.keys(errors).length === 0, errors };
}

export function validateCustomerLoginForm(data) {
  const errors = {};

  if (!isRequired(data.email)) {
    errors.email = "Email address is required.";
  } else if (!isValidEmail(data.email)) {
    errors.email = "Please enter a valid email address.";
  }

  if (!isRequired(data.password)) errors.password = "Password is required.";

  return { isValid: Object.keys(errors).length === 0, errors };
}

// Version 7, Milestone 132: email-only — the backend's forgot-password
// endpoint always returns the same generic success response regardless
// of input, so this client-side check exists only to catch an empty or
// malformed field before it's even sent, never to hint at whether an
// account exists.
export function validateForgotPasswordForm(data) {
  const errors = {};

  if (!isRequired(data.email)) {
    errors.email = "Email address is required.";
  } else if (!isValidEmail(data.email)) {
    errors.email = "Please enter a valid email address.";
  }

  return { isValid: Object.keys(errors).length === 0, errors };
}

// Version 7, Milestone 132: same MIN_PASSWORD_LENGTH/confirm-match
// rules as validateCustomerRegisterForm above — the reset token itself
// is the real security boundary; this is just the same client-side
// head start.
export function validateResetPasswordForm(data) {
  const errors = {};

  if (!isRequired(data.password)) {
    errors.password = "Password is required.";
  } else if (data.password.length < MIN_PASSWORD_LENGTH) {
    errors.password = `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }

  if (!isRequired(data.confirmPassword)) {
    errors.confirmPassword = "Please confirm your password.";
  } else if (data.password !== data.confirmPassword) {
    errors.confirmPassword = "Passwords do not match.";
  }

  return { isValid: Object.keys(errors).length === 0, errors };
}

// Milestone 179: admin password reset/invitation-activation use a
// stricter 12 character minimum than the customer flow above — matches
// the backend's own ADMIN_MIN_PASSWORD_LENGTH
// (adminAuth.service.ts). The reset/invitation token itself is still
// the real security boundary; this is just the same client-side head
// start, at the admin-specific length.
const ADMIN_MIN_PASSWORD_LENGTH = 12;

export function validateAdminSetPasswordForm(data) {
  const errors = {};

  if (!isRequired(data.password)) {
    errors.password = "Password is required.";
  } else if (data.password.length < ADMIN_MIN_PASSWORD_LENGTH) {
    errors.password = `Password must be at least ${ADMIN_MIN_PASSWORD_LENGTH} characters.`;
  }

  if (!isRequired(data.confirmPassword)) {
    errors.confirmPassword = "Please confirm your password.";
  } else if (data.password !== data.confirmPassword) {
    errors.confirmPassword = "Passwords do not match.";
  }

  return { isValid: Object.keys(errors).length === 0, errors };
}
