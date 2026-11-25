# Glossary

> OptiCloud terms a connector builder meets, what they mean, and where they show up in the API.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](open-questions.md))

## TL;DR for agents

- Hierarchy: **Account → Factory → Machine →** shifts, part counters, telemetry parameters, stop causes.
- A **device** is only an IoT Hub identity. Data reaches a machine through the device paired with it.
- The backend says **waste** where the UI says **stop**. A stop cause is a **waste configuration**.
- An order is a **part order number**; its run on a machine is **part information** (reports: **unit information**). "Batch" is only an `identifierType`.
- Devices send counter **internal names** and telemetry **identifiers**, not display names.
- "Lists" in the UI are **master data** tables in the API.

## Terms

| Term | Meaning | In the API |
|---|---|---|
| **Account** | A customer (tenant). Owns factories, users, lists, external applications. A user can belong to several accounts (Verified) | `accountId`; `GET /api/User/GetCurrentUser` → `data.accountId` |
| **Factory** | A site in an account, with its own time zone and shift identifiers. Orders are per factory (Verified) | `factoryId`; `Factory/*` |
| **Machine** | What works on orders and produces units; has operators, shifts, counters, stop causes, OEE. Id is a GUID (Verified) | `machineId`; `Machine/*`. See [machines.md](../data/machines.md) |
| **Device** | An Azure IoT Hub identity (e.g. `OM0xxxx`) plus its platform row. A machine needs a paired device to receive device data (Verified) | `deviceID`, `ioTHubId`, `devHubId`, `deviceIoTHubId`; `Device/*` |
| **Proxy / child device** | A sub-device id like `<DEVICE_ID>-0`..`-6`. One gateway connection reports for several machines by putting the child id in each message entry (Verified: production log and OptiCore). Whether a child needs its own IoT Hub identity is Unconfirmed ([I6](open-questions.md)) | `proxyDeviceId`; `functions[].deviceId` |
| **Shift** | A planned work period on a machine for a day. Metrics are computed per shift (Verified) | `MachineShift/*` |
| **Shift identifier** | A factory-level name for shifts, e.g. Morning, Day, Night. Every stored shift has one (Verified) | `ShiftIdentifier/*` |
| **Dynamic start / stop** | Machine setting: the shift starts (stops) when the machine starts (stops), inside the planned window; the planned time is the fallback (Verified) | machine settings |
| **Glue shift** | Internal: a shift that crosses midnight is stored as two documents linked by a glue id (Verified) | `glueShiftInformation` |
| **Overtime shift** | Activity outside a planned shift, stored with `shiftId = null` from first to last activity (Verified) | — |
| **OEE** | Overall Equipment Effectiveness = Availability × Performance × Quality (Verified) | `DataExport/GetOEE`; MCP `get_oee_report` |
| **Part counter** (unit counter) | A count of produced units on a machine. Devices send **deltas**; negative = rejected (Verified) | `PartCounter` messages; `Machine/GetPartCounters`. See [counters.md](../data/counters.md) |
| **Internal name** | The counter name devices must send; must match the portal's Counter Configuration exactly (Verified). Also used for telemetry identifiers | `internalName`; IoT `functions[].name` |
| **Telemetry parameter** | A configured process value on a machine (temperature, speed). Versioned per machine; `valueType` `"0"` Text, `"1"` Integer, `"2"` Decimal (Verified); identifier lowercase (Inferred, one field log) | `Machine/GetTelemetryConfiguration`. See [telemetry.md](../data/telemetry.md) |
| **Waste** | Backend word for a stop (downtime event) (Verified) | `Waste/*`, `wasteTimeEvent` |
| **Stop cause / waste configuration** | A reason a stop can be registered with; a per-machine tree of folders and causes, with category, planned flag, colour (Verified) | `wasteConfigurationId`, `MachineWasteConfigurationItems`. See [stop-causes.md](../data/stop-causes.md) |
| **Pending / unregistered stop** | A stop with no cause yet ("Ikke registreret") (Verified) | `stopsAwaitingReason`; `Waste/RegisterAllPendingWaste` |
| **Machine state** | Runtime or downtime (or a stop reason) as sent by a device (Verified) | IoT `MachineState`. See [machine-states.md](../data/machine-states.md) |
| **Part order number** | An order in a factory: `number`, `identifierType`, `status`, custom fields (Verified) | `PartOrderNumber/*`, `partOrderNumberId`. See [orders-and-batches.md](../data/orders-and-batches.md) |
| **Part information / unit information** | One run of an order on one machine, with start, end, speed, target and counts. "Unit information" in reports (Verified) | `partInformationId`, `SetMachinePartInformation`, `Report/ExternalExportUnitInformation` |
| **Default part information** | The hidden "no order" order a machine runs when cleared (Verified) | `isDefaultPartInfo: true`, `number: ""` |
| **identifierType** | What the order number is: 0 Batch, 1 PartNo, 2 OrderNo. Implicitly created orders get 0. There is **no batch entity** (Verified) | `PartOrderNumberIdentifierType` |
| **Custom fields (order)** | Extra text fields on an order, keyed by label (Verified) | `customFieldItems`, `{label, text}`, `{name, value}`, `{n, v}` |
| **Master data / lists** | Account-level generic tables with typed columns and key columns. "Lists" in the UI (Verified) | `MasterData/*`, `tableId`. See [master-data-lists.md](../data/master-data-lists.md) |
| **Key column** | A master-data column marked `isKey`; `ExternalCreateOrUpdateRow` upserts on the key columns (documented in the External API reference; untested) | `isKey` |
| **Operator** | A user with role `OPERATOR`, `workerId`, `cardId`, assigned machines (Verified) | `User/*Operators`. See [operators-and-tasks.md](../data/operators-and-tasks.md) |
| **Task configuration / task instance** | A task template or basic task, and one occurrence of it with status and assignee (Verified) | `TaskConfiguration/*`, `TaskInstance/*` |
| **External application** | An account-level record that owns External API access keys and the list of endpoints it may call (Verified) | `ExternalApplication/*`. See [external-api.md](../channels/external-api.md) |
| **Access code** | The secret used as `Authorization: Opti <code>` or `?access_code=` on the External API; one per account/application (Verified) | `<OPTI_ACCESS_CODE>` |
| **Service account** | Not a special type: a normal OptiCloud user created for an integration, one per customer account, logged in with the password grant (Verified) | See [service-account.md](../guides/service-account.md) |
| **Heartbeat** | A periodic "alive" message from a device (every 600 s on PLCs) (Verified) | IoT `Heartbeat`; `DataExport/GetHeartbeats` |
| **BatchSetting** | IoT message type that starts an order on a machine (Verified) | `inputType: "BatchSetting"`, `value: "startBatch"` |
| **McpTool source** | The source recorded on events written by the MCP `send_*` tools, so they can be told apart from device data (Verified) | possibly `messageSource` 6 on `ProcessEventDTO` (Unconfirmed) |
| **Envelope** | The `{data, errors, meta}` wrapper on every API response except login (Verified) | `ResponseViewModel` |
| **Setup mode** | A machine mode for changeovers, with its own stop handling and auto-close (Verified) | `isSetupMode`, `isDefaultSetupMode` |

## Sources

- OptiPeople MCP server system context (`get_system_context`, 2026-11-25)
- API notes in a customer project repo (kiln drying)
- `Docs/Scripts/Azure/cosmosOutput.json`
- The OptiPeople swagger ([openapi/README.md](../../openapi/README.md))
- Orders design note with live tests in a customer project repo (scan-station integration)
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md`
- `optipeople.backoffice/src/app/core/models/master-data.models.ts`, `optipeople.backoffice/src/app/core/service/external-api.service.ts`
