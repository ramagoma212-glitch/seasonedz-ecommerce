// Milestone 209: the permissions an access key can carry. A key's
// permissions are fixed when it is created; to change them, create a new
// key and revoke the old one.
export const AGENT_SCOPES = {
  "coupons:read": "View coupons",
  "coupons:request": "Request new coupons and coupon deactivation",
  "catalogue:read": "View products, categories, bundles, images and measurements",
  "catalogue:request": "Request new products, product and SEO edits, images, categories, bundles, activation and deactivation",
  "pricing:request": "Request selling price and cost price changes",
  "stock:request": "Request stock quantity changes",
  "orders:read": "View orders and payment status (never customer contact details)",
  "reports:read": "View sales, profitability, cost prices and website analytics",
  "campaigns:read": "View promotional campaign briefs",
  "campaigns:request": "Request new or changed campaign briefs",
} as const;

export type AgentScope = keyof typeof AGENT_SCOPES;

export const isAgentScope = (value: unknown): value is AgentScope => typeof value === "string" && value in AGENT_SCOPES;
