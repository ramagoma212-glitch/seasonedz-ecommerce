// Milestone 208: marketing channels. One classifier for both the traffic
// source recorded on an order (consented visitors only) and GA4's own
// session source/medium, so the two always use the same channel names.
// Pure functions only.

export const CHANNELS = [
  "GOOGLE_ORGANIC",
  "OTHER_SEARCH",
  "GOOGLE_ADS",
  "FACEBOOK",
  "INSTAGRAM",
  "TIKTOK",
  "WHATSAPP",
  "EMAIL",
  "REFERRAL",
  "OTHER_CAMPAIGN",
  "DIRECT",
] as const;
export type Channel = (typeof CHANNELS)[number];

export const CHANNEL_LABELS: Record<Channel, string> = {
  GOOGLE_ORGANIC: "Google search (organic)",
  OTHER_SEARCH: "Other search engines",
  GOOGLE_ADS: "Google Ads",
  FACEBOOK: "Facebook",
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  WHATSAPP: "WhatsApp",
  EMAIL: "Email",
  REFERRAL: "Other websites",
  OTHER_CAMPAIGN: "Other tagged campaigns",
  DIRECT: "Direct",
};

export interface TrafficTouch {
  source?: string | null;
  medium?: string | null;
  campaign?: string | null;
  referrerHost?: string | null;
  hasGclid?: boolean;
  hasFbclid?: boolean;
}

const has = (value: string, ...needles: string[]) => needles.some((n) => value.includes(n));
const PAID_MEDIUMS = new Set(["cpc", "ppc", "paid", "paidsearch", "paid_search", "paid-search", "paid_social", "paidsocial", "cpm", "display"]);
const SEARCH_HOSTS = ["bing.", "yahoo.", "duckduckgo.", "ecosia.", "yandex.", "baidu."];

export function classifyChannel(touch: TrafficTouch): Channel {
  const source = (touch.source ?? "").toLowerCase().trim();
  const medium = (touch.medium ?? "").toLowerCase().trim();
  const referrer = (touch.referrerHost ?? "").toLowerCase().trim();
  const both = `${source} ${referrer}`;

  if (medium === "email" || medium === "newsletter" || has(source, "email", "newsletter", "brevo", "mailchimp")) return "EMAIL";
  if (has(both, "whatsapp", "wa.me", "l.wl.co")) return "WHATSAPP";
  if (touch.hasGclid || (has(source, "google") && PAID_MEDIUMS.has(medium))) return "GOOGLE_ADS";
  if (has(both, "instagram", "ig.me") || source === "ig") return "INSTAGRAM";
  if (has(both, "facebook", "fb.com", "fb.me", "messenger") || source === "fb" || touch.hasFbclid) return "FACEBOOK";
  if (has(both, "tiktok")) return "TIKTOK";
  if (source) {
    if (source === "google" && (medium === "organic" || medium === "")) return "GOOGLE_ORGANIC";
    if (SEARCH_HOSTS.some((h) => source.includes(h.replace(".", ""))) && (medium === "organic" || medium === "")) return "OTHER_SEARCH";
    if (source === "(direct)" && (medium === "(none)" || medium === "")) return "DIRECT";
    if (medium === "referral" || medium === "(none)") return classifyReferrer(source) ?? "REFERRAL";
    return "OTHER_CAMPAIGN";
  }
  if (referrer) return classifyReferrer(referrer) ?? "REFERRAL";
  return "DIRECT";
}

function classifyReferrer(host: string): Channel | null {
  if (/(^|\.)google\.[a-z.]+$/.test(host) || host === "google") return "GOOGLE_ORGANIC";
  if (SEARCH_HOSTS.some((h) => host.includes(h))) return "OTHER_SEARCH";
  return null;
}

// Map an advertising platform (spend entry) to the channel its revenue is
// attributed to.
export function channelForPlatform(platform: string): Channel | null {
  switch (platform) {
    case "GOOGLE_ADS":
      return "GOOGLE_ADS";
    case "FACEBOOK":
      return "FACEBOOK";
    case "INSTAGRAM":
      return "INSTAGRAM";
    case "TIKTOK":
      return "TIKTOK";
    default:
      return null;
  }
}

// --- What the browser sends with an order -------------------------------------------

export interface ValidatedAttribution {
  channel: Channel;
  source: string | null;
  medium: string | null;
  campaign: string | null;
  content: string | null;
  term: string | null;
  referrerHost: string | null;
  landingPath: string | null;
  hasGclid: boolean;
  hasFbclid: boolean;
  visitedAt: Date | null;
}

function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return text ? text : null;
}

function cleanHost(value: unknown): string | null {
  const host = clean(value, 120)?.toLowerCase() ?? null;
  return host && /^[a-z0-9.-]+$/.test(host) ? host : null;
}

function cleanPath(value: unknown): string | null {
  const path = clean(value, 200);
  // A path only, never a query string (it could carry personal data).
  return path && path.startsWith("/") ? path.split(/[?#]/)[0]! : null;
}

// Never an error: anything malformed is simply dropped. Only sent by the
// browser when the visitor accepted analytics (see src/js/attribution.js).
export function extractAttribution(raw: unknown, now: Date = new Date()): ValidatedAttribution | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const visited = typeof r.visitedAt === "string" ? new Date(r.visitedAt) : null;
  const visitedAt = visited && !Number.isNaN(visited.getTime()) && visited <= new Date(now.getTime() + 5 * 60 * 1000) && now.getTime() - visited.getTime() < 90 * 24 * 60 * 60 * 1000 ? visited : null;
  const touch = {
    source: clean(r.source, 100)?.toLowerCase() ?? null,
    medium: clean(r.medium, 100)?.toLowerCase() ?? null,
    campaign: clean(r.campaign, 150)?.toLowerCase() ?? null,
    content: clean(r.content, 150),
    term: clean(r.term, 150),
    referrerHost: cleanHost(r.referrerHost),
    landingPath: cleanPath(r.landingPath),
    hasGclid: r.hasGclid === true,
    hasFbclid: r.hasFbclid === true,
  };
  return { ...touch, channel: classifyChannel(touch), visitedAt };
}
