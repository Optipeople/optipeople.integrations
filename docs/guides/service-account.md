# Service accounts

> How a connector logs in to the OptiCloud main API as a dedicated service-account user, keeps its token alive safely, and when to use an External API access code or an IoT device identity instead.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- A "service account" is a **normal OptiCloud user** (e-mail + password) **dedicated to one integration in one customer account**. There is no special service-account type, API key or client-credentials grant on the main API. (Verified)
- Login: `POST https://api.optipeople.dk/api/Authentication/login` with a **JSON** body `{ grant_type: "password", username, password }`. The answer is **not** in the usual envelope. Refresh needs `username` too. (Verified)
- Renew **60 s before** `expires_in`; on a 401 refresh **once** (single-flight) and retry **once**; if refresh fails, log in with the password. (Verified)
- After a wrong password, **stop all logins for 15 minutes**, shared by every process: repeated wrong tries can lock the user. (Verified in two code bases; lockout policy itself Inferred)
- **Never decode the JWT.** Get the account id from `GET /api/User/GetCurrentUser` → `data.accountId`; fall back to a configured account id if that call is refused. (Verified)
- The user needs rights to **create master data (lists, columns, rows)** and **set orders on machines**. A read-only user gets **403** on `CreateRow`. The exact role name is **Unconfirmed**: ask OptiPeople. (Verified behaviour, role Unconfirmed)
- Store the password in env vars or a secret store; on Windows PCs use **DPAPI** like the [scan-station case](../reference/scan-station-case.md). Never in git, logs or config files in plain text.
- Use an **External API access code** for curated reads/writes (including the list upsert), and an **IoT device identity** for time-stamped machine data. See the [comparison](#which-credential-to-use).

---

## The pattern

One integration, one customer account, one user:

- Name the user after the integration and the customer, so admins can see who writes what (for example "Acme ERP connector"). Use an e-mail address on a mailbox OptiPeople or the customer controls, so password resets reach someone.
- The user belongs to **one** account. OptiCloud users can belong to several accounts (`associatedAccounts[]`), and calls take `accountId` as a parameter, so a multi-account user could write into the wrong customer by a config mistake. One user per customer prevents that. (Verified: tenant comes from the user; pattern used by the scan-station connector and optipeople.qr)
- Never reuse a person's login. When that person leaves, the integration breaks, and the audit trail lies.
- Never share one service account between two integrations. Then a password change or lockout stops only one.

Production users of the pattern: a customer's scan-station app (writes lists and machine orders) and its web portal (reads lists), see [scan-station case](../reference/scan-station-case.md); optipeople.qr (creates tasks). See [existing-integrations.md](../reference/existing-integrations.md).

## How to get one

How the integration's service account in the scan-station case was created is not documented in any repo. It is presumably created like any user, by an administrator in the OptiCloud portal / backoffice user admin. (Inferred)

Ask OptiPeople (or the customer's account administrator) for:

| Item | Placeholder | Notes |
|---|---|---|
| User e-mail | `<SERVICE_USER_EMAIL>` | Dedicated to this integration. |
| Password | `<SERVICE_USER_PASSWORD>` | Handed over through a secret channel, never e-mail or chat. |
| Account id | `<ACCOUNT_ID>` | Also readable from `GetCurrentUser`; keep it in config as a fallback. |
| API base URL | `https://api.optipeople.dk` | Staging `https://api-staging.optipeople.dk` exists; whether the customer account and user exist there is Unconfirmed. |
| Rights | | See below. |

### Rights the user needs

The exact role or permission name is **Unconfirmed** (open question). Ask for an account-scoped user who may, as needed by your connector:

| Need | Calls | Scan-station case uses |
|---|---|---|
| Read itself | `GET /api/User/GetCurrentUser` | yes (optional: falls back to configured account id) |
| Read machines and factories | `GET /api/Machine/GetByAccountId/{accountId}`, `GET /api/Machine/Get/{id}`, `GET /api/Factory/GetByAccountId?accountId=` | yes |
| Create lists and columns | `MasterData/GetTables`, `CreateTable`, `GetColumns`, `AddColumn` | yes, on first connect |
| Write and read rows, files | `MasterData/CreateRow`, `UpdateRow`, `GetRow`, `GetRowsPaged`, `MasterDataBlob/Upload`, `Get` | yes |
| Set orders on machines | `RealtimeDashboard/SetOrderToMachine`, `GetCurrentOrderActiveByMachineId`, `PartOrderNumber/ExternalSetPartOrder` | yes |
| Create tasks | `TaskConfiguration/CreateBasicTask`, `TaskPriority/GetAll` | no (optipeople.qr does) |

Facts: a user who may read but not write gets **403** on `CreateRow` (modelled by the scan-station connector's fake server with `--forbid-writes`, Verified as test model). `GetCurrentUser` returns `permissionName` (seen values `SuperAdministrator`, `Partner`, `AccountAdministrator`) and `roleName`; operator roles include `ACCOUNT_ADMINISTRATOR`, `ACCOUNT_USER`, `OPERATOR`. Which of these is the minimum for list writes is Unconfirmed. Do not ask for `SuperAdministrator` or `Partner`: they see other customers.

If the user may not create lists, ask an admin to create the list by hand from your column spec and let the connector only check it ([master-data-lists.md](../data/master-data-lists.md#ensure-a-list-idempotent)).

## Auth flow

### Login (password grant)

```http
POST https://api.optipeople.dk/api/Authentication/login
Content-Type: application/json

{ "grant_type": "password", "username": "<SERVICE_USER_EMAIL>", "password": "<SERVICE_USER_PASSWORD>" }
```

Success (**no** `{data, errors, meta}` envelope):

```json
{ "access_token": "<JWT>", "refresh_token": "<opaque>", "expires_in": 3600, "user_name": "<SERVICE_USER_EMAIL>" }
```

- The body is **JSON**, not form-encoded. No `client_id`, no `scope`, no auth header. (Verified)
- `expires_in` was 3600 s when observed; always read it, never assume it. Refresh-token lifetime is Unconfirmed.
- **Failure** can be HTTP **400**, **401**, or **200 with `errors` and no token**. Rule: the login worked **only if `access_token` is present**. A 200 with neither token nor `errors` (a proxy or captive portal) is "unexpected", not "wrong password". (Verified: `OptiCloudClient.TokenAsync`)
- One reader (`optipeople.core` onboarding) also accepts the token wrapped in `data`, defensively. Doing the same costs nothing.

### Refresh

```json
{ "grant_type": "refresh_token", "username": "<SERVICE_USER_EMAIL>", "refresh_token": "<refresh_token>" }
```

Same endpoint. **`username` is required.** The answer may omit `refresh_token`: keep the old one then. (Verified: portal `toStored`)

### Every other call

```
Authorization: Bearer <access_token>
Content-Type: application/json
```

Every answer is `{ "data": ..., "errors": [{ "title", "message" }], "meta": ... }`. **HTTP 200 with a non-empty `errors` is a failure.** `errors` entries may also be plain strings. (Verified)

### Identity and account id

```http
GET https://api.optipeople.dk/api/User/GetCurrentUser
Authorization: Bearer <access_token>
```

```json
{ "data": { "id": "44444444-5555-6666-7777-888888888888", "email": "<SERVICE_USER_EMAIL>", "name": "Acme ERP connector",
            "roleName": "...", "permissionName": "AccountAdministrator",
            "accountId": "11111111-2222-3333-4444-555555555555", "accountName": "Acme",
            "associatedAccounts": [ "..." ] },
  "errors": [], "meta": {} }
```

- **Never decode the JWT** for the account id or roles: its claims are not a contract. (Verified: a production web portal's `lib/auth.ts` rule)
- If `GetCurrentUser` is refused (some users may not read themselves), use the configured `<ACCOUNT_ID>`: "a user that may not read itself can still write to the account set up for it". (Verified: `CloudSync.cs` `AccountAsync`)
- If both exist and differ, stop and alert: the config points at another customer.

### Token lifecycle (both scan-station implementations agree, Verified)

1. **Renew early.** Refresh when less than 60 s of `expires_in` is left.
2. **On 401**: refresh once, retry the request once. If the retry is 401 again, treat it as an auth failure.
3. **Single-flight.** Only one refresh at a time; concurrent callers wait for it and reuse the result. Two parallel refreshes can invalidate each other's refresh token (Inferred).
4. **Refresh refused** → password login.
5. **Wrong password** → no login attempts for **15 minutes**, for **all** loops and processes. Persist the "blocked until" time where every instance sees it (the scan-station web portal stores it in a private Postgres row so serverless instances agree; the station shares one in-process backoff). A slower loop may wait longer (the scan-station document upload waits 1 hour). Reason: repeated wrong passwords can lock the user out (Inferred lockout policy).
6. **401/403 are about the user, never the record.** Keep the record queued and retry later; alert a human. Never dead-letter data because of an auth error.
7. **Cache the token** across runs for short-lived processes (cron, serverless), tied to user + API URL, so a job every minute does not log in every minute.
8. **HTTPS only** (plain HTTP only to `localhost`). Reuse a saved password only for the same API URL and username it was saved for.

Timeouts used in production: 10-15 s for login and JSON calls, 60 s for file uploads. (Verified)

A ready client with all of this is in [`examples/typescript/opticloud-client.ts`](../../examples/typescript/opticloud-client.ts).

## Credential storage

| Where the connector runs | Store the password in | Never |
|---|---|---|
| Server, container, serverless | Environment variables from the platform's secret store (Vercel sensitive env, Azure Key Vault, AWS Secrets Manager) | in the repo, in `.env` files committed to git, in logs |
| Windows PC (kiosk, station, edge PC) | **DPAPI**, CurrentUser scope, with an app-specific entropy string, in the user's local app-data folder. Example: `%LOCALAPPDATA%\<Vendor>\<App>\password.bin`, entropy `<App>/opticloud-password/v1`. User name, API URL and account id may sit in a plain settings JSON. | plain-text settings files |
| Linux edge device | A root-only file (`chmod 600`) or the device's secret store | world-readable config |

Env var names used in production (names only): the scan-station web portal `OPTICLOUD_SERVICE_USER`, `OPTICLOUD_SERVICE_PASSWORD`, `<CUSTOMER>_ACCOUNT_ID`, `OPTIPEOPLE_API_URL`; optipeople.qr `OPTIPEOPLE_USERNAME`, `OPTIPEOPLE_PASSWORD`, `OPTIPEOPLE_ACCOUNT_ID`, `OPTIPEOPLE_API_URL`. For a new connector use the names the example client reads: `OPTI_API_URL`, `OPTI_USERNAME`, `OPTI_PASSWORD`, `OPTI_ACCOUNT_ID` (and `OPTI_EXTERNAL_URL`, `OPTI_ACCESS_CODE` for the External API). `OPTI_ACCOUNT_ID` is optional: the client's `getAccountId()` asks `GetCurrentUser` first, uses `OPTI_ACCOUNT_ID` only when that call is refused, and throws if both exist and disagree.

Also:

- Do not log request bodies of the login call, `Authorization` headers, tokens, or `GetTempUrl` links.
- Rotation: changing the password breaks the connector until the new one is deployed. Plan the change with OptiPeople; there is only one password per user. A non-expiring service credential has been requested from the backend owner (Unconfirmed).
- Put the secret store location in the handover docs, never the secret.

## One account per customer

- One service user per customer account and integration. Two customers → two users, two secrets, two configs.
- Each connector instance is configured with exactly one `<ACCOUNT_ID>` and checks it against `GetCurrentUser`.
- Partner or super-admin users can see many accounts; do not use them for connectors.

## Which credential to use

| | **Service-account user** | **External API access code** | **IoT device key** |
|---|---|---|---|
| What it is | A normal OptiCloud user (e-mail + password) | A per-account code from an `ExternalApplication` record | An Azure IoT Hub device identity (device id + symmetric key, or a pre-signed SAS token) |
| Who creates it | OptiPeople or the customer's account admin, in the portal / backoffice (Inferred) | Account admin in the portal: Accounts → External API, choosing the allowed endpoints | **OptiPeople only** (IoT Hub registry + platform device + machine pairing) |
| Host | `https://api.optipeople.dk` | `https://dataexport.optipeople.dk/api` | `IotHubProdOptipeople.azure-devices.net:8883` (MQTT), or HTTPS/AMQP via the device SDK |
| Auth on the wire | `POST /api/Authentication/login` → `Authorization: Bearer <JWT>` | `Authorization: Opti <OPTI_ACCESS_CODE>` (or `?access_code=`) | MQTT password = `<SAS_TOKEN>` |
| Scope | Everything the user's rights allow in its account(s) | Only the endpoints granted to that application; account implied by the code; telemetry endpoints need the account's Telemetry feature | One device (plus its child devices `<DEVICE_ID>-n`), so one or a few machines |
| Lifetime / renewal | Access token ~1 h, refresh token Unconfirmed; password until changed | Until regenerated; primary + secondary key allow rotation (Inferred) | SAS tokens are long-lived (years); key until regenerated |
| Typical writes | Create lists + columns, rows, files; `SetOrderToMachine`; tasks; provisioning (admin) | `ExternalCreateOrUpdateRow` (list upsert), `SetMachinePartInformation` (time-stamped order start), `ExternalSetPartOrder`, `CreateOrUpdateOperators`, `RegisterAllPendingWaste` | `MachineState`, `PartCounter`, `Telemetry`, `BatchSetting`, `Heartbeat` with event timestamps |
| Metered | Not known | Yes (`APIUsage/*`) | IoT Hub quota; max 1 message / 5 s per device |
| Biggest risk | Wrong-password lockout; broad rights | Access to every granted endpoint in the account | Flooding gets the device throttled or disabled |
| Docs | [rest-api.md](../channels/rest-api.md) | [external-api.md](../channels/external-api.md) | [iot-hub.md](../channels/iot-hub.md) |

A fourth credential, an **MCP OAuth user** (`https://mcp.optipeople.dk`, scope `mcp:tools`), is for AI agents doing low-volume writes; see [mcp.md](../channels/mcp.md).

Decision rules:

- **Time-stamped machine data** (state, stops, counters, telemetry, order start from a PLC): IoT device key. Not a service user. See [overview.md](../overview.md).
- **Need to create lists or columns, upload files, or use main-API-only calls**: service user.
- **Row sync into an existing list, order start with a past timestamp, operators**: access code, if the customer will grant those endpoints. Fewer moving parts than a password grant.
- Many connectors need two: a service user for setup and files, plus an access code or device key for the data stream.

## Sources

- A customer project repo (scan-station integration), see [scan-station-case.md](../reference/scan-station-case.md):
  - station app `OptiCloudClient.cs` (`TokenAsync`, envelope, 401 handling), `Outbox.cs` (`LoginBackoff`), `CloudSync.cs` (`AccountAsync`), `SettingsStore.cs`, `StationSettings.cs` (DPAPI storage)
  - web portal `lib/sync/opticloud-service.ts` (token cache, shared backoff, `toStored`), `lib/auth.ts`, `.env.example`
  - design notes: web portal plan §9, lists note ("Auth", "Open with the backend owner")
- `optipeople.qr/src/lib/optipeople.ts` (token renew 60 s early, env names)
- `optipeople.task.app/docs/api-contract.md` (login contract, `expires_in` 3600)
- `optipeople.core/src/lib/onboarding/platform.ts` (`platformLogin`)
- `optipeople.backoffice/src/app/core/service/external-api.service.ts` (external applications)
- `optipeople.vola/docs/Optipeople_External_API.pdf` (access code auth)
