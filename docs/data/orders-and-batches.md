# Orders and batches

> How OptiCloud models orders ("part order numbers" and their runs on machines), every way to start an order or set its fields, and which one to choose.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- An order is a **PartOrderNumber** in a **factory**. Running it on a machine creates a **PartInformation** run. One machine runs one order at a time; starting another ends the previous run.
- "Batch" is **not an entity**. It is `identifierType 0` on an order (0 Batch, 1 PartNo, 2 OrderNo). There is no batch endpoint.
- A machine always has an order. "No order" is a hidden **default order** (`isDefaultPartInfo: true`, `number: ""`).
- Best ways to start an order on a machine: IoT Hub `BatchSetting` (device has an IoT identity) or External API `SetMachinePartInformation` (timestamped). MCP `send_order` for a few by hand.
- Main-API `RealtimeDashboard/SetOrderToMachine` uses **server time** and is **not idempotent**: the same number again starts a new run. Always read the current order first.
- Set order custom fields with `PartOrderNumber/ExternalSetPartOrder` (idempotent, upserts by label, does not touch the run). Its fields are `{label, text}`; `SetMachinePartInformation` uses `{name, value}`; IoT uses `{n, v}`.

## What it is in OptiCloud

| Concept | Entity | Scope | Notes |
|---|---|---|---|
| Order | `PartOrderNumber` | per **factory** | `number` (your order id, string), `identifierType`, `status`, `customFieldItems[]` (Verified) |
| Run of an order on a machine | `PartInformation` ("unit information" in reports) | per machine | start/end, `expectedSpeed`, `totalAmountToProduce`, produced/rejected per counter (Verified) |
| Per-machine planning defaults | `MachinePartInformation` | per machine | default speed and target for a known order (Verified) |
| No order | default part information | per machine | `isDefaultPartInfo: true`, `number: ""` (Verified) |

Enums (integers on the wire, Verified by spec and live test):

| `identifierType` | Meaning | | `status` | Meaning |
|---|---|---|---|---|
| 0 | Batch (UI: "Batch Number") | | 0 | Active |
| 1 | PartNo | | 1 | Complete |
| 2 | OrderNo | | | |

Rules (Verified unless tagged):

- One machine runs one order at a time. Starting an order closes the previous run on that machine.
- Orders created implicitly by a start (IoT, `SetOrderToMachine`, `send_order`) are created in the machine's factory with `identifierType 0` (Verified for `SetOrderToMachine`; Inferred for the others).
- Whether a count is booked to the order running at the count's event time or to the one running when the message is processed is Unconfirmed ([O8](../reference/open-questions.md)). Send the order start (`BatchSetting`) **before** the counts of that order, with an earlier event time, so both readings give the same result.
- A machine never returns to "no order at all". Clearing switches it to the hidden default order.
- Reading "no order" comes in two shapes: a machine that never had an order returns all-zero GUIDs and `number: null`; a cleared one returns `isDefaultPartInfo: true` and `number: ""`. An empty `data` means "unknown", not "no order".
- Order time needs no IoT device, but OEE needs a running signal and counts. A machine with orders only shows order time and no OEE.

## Which channel can send it

| Option | Channel | Client time? | Idempotent? | Custom fields | Creates missing order? | Use when |
|---|---|---|---|---|---|---|
| A. `BatchSetting` message | [IoT Hub](../channels/iot-hub.md) | yes (`functions[].time`) | Unconfirmed | `customFields: [{n, v}]` | yes (Inferred) | the machine already has an IoT device identity |
| B. `Machine/SetMachinePartInformation` | [External API](../channels/external-api.md) (also on main API) | yes (`timeOfOccurence`) | Unconfirmed | `customFields: [{name, value}]` | Unconfirmed (likely) | server-side connector from ERP/MES with an access code |
| C. `RealtimeDashboard/SetOrderToMachine` | [Main API](../channels/rest-api.md) | **no** (server time) | **no** | ignored | yes, `identifierType 0` | a live station that sets "what runs now" ([scan-station case](../reference/scan-station-case.md)) |
| D. `PartOrderNumber/ExternalSetPartOrder` | External API or main API | n/a | **yes** | `customFields: [{label, text}]`, upsert by label | yes ("create or update"; not tested) | set or update an order's fields; does not start it |
| E. `PartOrderNumber/Create`, `Update`, `SetPartOrder` | Main API | n/a | Create: no. Update: full replace | `customFieldItems[]` | — | create orders ahead, complete them (`status: 1`) |
| F. `WorkOrder/*` (planning module) | Main API | n/a | Unconfirmed | configurable columns | — | planning, if the account has the WorkOrders feature. **Not in swagger** (Unconfirmed) |
| G. `send_order` | [MCP](../channels/mcp.md) | yes (`timestamp`) | yes: running order = no change | `{ "<name>": "<value>" }` | yes | an agent, a few orders by hand |

### Recommendation

| Your situation | Do this |
|---|---|
| A device already sends states/counts over IoT Hub for this machine | A. `BatchSetting` on the same device identity, then counts |
| ERP/MES pushes order starts with real times, no IoT device | B. `SetMachinePartInformation`, then D. `ExternalSetPartOrder` for extra fields |
| A station app knows "what runs now" and has a service user | C. `SetOrderToMachine` **only when the number differs** from the current order, then D for fields |
| You must store order header data (customer, delivery week) | D. `ExternalSetPartOrder` (order fields) or a master-data list ([master-data-lists.md](../data/master-data-lists.md)) |
| Close an order | E. `PartOrderNumber/Update` with `status: 1` (read the full order first) |
| An agent asked to start one order | G. `send_order` |
| Replay history | A or B with past timestamps. Never C (server time) |

## Payloads

### A. IoT Hub `BatchSetting`

```json
{ "time": "2026-11-25T06:00:00.000Z", "inputType": "BatchSetting",
  "functions": [ { "deviceId": "<DEVICE_ID>", "name": "58556", "value": "startBatch", "e": "120",
                   "time": "2026-11-25T06:00:00.000Z",
                   "customFields": [ { "n": "Customer", "v": "ACME" } ] } ] }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `functions[].name` | string | yes | the order number. **Must not be empty** (Verified, schema blog) |
| `functions[].value` | string | yes | `startBatch` (`StartBatch` also seen; case-sensitivity Unconfirmed) |
| `functions[].e` | string or number | no | expected speed, units per hour (Verified, schema blog) |
| `functions[].totalAmountToProduce` | string | no | order quantity. Sent by gateways (OptiGateV2 sends `"0"`) and present in the backend DTO `ProcessEventOmronDTO` (Verified); not in the public MQTT schema. Whether OptiCloud stores it is Unconfirmed ([O5](../reference/open-questions.md)) |
| `functions[].customFields` | `[{n, v}]` | no | whether these become order custom fields is Unconfirmed |
| `functions[].time` | ISO 8601 UTC | yes | event time; may be in the past |

Full contract: [iot-hub.md](../channels/iot-hub.md), [schemas/iot-hub/](../../schemas/iot-hub/).

### B. External API `SetMachinePartInformation`

```http
POST https://dataexport.optipeople.dk/api/Machine/SetMachinePartInformation
Authorization: Opti <OPTI_ACCESS_CODE>
Content-Type: application/json

{ "partInformationName": "58556",
  "machineId": "11111111-2222-3333-4444-555555555555",
  "expectedSpeed": 120,
  "totalAmountToProduce": 500,
  "timeOfOccurence": "2026-11-25T06:00:00Z",
  "customFields": [ { "name": "Customer", "value": "ACME" } ] }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `partInformationName` | string | yes | order number |
| `machineId` | GUID | yes | |
| `expectedSpeed` | int32 | no | |
| `totalAmountToProduce` | int32 | no | |
| `timeOfOccurence` (sic) | date-time | no | "Time when the part order takes effect on the machine". Send UTC with `Z`. Past times used by replay scripts (Verified); exact back-dating behaviour Unconfirmed |
| `customFields` | `[{name, value}]` | no | |

Response `{"data":{},"errors":[],"meta":{}}`. The DTO name is spelled `SetMachinePartInfomationDTO` in the swagger. Unconfirmed: whether an empty name clears the order, and whether a repeat of the running order starts a new run.

### C. Main API `SetOrderToMachine`

```http
POST https://api.optipeople.dk/api/RealtimeDashboard/SetOrderToMachine
Authorization: Bearer <access_token>
Content-Type: application/json

{ "machineId": "11111111-2222-3333-4444-555555555555", "number": "58556", "expectedSpeed": 0 }
```

Live-tested 2026-11-10 (Verified):

- Server stamps the time. No client time.
- **Not idempotent.** Every call starts a new run, even for the number already running. That splits time.
- Unknown numbers are created in the machine's factory as `identifierType 0`, `status 0`.
- `number: ""`, `null` or missing switches to the hidden default order ("no order").
- Ignores custom fields.
- Errors arrive as HTTP 200 with `errors[]`.
- The scan-station connector sends `expectedSpeed: 0`; whether 0 means "machine default" is Unconfirmed.
- Response `data`: `{partInformationId, partOrderNumberId, number, startDate, endDate, expectedSpeed, totalAmountToProduce, produced, rejected, totalUptimeInSeconds, totalPartInformationTimeInSeconds, partOrderType, partCounters}`.

**Read first, set only if different:**

```http
GET https://api.optipeople.dk/api/RealtimeDashboard/GetCurrentOrderActiveByMachineId?machineId=11111111-2222-3333-4444-555555555555
```

Current number = `""` when `isDefaultPartInfo` is true or `partOrderNumberId` is all zeros; else `number` trimmed. Unknown (empty `data`) = do not set. After a failed set, read again before anything else (the call may have got through). The scan-station connector also waits ~3 s for the desired state to settle before setting it. Code: [opticloud-client.ts](../../examples/typescript/opticloud-client.ts) `setOrderIfDifferent`.

### D. `ExternalSetPartOrder` (order custom fields)

```http
POST https://api.optipeople.dk/api/PartOrderNumber/ExternalSetPartOrder
Authorization: Bearer <access_token>
Content-Type: application/json

{ "factoryId": "22222222-3333-4444-5555-666666666666",
  "partOrderNumber": "58556",
  "customFields": [ { "label": "Customer", "text": "ACME" }, { "label": "Position", "text": "5" } ] }
```

Same body on `https://dataexport.optipeople.dk/api/PartOrderNumber/ExternalSetPartOrder` with `Authorization: Opti <OPTI_ACCESS_CODE>`, and on `/incomacapp/api/Order/SetOrder` (a customer-specific app API).

| Field | Type | Required | Notes |
|---|---|---|---|
| `factoryId` | GUID | yes | from `GET /api/Machine/Get/{machineId}` → `data.factoryId`; cache per machine |
| `partOrderNumber` | string | yes | the order number |
| `customFields[].label` | string | yes | field label; the upsert key |
| `customFields[].text` | string | yes | value, always text |

Live-tested (Verified): **idempotent; upserts fields by label; does not change the running run.** Response `{"data":null,"errors":[],"meta":{}}`. Send it **after** the order exists (for example after option C). Creating a new order through it is in the spec but untested.

Custom-field shapes compared:

| Call | Item shape | Key |
|---|---|---|
| IoT `BatchSetting` | `{ "n": "...", "v": "..." }` | `n` |
| `SetMachinePartInformation` | `{ "name": "...", "value": "..." }` | `name` |
| `ExternalSetPartOrder` | `{ "label": "...", "text": "..." }` | `label` |
| `PartOrderNumberDTO.customFieldItems` | `{ id, customFieldType, label, value1, value2, sortOrder, imageRefId }` | `label` |
| MCP `send_order` | `{ "<name>": "<value>" }` | name; field must be configured on the machine |

### E. PartOrderNumber CRUD (main API)

| Method, path | Body | Notes |
|---|---|---|
| `POST /api/PartOrderNumber/Create` | `PartOrderNumberDTO` | `factoryId` required in practice |
| `POST /api/PartOrderNumber/SetPartOrder` | `PartOrderNumberDTO` | upsert by number (Inferred) |
| `PUT /api/PartOrderNumber/Update` | `PartOrderNumberDTO` | **full replace**: read the order, change fields, send it all back. Set `status: 1` to complete |
| `DELETE /api/PartOrderNumber/Delete?id=` | — | |
| `GET /api/PartOrderNumber/GetByPage?FactoryId=&page=&pageSize=` | — | `keyword` was ignored in a live test |
| `POST /incomacapp/api/Order/CompleteCurrentOrderByDeviceIoTHubId` | `{ "deviceIoTHubId": "<DEVICE_ID>" }` | needs the machine's IoT device id |

`PartOrderNumberDTO` fields: `id, number, partOrderId, machineId, expectedSpeed, totalAmountToProduce, factoryId, isDefaultPartInfo, identifierType, status, completedDate, customFieldItems[], machineOrderCustomFields[], machineOrderCustomFieldValues[]` (Verified by spec).

```json
{ "number": "58556", "factoryId": "22222222-3333-4444-5555-666666666666",
  "identifierType": 2, "status": 0, "isDefaultPartInfo": false,
  "expectedSpeed": 120, "totalAmountToProduce": 500,
  "customFieldItems": [ { "customFieldType": 0, "label": "Customer", "value1": "ACME", "sortOrder": 0 } ] }
```

`customFieldType` values are not named in the spec (Unconfirmed; 0 assumed to be text).

Per-machine custom fields (`MachineOrderCustomField/*`, `Machine/UpdateMachineOrderCustomFieldValues`) accept writes, but nothing reads them back (Verified). Use the order's own fields (option D) instead.

#### Per-machine order defaults (`MachinePartInfomation/*`, for humans)

The portal's "unit information" settings per machine (spelled `Infomation` in the swagger). Paths, methods and body Verified in the swagger; meaning Inferred from the fields. They store defaults (expected speed, quantity) for an order number on one machine. They do **not** start the order and take no time.

| Method, path | Body | Notes |
|---|---|---|
| `POST /api/MachinePartInfomation/Create` | `MachinePartInformationDTO` `{ machineId, partInformationId, partInformationName, expectedSpeed (int32), totalAmountToProduce (int32) }` | Not idempotent (Inferred): read first |
| `PUT /api/MachinePartInfomation/Update` | same, with `id` | Full object (Inferred) |
| `GET /api/MachinePartInfomation/GetMachinePartInfomations?machineId=<MACHINE_ID>` | — | Read the current defaults |
| `DELETE /api/MachinePartInfomation/Delete/{id}` | — | |

Bulk import: `POST /api/MachinePartInfomation/importUnitInfomation/{machineId}` (file format: open question S4).

### F. Work orders (planning module) — Unconfirmed

Seen only in the backoffice client, not in the swagger: `POST /api/WorkOrder/Create { factoryId, values: { <column>: <value> }, planningLock? }`, `PUT /api/WorkOrder/Update { id, factoryId, values, planningLock? }`, `DELETE /api/WorkOrder/Delete/{factoryId}/{id}`, `GET /api/WorkOrder/GetColumns/{factoryId}`, `GET /api/WorkOrder/GetById/{factoryId}/{id}`, plus `WorkCenter/*` and `WorkOrderOperation/Update`. Columns are configurable; statuses Active, Complete, Planned, InProgress, OnHold. Do not build on it until OptiPeople confirms it is deployed.

### G. MCP `send_order`

See [mcp.md](../channels/mcp.md#send_order). Unlike C, a repeat of the running order changes nothing.

## Rules & gotchas

1. Start the order before you send counts for it.
2. `SetOrderToMachine` is not idempotent and has no client time: read first; never replay history through it.
3. Do not set while the current order is unknown (empty `data`, network error).
4. If someone changes the order on the dashboard, decide who leads. The scan-station connector lets OptiPeople lead: after two agreeing reads 5 s apart it accepts the change and does not set its own order back.
5. Two stations mapped to one machine: the last start wins. Map one source to one machine.
6. `PartOrderNumber/Update` is a full replace and can reset fields. Prefer `ExternalSetPartOrder` for fields.
7. Order numbers are per factory. The same number in two factories is two orders.
8. `Machine/GetByPage.currentOPNumber` does not reflect the current order (Verified). Use `GetCurrentOrderActiveByMachineId`.

## How to verify

- Main API: `GET /api/RealtimeDashboard/GetCurrentOrderActiveByMachineId?machineId=` → `number`, `startDate`.
- External API: `GET /Report/CurrentUnitInformation?machineId=`; `GET /PartOrderNumber/ExternalGetByFactoryId?factoryId=`.
- Order fields: `GET /api/RealtimeDashboard/GetOrderNumber?machineId=&number=` → `customFieldItems`.
- MCP: `get_machine_status`.
- History: External API `GET /Report/ExternalExportUnitInformationV2` (runs with custom fields).

See [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

## Sources

- A customer project repo (scan-station integration): design note on orders (model and live test 2026-11-10), "Orders on machines" note, station app `OptiCloudClient.cs`, `MachineOrders.cs`. See [scan-station-case.md](../reference/scan-station-case.md)
- The OptiPeople swagger ([openapi/README.md](../../openapi/README.md)) (`PartOrderNumberDTO`, `SetMachinePartInfomationDTO`, `PartOrderNumberExternalDTO`, `PartOrderNumberIdentifierType`, `PartInformationStatus`, `MachinePartInfomation/*`, `MachinePartInformationDTO`)
- External API Reference PDF #11, #23, #28, #30; text copy `optipeople.vola/docs/api-doc.txt`
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md` (`BatchSetting`)
- `OPCUA/IoTHubClient.py`, `DemoMachineWebJob/DemoMachineWebJob/Machine.cs` (`BatchSetting` senders)
- `optipeople.backoffice/src/app/core/service/work-order.service.ts` (WorkOrder API)
- A customer script in `Docs/Scripts/OptiPy/` (ERP → `SetMachinePartInformation`)
