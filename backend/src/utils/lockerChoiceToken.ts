// Milestone 206.9: proof that a locker chosen at checkout came from this
// site's own locker search (which only lists lockers Courier Guy reports
// as visible and online). The search signs each locker it returns; order
// creation refuses a locker without a valid, unexpired signature, so a
// hidden, offline, made-up or edited locker can't be saved on an order.
//
// Signed with REFERRAL_ATTRIBUTION_SECRET under its own "locker-choice"
// label (the same secret already signs referral captures and unsubscribe
// links), so no new setting is needed. A choice is valid for 48 hours.
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env.js";

export const LOCKER_CHOICE_TTL_MS = 48 * 60 * 60 * 1000;

export interface LockerChoiceFields {
  id: string;
  provider: string | null;
  name: string;
  address: string | null;
}

// The same cleaning order validation applies, so what the search signs and
// what an order sends back compare equal.
const norm = (value: string | null | undefined, max: number) =>
  (value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

function signature(fields: LockerChoiceFields, issuedAt: number): string {
  const payload = JSON.stringify(["locker-choice.v1", norm(fields.id, 100), norm(fields.provider, 60), norm(fields.name, 120), norm(fields.address, 200), issuedAt]);
  return createHmac("sha256", env.referralAttributionSecret).update(payload).digest("hex");
}

export function signLockerChoice(fields: LockerChoiceFields, now: number = Date.now()): string {
  return `${now}.${signature(fields, now)}`;
}

export type LockerChoiceCheck = "ok" | "missing" | "invalid" | "expired";

export function checkLockerChoice(fields: LockerChoiceFields, token: unknown, now: number = Date.now()): LockerChoiceCheck {
  if (typeof token !== "string" || !token) return "missing";
  const match = /^(\d{10,16})\.([a-f0-9]{64})$/.exec(token);
  if (!match) return "invalid";
  const issuedAt = Number(match[1]);
  const expected = Buffer.from(signature(fields, issuedAt), "hex");
  const provided = Buffer.from(match[2]!, "hex");
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return "invalid";
  if (issuedAt > now + 5 * 60 * 1000 || now - issuedAt > LOCKER_CHOICE_TTL_MS) return "expired";
  return "ok";
}

export const LOCKER_CHOICE_MESSAGES: Record<Exclude<LockerChoiceCheck, "ok">, string> = {
  missing: "Please choose your Courier Guy locker from the locker search.",
  invalid: "That locker isn't one from the locker search. Please search and choose your locker again.",
  expired: "Your locker choice has expired. Please search and choose your locker again.",
};
