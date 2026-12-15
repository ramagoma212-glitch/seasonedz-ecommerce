// Milestone 209: the ChatGPT connection end to end over real HTTP, against
// a local database. Run with `npm run test:integration` (local only).
import "./localDbOnly.js";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { createApp } from "../app.js";
import * as agent from "../services/agentAccess.service.js";

const RUN = randomBytes(3).toString("hex").toUpperCase();
let server: Server;
let base = "";

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent/v1`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});

async function call(path: string, key: string | null, init: { method?: string; body?: unknown; origin?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (init.origin) headers.Origin = init.origin;
  const response = await fetch(`${base}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return { status: response.status, body: (await response.json()) as { success: boolean; message: string; data: any } };
}

const inDays = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const coupon = (code: string, extra: Record<string, unknown> = {}) => ({ code, description: "Holiday promotion", discountType: "PERCENTAGE", discountValue: 15, expiresAt: inDays(30), maxTotalUses: 50, ...extra });

test("keys: permissions, browser calls refused, wrong keys refused, every call audited", async () => {
  const readOnly = await agent.createAgentKey({ name: `Read only ${RUN}`, scopes: ["coupons:read"], expiresInDays: 30 }, "owner@example.invalid");
  assert.match(readOnly.key, /^sz_agent_[A-Za-z0-9_-]{40,}$/);
  const stored = await prisma.agentAccessKey.findUniqueOrThrow({ where: { id: readOnly.view.id } });
  assert.notEqual(stored.keyHash, readOnly.key, "only a hash is stored");
  assert.equal(stored.keyLast4, readOnly.key.slice(-4));

  const me = await call("/me", readOnly.key);
  assert.equal(me.status, 200);
  assert.deepEqual(me.body.data.permissions, ["coupons:read"]);
  assert.equal((await call("/coupons", readOnly.key)).status, 200);
  const denied = await call("/coupons/requests", readOnly.key, { method: "POST", body: coupon(`RO${RUN}`) });
  assert.equal(denied.status, 403);
  assert.match(denied.body.message, /coupons:request/);

  assert.equal((await call("/me", readOnly.key, { origin: "https://evil.example" })).status, 403, "browser calls are refused even with a valid key");
  assert.equal((await call("/me", null)).status, 401);
  assert.equal((await call("/me", "sz_agent_" + "x".repeat(43))).status, 401);
  assert.equal((await call("/me", readOnly.key.slice(0, -1) + (readOnly.key.endsWith("A") ? "B" : "A"))).status, 401);

  const audit = await prisma.agentAuditLog.findMany({ where: { keyId: readOnly.view.id } });
  assert.ok(audit.some((a) => a.action === "coupons.request" && a.outcome === "DENIED"));
  assert.ok(audit.some((a) => a.action === "coupons.list" && a.outcome === "OK"));
  const everything = JSON.stringify(await prisma.agentAuditLog.findMany({ orderBy: { createdAt: "desc" }, take: 50 }));
  assert.ok(!everything.includes(readOnly.key), "the key itself never reaches the audit log");
});

test("a coupon request creates nothing until the owner approves it; approval uses the normal coupon rules", async () => {
  const { key, view } = await agent.createAgentKey({ name: `ChatGPT ${RUN}`, scopes: ["coupons:read", "coupons:request"], expiresInDays: 30 }, "owner@example.invalid");
  const code = `CHATGPT${RUN}`;

  // Business safety limits.
  for (const [extra, pattern] of [
    [{ discountValue: 60 }, /at most 50%/],
    [{ discountType: "FIXED_AMOUNT", discountValue: 250 }, /at most R200/],
    [{ expiresAt: inDays(120) }, /at most 90 days/],
    [{ maxTotalUses: 5000 }, /between 1 and 500/],
    [{ expiresAt: undefined }, /expiresAt is required/],
  ] as const) {
    const r = await call("/coupons/requests", key, { method: "POST", body: coupon(code, extra) });
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.match(r.body.message, pattern);
  }

  const requested = await call("/coupons/requests", key, { method: "POST", body: coupon(code.toLowerCase()) });
  assert.equal(requested.status, 200);
  assert.equal(requested.body.data.status, "PENDING_OWNER_APPROVAL");
  assert.match(requested.body.data.summary, new RegExp(`Coupon ${code}: 15% off`));
  const requestId = requested.body.data.requestId as string;
  assert.equal(await prisma.coupon.count({ where: { code } }), 0, "nothing is live before approval");
  assert.equal((await call("/coupons/requests", key, { method: "POST", body: coupon(code) })).status, 409, "no duplicate pending request");
  assert.equal((await call(`/requests/${requestId}`, key)).body.data.status, "PENDING");

  const approved = await agent.approveAgentRequest(requestId, "owner@example.invalid");
  assert.equal(approved.code, code);
  const live = await prisma.coupon.findUniqueOrThrow({ where: { code } });
  assert.equal(live.isActive, true);
  assert.equal(live.discountType, "PERCENTAGE");
  assert.equal(live.discountValue.toNumber(), 15);
  assert.equal(live.maxTotalUses, 50);
  assert.equal(live.maxUsesPerCustomer, 1);
  await assert.rejects(agent.approveAgentRequest(requestId, "owner@example.invalid"), /already approved/);
  const status = await call(`/requests/${requestId}`, key);
  assert.equal(status.body.data.status, "APPROVED");
  assert.equal(status.body.data.result.code, code);
  assert.ok((await call("/coupons", key)).body.data.some((c: { code: string }) => c.code === code));
  assert.equal((await call("/coupons/requests", key, { method: "POST", body: coupon(code) })).status, 409, "an existing code cannot be requested");

  // Rejection.
  const second = await call("/coupons/requests", key, { method: "POST", body: coupon(`NO${RUN}`) });
  await agent.rejectAgentRequest(second.body.data.requestId, "owner@example.invalid", "Not now");
  assert.equal((await call(`/requests/${second.body.data.requestId}`, key)).body.data.status, "REJECTED");
  assert.equal(await prisma.coupon.count({ where: { code: `NO${RUN}` } }), 0);

  // Another key cannot see this key's requests.
  const other = await agent.createAgentKey({ name: `Other ${RUN}`, scopes: ["coupons:read"], expiresInDays: 1 }, "owner@example.invalid");
  assert.equal((await call(`/requests/${requestId}`, other.key)).status, 404);

  // Revocation takes effect on the next call, and pending requests die with the key.
  const pending = await call("/coupons/requests", key, { method: "POST", body: coupon(`LATE${RUN}`) });
  await agent.revokeAgentKey(view.id, "owner@example.invalid");
  assert.equal((await call("/me", key)).status, 401);
  const dead = await prisma.agentActionRequest.findUniqueOrThrow({ where: { id: pending.body.data.requestId } });
  assert.equal(dead.status, "REJECTED");
  await assert.rejects(agent.approveAgentRequest(dead.id, "owner@example.invalid"), /already rejected/);

  const actions = (await prisma.agentAuditLog.findMany({ where: { keyId: view.id } })).map((a) => `${a.action}:${a.outcome}`);
  for (const expected of ["key.create:OK", "coupons.request:OK", "coupons.request:DENIED", "request.approve:OK", "request.reject:OK", "key.revoke:OK"]) {
    assert.ok(actions.includes(expected), expected);
  }
});

test("expired keys stop working", async () => {
  const { key, view } = await agent.createAgentKey({ name: `Short ${RUN}`, scopes: ["coupons:read"], expiresInDays: 1 }, "owner@example.invalid");
  assert.equal((await call("/me", key)).status, 200);
  await prisma.agentAccessKey.update({ where: { id: view.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await call("/me", key)).status, 401);
});
