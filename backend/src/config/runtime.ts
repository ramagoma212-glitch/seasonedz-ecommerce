// Milestone 207: is this process the live production server?
//
// The local backend/.env points at the production database, so anything
// that runs on its own (expiry of checkout reservations, internal
// reminders) or sends email must be able to tell the deployed server
// apart from a developer's machine. Render sets RENDER=true on every
// service it runs; nothing else here does. A process running test files
// is never treated as production, whatever its environment says.
import { isRunningTestFiles } from "./testDbGuard.js";

export function isProductionRuntime(environment: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv): boolean {
  if (isRunningTestFiles(argv)) return false;
  if ((environment.NODE_ENV ?? "").trim().toLowerCase() === "test") return false;
  return (environment.RENDER ?? "").trim().toLowerCase() === "true";
}

// Only the deployed server may send email or run scheduled jobs. Test
// runs keep their own stubbed behaviour, so they are exempt here and
// guarded by their own stubs instead.
export function isLocalNonTestProcess(environment: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv): boolean {
  if (isRunningTestFiles(argv)) return false;
  return !isProductionRuntime(environment, argv);
}
