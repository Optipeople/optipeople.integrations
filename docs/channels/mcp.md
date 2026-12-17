# MCP server (mcp.optipeople.dk)

> How an AI agent connects to OptiCloud's MCP server, what the three write tools (`send_order`, `send_machine_state`, `send_part_counter`) do, and when to use them instead of a real connector.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- Server: `https://mcp.optipeople.dk/`. Auth: OAuth 2.1 authorization code + PKCE (S256), dynamic client registration, scope `mcp:tools`.
- There is **no client-credentials grant**. Every MCP session acts as a portal user who approved it once.
- Write tools: `send_order`, `send_machine_state`, `send_part_counter`. They act "as the machine's device would", accept an optional past `timestamp`, and are recorded with source `McpTool`.
- Use MCP for agents, low volume, and backfilling a few events by hand. **It is not a bulk ingest path.** Use [IoT Hub](iot-hub.md) for continuous device data.
- Each write returns `status: processed` or `ignored`. Check it.
- Read tools (`get_machines`, `get_machine`, `get_machine_status`, `query_data`, ...) are the easiest way to verify what a connector sent.

## When to use this channel

| Good fit | Bad fit |
|---|---|
| An AI agent that must start an order or register a stop because a person asked | A connector that sends every state change or count from a line |
| Backfilling a handful of missed events with correct timestamps | Thousands of events per day |
| Testing a machine's configuration before the real connector exists | Anything that must run unattended for months (user tokens, approval flow) |
| Verifying data with the read tools | Master data, tasks, operators (no MCP write tools for these) |

## Connection and auth

Discovery (Verified, live GET 2026-11-25):

`GET https://mcp.optipeople.dk/.well-known/oauth-protected-resource`

```json
{ "resource": "https://mcp.optipeople.dk/",
  "authorization_servers": ["https://opti-app-service-prod-oauth.azurewebsites.net/"],
  "bearer_methods_supported": ["header"], "scopes_supported": ["mcp:tools"] }
```

Authorization server metadata (`/.well-known/oauth-authorization-server` on the server above):

| Field | Value |
|---|---|
| `authorization_endpoint` | `https://opti-app-service-prod-oauth.azurewebsites.net/authorize` |
| `token_endpoint` | `.../token` |
| `registration_endpoint` | `.../register` (RFC 7591 dynamic client registration) |
| `introspection_endpoint` | `.../introspect` |
| `grant_types_supported` | `authorization_code`, `refresh_token` |
| `code_challenge_methods_supported` | `S256` |
| `token_endpoint_auth_methods_supported` | `client_secret_post` |
| `scopes_supported` | `openid`, `profile`, `email`, `mcp:tools` |

Flow for a standard MCP client (Claude, other MCP hosts): add the server URL; the client registers itself, opens the OptiPeople login, the user approves, and the client stores the tokens. Request scope `mcp:tools`.

- Registered clients show in the portal under **Account > MCP > Client Secrets** and can be revoked there (Verified).
- Server-to-server reuse: `optipeople.ai.chat` stores `client_id`, client secret and a refresh token per account and refreshes before each chat (Verified). Store these as secrets; the tokens act as the approving user.
- The user's role limits what the tools may do. Super administrators and partners may pass `accountId` (from `list_accounts`); other users only reach their own account (Verified, tool schema).

## Write tools

All three are described by the server as sending a message "as its device would" (Verified, tool descriptions). They likely feed the same pipeline as device messages (Inferred). Their internal route is Unconfirmed.

Common parameters:

| Param | Type | Required | Notes |
|---|---|---|---|
| `machine` | string | yes | machine **name or id**, from `get_machines`. Prefer the id: names can repeat |
| `timestamp` | string (date-time) | no | ISO 8601 **with offset**, e.g. `2026-10-19T08:30:00+02:00`. Empty = now. **Must not be in the future** |
| `accountId` | uuid | no | super admins and partners only |

All return the machine, the value, the message time in the factory's time zone, and `status: "processed"` or `"ignored"` (the portal skipped it). For `send_order`, a rejection comes back as an error with the reason (Verified: the tool description says "When the portal rejects the order, the error says why"). For `send_machine_state` and `send_part_counter` the descriptions say nothing about rejections; that they behave the same is Inferred.

### `send_order`

| Param | Type | Required | Notes |
|---|---|---|---|
| `order` | string | yes | order number to start on the machine |
| `expectedSpeed` | integer | no | same unit as the machine's expected speed; empty = machine default |
| `totalAmountToProduce` | integer | no | |
| `customFields` | object `{ "<field name>": "<value>" }` | no | fields must be configured on the machine |

Semantics (Verified, tool description): starts the order on the machine from `timestamp`. The portal **creates** the order in the factory if missing. If that order is **already running, nothing changes** (unlike REST `SetOrderToMachine`, which always starts a new run). See [orders-and-batches.md](../data/orders-and-batches.md).

```json
{ "machine": "11111111-2222-3333-4444-555555555555", "order": "58556",
  "expectedSpeed": 120, "customFields": { "Customer": "ACME" },
  "timestamp": "2026-11-25T07:00:00+01:00" }
```

### `send_machine_state`

| Param | Type | Required | Notes |
|---|---|---|---|
| `state` | string | yes | `running`, `stopped`, or a **stop reason** (≤ 80 characters) to stop with that reason |

Changes the machine's recorded state, stops and OEE from `timestamp` (Verified). Over IoT Hub, a reason text is matched case-insensitively to the machine's stop causes, an unknown text is auto-created as a new cause, and the text is not trimmed (Verified live 2026-12-17, S1). `send_machine_state` probably follows the same rule (Inferred, not tested). Use the exact names from the machine's stop-cause configuration, or you add a new cause. See [machine-states.md](../data/machine-states.md) and [stop-causes.md](../data/stop-causes.md).

### `send_part_counter`

| Param | Type | Required | Notes |
|---|---|---|---|
| `counter` | string | yes | counter display name or internal name, from `get_machine` |
| `amount` | number | yes | positive = produced, negative = rejected. **Not 0.** A delta, not a running total |

Adds a part counter history row with source `McpTool` (Verified). See [counters.md](../data/counters.md).

## Read tools useful for verification

| Tool | Use |
|---|---|
| `get_system_context` | account summary, which tools to use |
| `list_accounts` | account ids (super admin / partner) |
| `get_factories`, `get_machines`, `get_machine` | ids, counters, configuration |
| `get_machine_status` | current state and order: did your message land? |
| `get_shift_schedule` | is there a planned shift? (data outside shifts lands in overtime) |
| `get_oee_report` | effect on OEE |
| `query_data`, `describe_sources` | raw rows, incl. master-data lists |
| `get_tasks`, `get_task`, ... | task module reads |

Raw-data tools return a limited number of rows per call; results can be truncated (Verified).

## Rules & gotchas

1. Writes change production data that people look at. Only call `send_*` when a person asked for it. OptiPeople's own service checks forbid `send_*` during verification runs (Verified).
2. Timestamps need an offset and must not be in the future.
3. Counter amounts are deltas; `0` is refused.
4. One machine runs one order at a time; starting another ends the previous one.
5. Whether MCP writes are metered, and whether they are enabled on every production account, is Unconfirmed.
6. Do not build an unattended connector on MCP: the tokens belong to a person and the tool contracts can change.

## How to verify

Call `get_machine_status` for the machine after a write, and compare the returned message time with what you sent. For counters, check `get_oee_report` or `query_data` for the period. See [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

## Sources

- Live discovery: `https://mcp.optipeople.dk/.well-known/oauth-protected-resource` and the authorization server metadata (2026-11-25)
- Tool schemas of the OptiPeople MCP server, as exposed to an MCP client (2026-11-25)
- `optipeople.ai.chat/docs/optipeople-data-access.md`, `optipeople.ai.chat/src/lib/mcpOauth.ts`, `optipeople.ai.chat/src/lib/mcpConfig.ts`
- `optipeople.website/content/agents.ts`
- `optipeople.service` docs (platform verification)
