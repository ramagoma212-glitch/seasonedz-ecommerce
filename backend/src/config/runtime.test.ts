import { test } from "node:test";
import assert from "node:assert/strict";
import { isLocalNonTestProcess, isProductionRuntime } from "./runtime.js";

const serverArgv = ["node", "dist/server.js"];

test("production runtime only when Render says so", () => {
  assert.equal(isProductionRuntime({ RENDER: "true", NODE_ENV: "production" }, serverArgv), true);
  assert.equal(isProductionRuntime({ RENDER: " TRUE " }, serverArgv), true);
  assert.equal(isProductionRuntime({ NODE_ENV: "production" }, serverArgv), false, "NODE_ENV alone is not enough");
  assert.equal(isProductionRuntime({}, serverArgv), false);
  assert.equal(isProductionRuntime({ RENDER: "false" }, serverArgv), false);
});

test("a test run is never production, whatever its environment says", () => {
  assert.equal(isProductionRuntime({ RENDER: "true" }, ["node", "src/x.test.ts"]), false);
  assert.equal(isProductionRuntime({ RENDER: "true", NODE_ENV: "test" }, serverArgv), false);
});

test("a local server or script is a local non-test process; Render and test runs are not", () => {
  assert.equal(isLocalNonTestProcess({}, serverArgv), true);
  assert.equal(isLocalNonTestProcess({ NODE_ENV: "production" }, ["node", "prisma/scripts/processNotifications.ts"]), true);
  assert.equal(isLocalNonTestProcess({ RENDER: "true" }, serverArgv), false);
  assert.equal(isLocalNonTestProcess({}, ["node", "src/x.test.ts"]), false);
});
