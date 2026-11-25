# Main REST API (api.optipeople.dk)

> How to log in to OptiCloud's main API as a service-account user and call it safely: base URLs, tokens, the response envelope, paging, ids and the lookups you need to resolve ids.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- Base URL `https://api.optipeople.dk` (prod). Log in with `POST /api/Authentication/login`, JSON body, `grant_type: "password"`. Send `Authorization: Bearer <access_token>` on every other call.
- Refresh with `grant_type: "refresh_token"` **and** `username`. Renew 60 s before `expires_in` runs out. On a 401, refresh once (single-flight) and retry once.
- Repeated wrong passwords can lock the user out: after a failed password login, wait 15 minutes before the next try, across all workers and processes.
- Every response except login is `{ "data", "errors", "meta" }`. **HTTP 200 with a non-empty `errors` array is a failure.** Always check it.
- There is no account header. The account comes from the logged-in user: `GET /api/User/GetCurrentUser` → `data.accountId`.
- Paths are RPC style: `/api/{Controller}/{Action}`. Ids are GUIDs. Keep your own mapping table from your ids to OptiCloud ids.
- Use this API for master data (lists), orders on machines, tasks and provisioning. Use [IoT Hub](iot-hub.md) for time-stamped device data (states, counters, telemetry).
- The live swagger answers 403 from outside OptiPeople's network. Ask OptiPeople for access or a copy; see [openapi/README.md](../../openapi/README.md).

## When to use this channel

| Use it for | Do not use it for |
|---|---|
| Master data rows in lists (see [master-data-lists.md](../data/master-data-lists.md)) | Machine states, part counters, telemetry with real event times: use [iot-hub.md](iot-hub.md) |
| Setting the current order on a machine (see [orders-and-batches.md](../data/orders-and-batches.md)) | Order starts that need a past timestamp: use [external-api.md](external-api.md) `SetMachinePartInformation` or IoT Hub `BatchSetting` |
| Tasks (see [operators-and-tasks.md](../data/operators-and-tasks.md)) | Bulk event history |
| Provisioning machines, devices, counters (admin; see [machines.md](../data/machines.md)) | |
| Reading ids and configuration before you send | |

The REST "manual" writes for state and counters (`Machine/UpdateStateMachineManual`, `Machine/AddUnitManual`) use **server time** and are not idempotent (Verified). They are for people pressing buttons, not for connectors.

## Base URLs

| Environment | Base URL | Notes |
|---|---|---|
| Production | `https://api.optipeople.dk` | swagger `servers[0]` (Verified) |
| Staging | `https://api-staging.optipeople.dk` | used by backoffice and task app (Verified) |
| Dev | `https://api-dev.optipeople.dk` | backoffice dev build (Verified) |

Health check, no auth: `GET /api/Connection/IsAPIOnline` → `{"data":{},"errors":[],"meta":{}}` (Verified, live 2026-11-25).

Send passwords and tokens only over `https://`. Plain `http://` is only acceptable for `localhost` during development.

## Authentication

There is one auth style for connectors: a password grant for a normal OptiCloud user. There is no client-credentials grant and no API key for the main API (Verified by spec). Use one dedicated service-account user per customer account. See [service-account.md](../guides/service-account.md).

### Login

```http
POST https://api.optipeople.dk/api/Authentication/login
Content-Type: application/json

{ "grant_type": "password", "username": "<SERVICE_USER_EMAIL>", "password": "<SERVICE_USER_PASSWORD>" }
```

The body is **JSON**, not form-encoded. No `client_id`, no `scope`, no auth header (Verified).

Response (the only response **not** wrapped in the envelope):

```json
{ "access_token": "<JWT>", "refresh_token": "<REFRESH_TOKEN>", "user_name": "<SERVICE_USER_EMAIL>", "expires_in": 3600 }
```

| Field | Type | Notes |
|---|---|---|
| `access_token` | string (JWT) | Send as `Authorization: Bearer <access_token>`. Do not decode it to find the account; call `GetCurrentUser` |
| `refresh_token` | string | Opaque. Lifetime is Unconfirmed |
| `user_name` | string | The e-mail you logged in with |
| `expires_in` | number (seconds) | 3600 observed (Verified by task app contract). Read it; do not hard-code it |

### Refresh

```http
POST https://api.optipeople.dk/api/Authentication/login
Content-Type: application/json

{ "grant_type": "refresh_token", "username": "<SERVICE_USER_EMAIL>", "refresh_token": "<REFRESH_TOKEN>" }
```

`username` is **required** on refresh (Verified). A refresh answer may omit `refresh_token`: keep the old one (Verified in a production web portal's code).

### Failure modes

| What you get | Meaning | What to do |
|---|---|---|
| HTTP 400 or 401 | Bad credentials or bad refresh token | Refresh failed → try password login. Password failed → start the 15-minute backoff |
| HTTP 200 with `errors` and no `access_token` | Bad credentials (Verified) | Same as above |
| HTTP 200 with neither token nor `errors` | Something in between answered (proxy, captive portal) | Treat as "unexpected", not as a wrong password; retry later with normal backoff |
| `access_token` inside `data` | Seen defensively handled in OptiCore code (Inferred) | Accept `data.access_token` as a fallback |

Rule: **a login succeeded only if `access_token` is present.**

### Token lifecycle

Both production implementations of the [scan-station case](../reference/scan-station-case.md) (station app in C#, web portal in TypeScript) agree on this (Verified):

1. Cache the token in memory (and, for serverless jobs, in a shared store) together with its expiry, user and API URL.
2. Renew **60 s before** `expires_in` runs out.
3. On a **401**: refresh **once**, as a single in-flight refresh shared by all concurrent callers, then retry the request **once**. If refresh is refused, do a password login.
4. After a **wrong password**, wait **15 minutes** before any new password attempt. Share this backoff across all loops and processes (persist it if you run several instances). Reason: repeated wrong tries can lock the user out.
5. Treat 401 after refresh and 403 as "the user's access", never as a bad record. Keep the record queued and retry later.

A ready-made client: [examples/typescript/opticloud-client.ts](../../examples/typescript/opticloud-client.ts).

### Other auth styles (not for connectors)

`Account/AccountAuthen` (dashboard key), `Machine/MachineAuthen` (operator panel key), `IncomacAuthentication/Login` (a customer-specific app) and Azure AD import exist. None is a server-to-server flow (Verified by spec). The [External API](external-api.md) uses a different host and an access code; the [MCP server](mcp.md) uses OAuth 2.1.

## Calling the API

```http
GET https://api.optipeople.dk/api/User/GetCurrentUser
Authorization: Bearer <access_token>
Accept: application/json
```

- `Content-Type: application/json` on bodies. The swagger also lists OData content types; plain JSON works (Verified).
- Timeouts used in production: 15–20 s for JSON calls, 10 s for login, 30–60 s for file uploads (Verified).

### Response envelope

Every response except login (Verified; swagger `ResponseViewModel`):

```json
{ "data": {}, "errors": [ { "title": "string", "message": "string" } ], "meta": {} }
```

| Field | Type | Notes |
|---|---|---|
| `data` | any, nullable | The result. The swagger does not type it: shapes come from code and live tests |
| `errors` | array of `{title, message}`, nullable | **Non-empty = failure, even with HTTP 200** |
| `meta` | object, nullable | Usually `{}` or `null` |

Error handling rule for connectors:

| Condition | Class | Action |
|---|---|---|
| 2xx and `errors` empty or null | ok | use `data` |
| 2xx and `errors` non-empty | rejected | log `title`/`message`; retry a few times, then park the record |
| 401 (after one refresh) / 403 | access | keep the record, retry later, alert a human |
| 404 | not found | resource gone (e.g. list deleted); re-resolve the id |
| 408, 429, 5xx, network | transient | retry with backoff (2, 5, 15, 30, then 60 s) |
| other 4xx | rejected | as above |

A few endpoints break the envelope rule: `Waste/RegisterAllPendingWaste` returns an empty body on success and HTTP 500 with a plain string on error (Verified by External API reference). Login is not wrapped.

### Path style

RPC style, PascalCase: `/api/{Controller}/{Action}`. Examples: `GET /api/Machine/Get/{id}`, `GET /api/Factory/GetById?factoryId=`, `POST /api/PartOrderNumber/Create`, `PUT /api/PartOrderNumber/Update`, `DELETE /api/PartOrderNumber/Delete?id=`. Some ids go in the path, some in the query: check the swagger per endpoint. A customer-specific app API lives under `/incomacapp/api/...` and `/api/IncomacApp/...`.

### Paging

List endpoints that page take these query parameters (Verified by spec):

| Param | Type | Notes |
|---|---|---|
| `page` | int | 1-based |
| `pageSize` | int | 500 used in production for master-data rows |
| `keyword` | string | free-text filter; semantics undocumented and fuzzy: always verify an exact match yourself (Verified) |
| `Orderby` | string | column name; whether it is honoured on every endpoint is Unconfirmed |
| `IsAscending` | bool | |
| `count`, `totalPage`, `config` | | present in the spec; you normally leave them out |

Paged responses carry `count` and `totalPage` (some endpoints say `totalPages`; read both) in `data` (Verified).

### Ids

- All OptiCloud ids are GUIDs: `accountId`, `factoryId`, `machineId`, `partOrderNumberId`, `tableId`, ...
- They are **not strictly RFC 4122** (the variant bits are often off, e.g. `...-4977-08d9...`). Validate with a loose GUID pattern (`/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`, or `z.guid()` in Zod, not `z.uuid()`) (Verified).
- The only external identifiers OptiCloud keys on are: order **number** strings, part counter **internal name**, telemetry parameter **identifier**, IoT device id, master-data **key columns**, operator **workerId** / **cardId**. Everything else you resolve to a GUID with the lookups below and keep in a mapping table.
- "No value" GUIDs come back as all zeros (`00000000-0000-0000-0000-000000000000`) in some reads, e.g. a machine that never had an order (Verified).

### Account scoping

There is no account header and no tenant in the URL. The user decides the account (Verified):

```http
GET /api/User/GetCurrentUser
```

```json
{ "data": { "id": "11111111-2222-3333-4444-555555555555", "email": "<SERVICE_USER_EMAIL>", "name": "Service account",
            "roleName": "...", "permissionName": "AccountAdministrator",
            "accountId": "22222222-3333-4444-5555-666666666666", "accountName": "Customer A",
            "associatedAccounts": [] },
  "errors": [], "meta": {} }
```

- Pass `accountId` / `factoryId` / `machineId` as query or path parameters on calls that take them.
- `permissionName` values seen: `SuperAdministrator`, `Partner`, `AccountAdministrator`, and lower roles (Verified). A user can belong to several accounts (`associatedAccounts`).
- If the user may not read itself (401/403 or `errors[]`), fall back to a configured account id (the scan-station connector does this) (Verified). The example client reads it from `OPTI_ACCOUNT_ID`, uses it only when `GetCurrentUser` is refused, and throws if both exist and disagree ([opticloud-client.ts](../../examples/typescript/opticloud-client.ts), `getAccountId`).
- Use one service user per customer account. Do not run a connector as a super administrator or partner: it sees every account.

## Lookup endpoints (resolve ids before you send)

All `GET`, Bearer. The External API column lists the same lookup on `dataexport.optipeople.dk` (see [external-api.md](external-api.md)).

| Need | Main API | External API | Notes |
|---|---|---|---|
| Who am I, my account | `/api/User/GetCurrentUser`, `/api/Account/GetCurrentAccount` | — | `data.accountId` |
| Accounts | `/api/Account/GetAll`, `/api/Account/GetAccountsWithFactoryAndMachines` | — | admins/partners only; the second returns the whole tree |
| Factories | `/api/Factory/GetByAccountId?accountId=`, `/api/Factory/GetAll`, `/api/Factory/GetById?factoryId=`, `/api/Factory/GetByMachineId?machineId=` | `/Factory/GetAll`, `/Factory/GetById` | |
| Machines | `/api/Machine/GetMachinesForAccountLight?accountId=` (→ `[{id, name, factoryId}]`), `/api/Machine/GetByAccountId/{accountId}`, `/api/Machine/GetByFactoryId/{id}`, `/api/Machine/Get/{id}` (has `factoryId`), `/api/Machine/GetMachinesByRight` | `/Machine/GetAll` | `GetMachinesForAccountLight` is the cheapest |
| Part counters | `/api/Machine/GetPartCounters/{machineId}` | inside `/Machine/GetAll` | internal names to send. See [counters.md](../data/counters.md) |
| Telemetry config | `/api/Machine/GetTelemetryConfiguration?machineId=` | — | parameter identifiers. See [telemetry.md](../data/telemetry.md) |
| Devices | `/api/Device/GetAllDevice?keyword=&page=&pageSize=`, `/api/Device/GetById?deviceId=` | `/Device/GetAll`, `/Device/GetById` | |
| Stop causes | `/api/Waste/GetWasteFoldersAndConfigurationsByMachineId/{machineId}` | `/Machine/GetWasteConfigurations?machineId=` | See [stop-causes.md](../data/stop-causes.md) |
| Orders | `/api/RealtimeDashboard/GetCurrentOrderActiveByMachineId?machineId=`, `/api/RealtimeDashboard/GetOrderNumber?machineId=&number=`, `/api/PartOrderNumber/GetByPage?FactoryId=&page=&pageSize=` | `/Report/CurrentUnitInformation?machineId=`, `/PartOrderNumber/ExternalGetByFactoryId?factoryId=` | `PartOrderNumber/GetByPage` ignored `keyword` in a live test (Verified) |
| Shifts | `/api/MachineShift/ExternalGetMachineShiftByMachineId?machineId=`, `/api/ShiftIdentifier/GetAllByFactoryId?factoryId=` | `/ShiftIdentifier/ExternalGetShiftIdentifiers?factoryId=` | |
| Task lookups | `/api/TaskPriority/GetAll?accountId=`, `/api/TaskStatus/GetAll?accountId=`, `/api/User/GetAllByAccountIdLight/{accountId}` | — | See [operators-and-tasks.md](../data/operators-and-tasks.md) |
| Master data | `/api/MasterData/GetTables/{accountId}?includeHidden=true` | `/MasterData/ExternalGetTables` | always pass `includeHidden=true`, or you may create a duplicate list (Verified). See [master-data-lists.md](../data/master-data-lists.md) |

Known trap: a partner's machine portal calls `/api/external/machines`, `/api/external/oee` and similar. **These paths do not exist** in any swagger copy (Verified absent). Do not copy them.

## Swagger / OpenAPI

- Live: the swagger JSON and its UI under `https://api.optipeople.dk/swagger` (exact URLs in [openapi/README.md](../../openapi/README.md)). From outside OptiPeople's network they answer **403 Access denied** (Verified 2026-11-25); the restriction is by IP (Inferred).
- No copy is kept in this repo: ask OptiPeople for access or a current copy, and never commit one to a public repo. How to search a local copy: [openapi/README.md](../../openapi/README.md). The 2026-11 version is OpenAPI 3.0.4, 790 paths. `data` is untyped and enums are bare integers, so request bodies are reliable and response shapes are not.
- Endpoints the backoffice uses but the 2026-11 version lacks: `WorkOrder/*`, `WorkCenter/*`, `WorkOrderOperation/*` (Verified absent).

## Rules & gotchas

1. Check `errors[]` on every 2xx.
2. Login is not enveloped; everything else is.
3. Refresh needs `username`.
4. Global 15-minute backoff after a wrong password.
5. Ids are loose GUIDs; validate loosely.
6. Most writes are **not idempotent**. The idempotent ones are `PartOrderNumber/ExternalSetPartOrder` (by label), `MasterData/ExternalCreateOrUpdateRow` (by key columns, External API) and `User/CreateOrUpdateOperators` (by workerId, External API). For everything else, read first, then write. See [gotchas.md](../guides/gotchas.md).
7. Value keys in rows may come back camelCased; match names case-insensitively (Verified).
8. Whether `api.optipeople.dk` also accepts `Authorization: Opti <code>` is Unconfirmed. Do not mix the schemes.

## How to verify

1. `GET /api/Connection/IsAPIOnline` (no auth).
2. Log in, then `GET /api/User/GetCurrentUser`: check `accountId` is the customer's account.
3. `GET /api/Machine/GetMachinesForAccountLight?accountId=<ACCOUNT_ID>`: check your mapped machine ids are there.
4. After a write, read it back with the matching lookup. More in [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

## Sources

- The OptiPeople swagger (see [openapi/README.md](../../openapi/README.md)), 2026-11-17 version
- A customer project repo (scan-station integration): station app `OptiCloudClient.cs` (`TokenAsync`, error classes), `StationSettings.cs`; web portal `lib/sync/opticloud-service.ts`, `lib/auth.ts`; design notes on orders and lists. See [scan-station-case.md](../reference/scan-station-case.md)
- `optipeople.qr/src/lib/optipeople.ts`
- `optipeople.task.app/docs/api-contract.md`
- `optipeople.core/src/lib/onboarding/platform.ts`
- `optipeople.backoffice/src/environments/environment.*.ts`, `optipeople.backoffice/src/app/core/service/work-order.service.ts`
- A partner's machine portal (calls to the non-existent `/api/external/*` paths)
