# External API (dataexport.optipeople.dk)

> How to call OptiCloud's documented External API with an account access code, which endpoints can write, and which reads help a connector.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- Base URL `https://dataexport.optipeople.dk/api`. A customer-specific app API lives under `https://dataexport.optipeople.dk/incomacapp/api`.
- Auth: header `Authorization: Opti <OPTI_ACCESS_CODE>` (preferred) or query `?access_code=<OPTI_ACCESS_CODE>`. No login, no token refresh.
- The code belongs to an **External Application** in the customer's account. Each application is granted **specific endpoints**. A call to an endpoint not granted fails.
- Writes: `Machine/SetMachinePartInformation` (start an order at a given time), `PartOrderNumber/ExternalSetPartOrder` (order custom fields, idempotent), `MasterData/ExternalCreateOrUpdateRow` (the only true upsert for lists), `User/CreateOrUpdateOperators` (upsert by workerId), `Waste/RegisterAllPendingWaste`, machine notifications.
- Responses use the envelope `{data, errors, meta}`. HTTP 200 can still carry `errors`.
- Usage is metered per account and per application.
- The official reference is a public PDF with 54 endpoints: <https://storageprodoptipeople.blob.core.windows.net/application-resources/v1/Optipeople_External_API.pdf>.

## When to use this channel

Use it when the customer (or OptiPeople) can create an External Application for you, and you need one of the curated writes listed below, or simple reads. It needs no user password, so it suits a small server-side connector. It cannot send machine states, part counters or telemetry: use [IoT Hub](iot-hub.md) for those. For everything else, use the [main REST API](rest-api.md).

## Base URLs

| What | URL |
|---|---|
| External API | `https://dataexport.optipeople.dk/api` (Verified) |
| Customer-specific app API | `https://dataexport.optipeople.dk/incomacapp/api` (Verified) |
| Health check | `GET https://dataexport.optipeople.dk/api/Connection/IsAPIOnline` (Verified live) |
| Reference PDF | <https://storageprodoptipeople.blob.core.windows.net/application-resources/v1/Optipeople_External_API.pdf> (Verified) |

There is no staging host documented for the External API (Unconfirmed).

## Authentication

```http
POST https://dataexport.optipeople.dk/api/Machine/SetMachinePartInformation
Authorization: Opti <OPTI_ACCESS_CODE>
Content-Type: application/json
```

or, when a header is impossible:

```http
GET https://dataexport.optipeople.dk/api/Machine/GetAll?access_code=<OPTI_ACCESS_CODE>
```

- The header is preferred (Verified, reference p. 2). A query-string code ends up in proxy and server logs.
- The code is randomly generated per account and found in the portal: **portal.optipeople.dk > Accounts > External API** (Verified).
- Keep the code in a secret store or environment variable (`OPTI_ACCESS_CODE`). Never commit it. Treat it like a password: it acts for the whole account.
- The account is implied by the code. Most endpoints take no `accountId`.

### External Applications and grants

Behind the code is an `ExternalApplication` record (Verified, backoffice code and swagger):

| Field | Meaning |
|---|---|
| `accountId` | the account it acts for |
| `name` | label shown in the portal |
| `primaryAccessKey`, `secondaryAccessKey` | two keys, for rotation. That the `Opti` code is one of these keys is Inferred |
| `userId` / `userEmail` | the user it is tied to |
| `endpoints[]` | the endpoints this application may call (`endpointId`s from `GET /api/ExternalApplication/GetAllEndpoints`) |

- Access is granted **per endpoint, per application** (Verified). Ask the account administrator (or OptiPeople) to tick exactly the endpoints your connector needs.
- Telemetry endpoints also need the account feature "Telemetry" switched on (Verified).
- Managed with `/api/ExternalApplication/Create|Update|Delete|GetByAccount|GenerateCode` on the main API (account admin). A connector does not call these.
- What a call to a non-granted endpoint returns (401, 403 or an envelope error) is Unconfirmed. Treat all three as "access".
- Whether `api.optipeople.dk` accepts the `Opti` scheme is Unconfirmed. Use `dataexport.optipeople.dk` for `Opti` calls.

### Usage metering

Every call is metered (Verified). Reads for the account admin:

- `GET /APIUsage/GetUsageForAccount?startDate=&endDate=`
- `GET /APIUsage/GetUsageForExternalApplication?externalApplicationId=&startDate=&endDate=`

Data packages shared between API and MCP are planned; the numbers are not settled (Unconfirmed). Do not poll more than you need.

## Response envelope

```json
{ "data": {}, "errors": [ { "title": "string", "message": "string" } ], "meta": {} }
```

- Non-empty `errors` = failure, even on HTTP 200 (Verified).
- Exception: `POST /Waste/RegisterAllPendingWaste` returns HTTP 200 with an **empty body** on success and HTTP 500 with a plain string on error (Verified, reference #50).

## Write endpoints

Paths are relative to `https://dataexport.optipeople.dk/api` unless they start with `/incomacapp`. Numbers are the reference PDF's endpoint numbers.

| # | Method, path | Body | Semantics | Idempotent |
|---|---|---|---|---|
| 11 | `POST /Machine/SetMachinePartInformation` | `{ partInformationName, machineId, expectedSpeed?, totalAmountToProduce?, timeOfOccurence?, customFields?: [{name, value}] }` | Start an order on a machine **at a given time**. Details in [orders-and-batches.md](../data/orders-and-batches.md) | Unconfirmed ([O1](../reference/open-questions.md)) |
| 30 | `POST /PartOrderNumber/ExternalSetPartOrder` | `{ factoryId, partOrderNumber, customFields?: [{label, text}] }` | Create or update an order at factory level; upserts custom fields **by label**; does not touch the running machine run | Yes (Verified live) |
| 32 | `POST /MasterData/ExternalCreateOrUpdateRow/{tableId}` | `{ values: { <column>: <value> } }` | Upsert a list row by the table's key columns. Must include every key column; table needs ≥1 key column | Yes: documented in the External API reference; untested |
| 33 | `POST /MasterData/ExternalCreateRow/{tableId}` | `{ values: {...} }` | Create a row | No |
| 39 | `PUT /MasterData/ExternalUpdateRow/{rowId}` | `{ values: {...} }` | Update the given values | Yes (by row id) |
| 34 | `DELETE /MasterData/ExternalDeleteRow/{rowId}` | — | Delete a row | — |
| 45 | `POST /User/CreateOperators` | `[ {name, workerId, email?, phoneNumber?, password?, cardId?, sendCredentialsEmail?, machineIds?} ]` | Create operators | No |
| 46 | `POST /User/CreateOrUpdateOperators` | same array | **Upsert by `workerId`**. `machineIds` on update replaces the assignments | Yes (Verified, reference) |
| 49 | `PUT /User/UpdateOperators` | `[ {id?, workerId, name, cardId, phoneNumber, machineIds} ]` | Update by `id`, else by `workerId`. Cannot change e-mail or password | Yes |
| 47 | `DELETE /User/DeleteOperator` | — | Soft delete | — |
| 50 | `POST /Waste/RegisterAllPendingWaste?machineId=&wasteConfigurationId=` | — | Give every pending (unregistered) stop on the machine one stop cause | Yes in effect (Inferred) |
| 53 | `POST /incomacapp/api/MachineNotification/CreateByDeviceIoTHubId` | `{ deviceIoTHubId, topic, title, body, severity }` | Push a notification to the devices of the account's customer-specific mobile app. `severity` 0 Info, 1 Warning, 2 Error. `data` = new id | No |
| 54 | `POST /incomacapp/api/MachineNotification/DismissTopicByDeviceIoTHubId` | `{ deviceIoTHubId, topic }` | Dismiss notifications by topic | Yes |

Data-specific detail: orders in [orders-and-batches.md](../data/orders-and-batches.md), lists in [master-data-lists.md](../data/master-data-lists.md), operators and notifications in [operators-and-tasks.md](../data/operators-and-tasks.md), stop causes in [stop-causes.md](../data/stop-causes.md).

Note the custom-field shape differs: `SetMachinePartInformation` uses `{name, value}`; `ExternalSetPartOrder` uses `{label, text}` (Verified by spec).

### Example: start an order at a given time

```http
POST https://dataexport.optipeople.dk/api/Machine/SetMachinePartInformation
Authorization: Opti <OPTI_ACCESS_CODE>
Content-Type: application/json

{
  "partInformationName": "58556",
  "machineId": "11111111-2222-3333-4444-555555555555",
  "expectedSpeed": 120,
  "totalAmountToProduce": 500,
  "timeOfOccurence": "2026-11-25T06:00:00Z",
  "customFields": [ { "name": "Customer", "value": "ACME" } ]
}
```

Response: `{"data":{},"errors":[],"meta":{}}`.

## Useful reads

| # | Method, path | What you get |
|---|---|---|
| 4, 5 | `GET /Factory/GetAll`, `GET /Factory/GetById?factoryId=` | factories and their ids |
| 6, 7 | `GET /Device/GetAll`, `GET /Device/GetById?deviceId=` | devices and their status |
| 9 | `GET /Machine/GetAll` | machines the code can see, incl. counters |
| 10 | `GET /Machine/GetWasteConfigurations?machineId=` | stop causes (`wasteConfigurationId` for #50) |
| 12 | `GET /MachineShift/ExternalGetMachineShiftByMachineId?machineId=` | shifts on a machine |
| 15 | `GET /DataExport/GetHeartbeats` | device heartbeats: is data arriving? |
| 17 | `GET /DataExport/GetLatestStop?machineId=` | latest stop: did your state arrive? |
| 23 | `GET /Report/CurrentUnitInformation?machineId=` | the order currently on a machine |
| 28 | `GET /PartOrderNumber/ExternalGetByFactoryId?factoryId=` | orders in a factory |
| 29 | `GET /PartOrderNumber/ExternalGetUnitsProduced?machineId=&counterName=&from=&to=` | exact units between timestamps |
| 31 | `GET /ShiftIdentifier/ExternalGetShiftIdentifiers?factoryId=` | shift identifiers |
| 35–38 | `GET /MasterData/ExternalGetTables`, `ExternalGetTable/{tableId}`, `ExternalGetRows/{tableId}`, `POST ExternalSearchRows/{tableId}` | lists, columns, rows; search is AND on `{values}` |
| 48 | `GET /User/GetOperators` | operators with machine assignments |
| 13, 14, 18, 19, 22 | `GET /DataExport/GetDataExport`, `GetEventExport`, `GetOEE`, `GetOrderReportExport`, `GetTelemetryData` | exports for verification and reporting |

## Rules & gotchas

1. Check `errors[]` on every 2xx.
2. One code = one account. A connector for several customers needs one code per customer.
3. Ask for the smallest set of endpoint grants.
4. Rotate a code that has been shared in a file, chat or repository. Never put one in code or docs.
5. Do not copy the access code shown as an example in the reference PDF. Use your own.
6. Most operator, task and master-data reads are account-wide; filter on your side.

## How to verify

1. `GET /Connection/IsAPIOnline` (no code).
2. `GET /Machine/GetAll` with your code: a 2xx with empty `errors` proves the code and the grant.
3. After `SetMachinePartInformation`, read `GET /Report/CurrentUnitInformation?machineId=`.
4. After a list upsert, `POST /MasterData/ExternalSearchRows/{tableId}` with the key values.

See [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

## Sources

- External API Reference PDF (public URL above); text copy `optipeople.vola/docs/api-doc.txt`
- The OptiPeople swagger (see [openapi/README.md](../../openapi/README.md)) (schemas `SetMachinePartInfomationDTO`, `PartOrderNumberExternalDTO`, `CreateOrUpdateOperator`, `CreateMachineNotificationRequest`)
- `optipeople.backoffice/src/app/core/service/external-api.service.ts`, `optipeople.backoffice/src/app/core/models/api.endpoint.model.ts`
- `optipeople.website/content/blog/opticloud-api-how-to-use-it-step-by-step.md`
- A customer project repo (scan-station integration): live test of `ExternalSetPartOrder`
- A script in `Docs/Scripts/OptiPy/` for one customer (SAP export → `SetMachinePartInformation`)
- A customer bridge to a maintenance system (query-string auth, reads)
