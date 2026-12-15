# Milestone 209: ChatGPT connection through ChatGPT Sites (proof of concept)

Goal of the proof of concept: from a chat in ChatGPT (Plus), ask for a coupon, approve it, and see it in Seasonedz Admin > Coupons. Cloud-hosted, so it works with the owner's computer switched off.

## How it is built

```
ChatGPT chat --> plugin (MCP server hosted on a private ChatGPT Site)
                   | server-side fetch, secret SEASONEDZ_AGENT_KEY
                   v
        https://api.seasonedzgroup.co.za/api/agent/v1   (this backend)
                   |
                   v
        request waits in Seasonedz Admin > ChatGPT until the owner approves
```

Security controls on the Seasonedz side, which hold even if the Site's endpoint were reachable by others or the key leaked:

- **Revocable access key with individual permissions** (`coupons:read`, `coupons:request`). Created in Admin > ChatGPT by an admin, shown once, stored only as a SHA-256 hash, expires (30 to 365 days), revoked with one click; revocation takes effect on the next call and rejects that key's waiting requests.
- **Owner approval for every change.** ChatGPT can only *request* a coupon. Nothing is created until an admin clicks **Approve and create** in Admin > ChatGPT (after their own password and one-time-code login). Approval uses the same `createCoupon` code and rules as Admin > Coupons. Requests expire after 24 hours.
- **Business safety limits** for requested coupons: at most 50% or R200 off, expiry required and within 90 days, at most 500 uses, at most 5 per customer, code must be new. Anything else is refused with a plain message and must be done in Admin.
- **Audit log** of every call (allowed or refused, with time, key name, action, result and source IP) and every admin decision. The key itself is never logged.
- **Server-to-server only.** Any request carrying a browser `Origin` header is refused, so a key pasted into a web page does not work there. Per-key rate limit of 30 calls a minute.
- **Not exposed:** customer data, orders, refunds, payment confirmation, courier booking, settings, admin users, the database. (Orders without customer contact details and analytics come with the full integration.)

## API used by the plugin

Base URL `https://api.seasonedzgroup.co.za/api/agent/v1`, header `Authorization: Bearer <SEASONEDZ_AGENT_KEY>`, JSON envelope `{ success, message, data }`. On an error, show `message` to the user.

| Call | Permission | Purpose |
| --- | --- | --- |
| `GET /me` | none | Connection check: key name and permissions. |
| `GET /coupons` | `coupons:read` | Existing coupons (code, discount, active, dates, uses). |
| `POST /coupons/requests` | `coupons:request` | Body `{ code, description?, discountType: "PERCENTAGE" or "FIXED_AMOUNT", discountValue, expiresAt: "YYYY-MM-DD", maxTotalUses, maxUsesPerCustomer?, minimumOrderSubtotal?, freeDelivery? }`. Returns `requestId`, `summary`, `status: "PENDING_OWNER_APPROVAL"`. Nothing is live yet. |
| `GET /requests/{requestId}` | none (own requests only) | `PENDING`, `APPROVED` (with `result.code`), `REJECTED`, `EXPIRED` or `FAILED` (with `reason`). |

## Owner steps

1. Merge the pull requests on GitHub (the CI one first, then this one) once their **build** check passes.
2. In **Seasonedz Admin > ChatGPT**, create an access key named "ChatGPT Sites plugin" with both permissions, 90 days. Copy it (shown once).
3. In ChatGPT (Plus), start a chat, type **@Sites** and paste the prompt below. Review the preview.
4. Open the Site's **settings > environment variables and secrets** and add `SEASONEDZ_AGENT_KEY` with the copied key. Never paste the key into a chat.
5. Keep the Site's access at **owner only** (the default), then **Publish**. Publishing creates the plugin.
6. In a new chat, use the plugin: "Check the Seasonedz connection." Expected: the key name and the two permissions. Admin > ChatGPT > Activity log now shows `connection.check` with the Site's server IP: this proves server-side authentication and outbound connectivity.
7. "Create a coupon TESTPLUGIN10, 10% off, valid for 7 days, 5 uses in total." Approve ChatGPT's confirmation. Expected: "waiting for the owner's approval".
8. In Admin > ChatGPT, click **Approve and create**. Check **Admin > Coupons**: TESTPLUGIN10 is listed and active. Back in the chat: "Check that request." Expected: approved. (Deactivate or delete the test coupon afterwards.)
9. Revocation test: revoke the key in Admin > ChatGPT, then ask "Check the Seasonedz connection" again. Expected: refused. Create a new key for continued use.

### Prompt for @Sites

```
Create a private ChatGPT Site called "Seasonedz Assistant" that hosts an MCP server for a plugin. No public pages are needed beyond a one-line status page that does not call any API.

The MCP server calls the Seasonedz API only from server-side code:
- Base URL: https://api.seasonedzgroup.co.za/api/agent/v1
- Header: Authorization: Bearer <value of the secret SEASONEDZ_AGENT_KEY>
- Never put the key in pages, browser code, tool results, logs or chat replies. Do not ask me for the key; read it from the Site's secret settings.
- Responses are JSON { success, message, data }. If success is false, return message to the user as the result.

Tools:
1. seasonedz_connection_check (read-only): GET /me. Return data.key and data.permissions.
2. list_coupons (read-only): GET /coupons. Return the list.
3. request_coupon (write, changes data): POST /coupons/requests with JSON body {code, description, discountType ("PERCENTAGE" or "FIXED_AMOUNT"), discountValue (number), expiresAt ("YYYY-MM-DD"), maxTotalUses (integer), maxUsesPerCustomer (integer, optional), minimumOrderSubtotal (number of rand, optional), freeDelivery (boolean, optional)}. Return data.requestId, data.summary and data.message. Always tell the user the coupon is NOT live until the owner approves it in Seasonedz Admin > ChatGPT.
4. check_request (read-only): GET /requests/{requestId}. Return data.status and, if approved, data.result.code.

Mark tools 1, 2 and 4 as read-only. Add no other tools, no database and no other external services.
```

## What the proof of concept verifies

| Requirement | How it is shown |
| --- | --- |
| Secure server-side API authentication | Step 6 succeeds only with the secret set; our API refuses browser calls and unknown keys (integration-tested). |
| Private access | Site access stays owner only; ChatGPT does not let Plus users share Site-hosted plugins. Even if reachable, the key cannot change anything without approval. |
| Revocable permissions | Step 9; permissions are per key (a read-only key gets 403 on requests, integration-tested). |
| External API connectivity | Step 6: the activity log records the call from the Site's server. |
| Owner approval | Step 7 (ChatGPT's confirmation) and step 8 (approval in Seasonedz Admin). |

If step 6 fails because the Site cannot reach outside APIs or keep secrets, the documented fallback is an MCP connector (ChatGPT Business) or a local desktop plugin; the Seasonedz API above stays the same.
