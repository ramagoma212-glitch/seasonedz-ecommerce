// Entry point — the only file that actually starts listening. Keeping
// this separate from app.ts means the Express app itself stays easy
// to import elsewhere (tests, future serverless adapters, etc.).

import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { startCheckoutHousekeeping } from "./services/checkoutLifecycle.service.js";

const app = createApp();

app.listen(env.port, () => {
  console.log(`Seasonedz API listening on port ${env.port} (${env.nodeEnv})`);
  // Milestone 207: checkout expiry and bank transfer follow-ups. Starts only
  // on the production server (RENDER=true); a local process never runs them.
  const started = startCheckoutHousekeeping();
  console.log(`[checkout-housekeeping] ${started ? "started (every 5 minutes)" : "not started (not the production server)"}`);
});
