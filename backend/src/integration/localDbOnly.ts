// Milestone 207: hard guard for the checkout lifecycle integration tests.
// Imported FIRST by every *.integration.ts file, so it runs before Prisma
// or any service is loaded. It refuses to continue unless DATABASE_URL and
// DIRECT_URL both point at a database on this machine, and it forces every
// outward-facing integration (email, courier, PayFast) into a safe local
// mode. The local backend/.env points at production, so without this a
// mistyped command could write to the live store.
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function hostOf(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).hostname;
  } catch {
    return null;
  }
}

for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
  const host = hostOf(process.env[name]);
  if (!host || !LOCAL_HOSTS.has(host)) {
    console.error(`[integration] refused: ${name} must be set in the environment and point at a local database (got host "${host ?? "none"}"). Nothing was run.`);
    process.exit(1);
  }
}

// Set BEFORE config/env.ts loads (dotenv never overrides an existing value).
const SAFE_ENV: Record<string, string> = {
  EMAIL_ENABLED: "false",
  EMAIL_PROVIDER: "console",
  COURIER_GUY_ENABLED: "false",
  COURIER_GUY_BOOKING_ENABLED: "false",
  COURIER_GUY_AUTO_BOOKING_ENABLED: "false",
  COURIER_GUY_STATUS_SYNC_ENABLED: "false",
  PAYFAST_ENABLED: "true",
  PAYFAST_MODE: "sandbox",
  PAYFAST_MERCHANT_ID: "10000100",
  PAYFAST_MERCHANT_KEY: "46f0cd694581a",
  PAYFAST_PASSPHRASE: "integration-test-passphrase",
  PAYFAST_RETURN_URL: "http://localhost:5173/payment-success",
  PAYFAST_CANCEL_URL: "http://localhost:5173/payment-cancelled",
  PAYFAST_NOTIFY_URL: "http://localhost:5000/api/payments/payfast/notify",
  PAYFAST_SOURCE_VERIFICATION_MODE: "off",
  PAYFAST_VALIDATE_SERVER: "false",
  ADMIN_NOTIFICATION_EMAIL: "integration-admin@example.invalid",
  RENDER: "",
  NODE_ENV: "development",
  // Milestone 209: never upload test images to the real storage bucket or
  // call Google Analytics from a test run.
  SUPABASE_URL: "",
  SUPABASE_SERVICE_ROLE_KEY: "",
  GA4_PROPERTY_ID: "",
  GA4_SERVICE_ACCOUNT_JSON: "",
};
for (const [key, value] of Object.entries(SAFE_ENV)) process.env[key] = value;

export const LOCAL_DB_GUARD_ACTIVE = true;
