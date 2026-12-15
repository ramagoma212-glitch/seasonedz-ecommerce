// Milestone 209 phase 2: the last line of defence for customer privacy.
// Every response the ChatGPT API returns passes through scrubForAgent(),
// even though each read is already built from an explicit, safe list of
// fields. It removes any field whose name points at personal or secret
// data and hides any text that looks like an email address or phone
// number, so a future change to a shared report cannot leak contact
// details to ChatGPT by accident.

const BLOCKED_KEY = /(e-?mail|phone|mobile|first_?name|last_?name|full_?name|customer_?name|recipient|address|street|suburb|postal|gift_?message|tracking_?(number|url)|ip_?address|customer_?id|password|token|secret|hash)/i;
const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// South African phone numbers (+27 or 0, then 9 digits, optionally spaced).
// Deliberately narrow so order numbers, ISBNs and barcodes stay visible.
const PHONE_IN_TEXT = /(?<![\w-])(?:\+27|0)[\s-]?[1-8]\d[\s-]?\d{3}[\s-]?\d{4}(?![\w-])/g;

export const HIDDEN = "[hidden]";

function scrubText(value: string): string {
  return value.replace(EMAIL_IN_TEXT, HIDDEN).replace(PHONE_IN_TEXT, HIDDEN);
}

export function isBlockedKey(key: string): boolean {
  return BLOCKED_KEY.test(key);
}

export function scrubForAgent(value: unknown, depth = 0): unknown {
  if (depth > 12) return null;
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") return scrubText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return Number(value);
  if (Buffer.isBuffer(value)) return null;
  if (typeof (value as { toNumber?: unknown }).toNumber === "function") return (value as { toNumber: () => number }).toNumber();
  if (Array.isArray(value)) return value.map((item) => scrubForAgent(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isBlockedKey(key)) continue;
      out[key] = scrubForAgent(item, depth + 1);
    }
    return out;
  }
  return null;
}

// For the audit log: keep a request's shape without storing big blobs
// (an image is several megabytes of base64) or anything personal.
export function summariseBodyForAudit(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[...]";
  if (typeof value === "string") return value.length > 300 ? `[${value.length} characters]` : scrubText(value);
  if (Array.isArray(value)) return value.slice(0, 25).map((item) => summariseBodyForAudit(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isBlockedKey(key) ? HIDDEN : summariseBodyForAudit(item, depth + 1);
    }
    return out;
  }
  return value ?? null;
}
