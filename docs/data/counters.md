# Part counters

> How to send produced units, rejects, running hours and lengths to OptiCloud part counters.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- IoT Hub message `inputType: "PartCounter"`, `name` = the counter's **internal name** (exact), `value` = **delta** since your last message, as a string. (Verified)
- **Negative value = rejects/scrap** (`"-2"` = two rejects). Give the reject entry a timestamp **1 s earlier** than a good-count entry for the same moment. (Verified)
- Several counters go in one message (`functions[]`), e.g. `Counter` and `Meter`. Decimals are accepted (`"1.274"`). (Verified)
- Never send `0`. Never send running totals. Persist how much you have sent so retries do not double count.
- Running hours: counter `Drifttimer`, value `"1"` per full hour of production. (Verified, gateway convention)
- The counter must exist on the machine first (`Machine/AddPartCounter`). What happens to unknown names is Unconfirmed (I1).

## What it is in OptiCloud

A part counter (also "unit counter") counts output on a machine. A machine can have several (for example pieces, kg, m²). Each has a friendly (display) name, an **internal name** (what devices send), decimals, rounding (`Round`, `Floor`, `Ceil`) and a unit (Verified). The machine's main counter feeds performance and quality in OEE. Counts are stored per shift and per running order (Verified, Cosmos shift document: `produced`, `rejected` per counter per order).

## Channels

| Channel | Timestamp | Use |
|---|---|---|
| **IoT Hub `PartCounter`** ([iot-hub.md](../channels/iot-hub.md)) | client | **Recommended for all connectors.** |
| MCP `send_part_counter` ([mcp.md](../channels/mcp.md)) | optional client, ISO 8601 with offset, not in the future | A few manual registrations by an agent. |
| REST `PUT /api/Machine/AddUnitManual?machineId=&unit=&internalName=` | **server time** | Manual corrections only. |
| REST `PUT /api/Machine/RejectPartCounter` `{machineId, rejectedItem, internalName}` | server time | Manual reject registration. |
| REST `PUT /api/Machine/EditProducedUnitCounter` `{machineId, action, adjustment, internalName}` | server time | Corrections; `action` values Unconfirmed. |

## Payload

```json
{
  "time": "2026-11-25T08:31:00.000Z",
  "inputType": "PartCounter",
  "functions": [
    { "deviceId": "<DEVICE_ID>", "name": "Counter", "value": "-1", "time": "2026-11-25T08:30:59.000Z" },
    { "deviceId": "<DEVICE_ID>", "name": "Counter", "value": "12", "time": "2026-11-25T08:31:00.000Z" },
    { "deviceId": "<DEVICE_ID>", "name": "Meter", "value": "1.274", "time": "2026-11-25T08:31:00.000Z" }
  ]
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `functions[].deviceId` | string | yes | Machine's device id (child id behind a proxy). |
| `functions[].name` | string | yes | Counter **internal name**, exactly as configured. Seen: `Counter`, `counter`, `Parts`, `m2`, `Meter`, `InspectOK`, `Emner`, `Drifttimer`. |
| `functions[].value` | string | yes | Delta. Integer or decimal (`.` separator). Positive = produced, negative = rejected. Not `0`. |
| `functions[].time` | string, ISO 8601 | yes | Event time (end of the counting interval). |

Schema: [part-counter.schema.json](../../schemas/iot-hub/part-counter.schema.json).

### Running hours (`Drifttimer`)

OptiGate sends a `PartCounter` named `Drifttimer` with value `"1"` for each full hour the production signal was on (older gateways: `HourCounter`) (Verified). This only works if the machine has a counter with that internal name. It is a convention, not a built-in.

### Length (`Meter`)

The IO gateway can measure length and sends it as counter `Meter` in metres with 3 decimals in the same message as `Counter` (Verified, ultralight).

### Counter definition endpoints (main API, Bearer)

```json
POST https://api.optipeople.dk/api/Machine/AddPartCounter/<MACHINE_ID>
{ "friendlyName": "Good parts", "internalName": "Counter", "unitOfMeasurement": "pcs",
  "formattingSettings": { "counterDecimals": 0, "counterRoundingMethod": 0 } }
```

- Update: `PUT /api/Machine/UpdatePartCounter/<MACHINE_ID>` `{currentInternalName, newFriendlyName, newInternalName, formattingSettings, unitOfMeasurement}`
- Delete: `DELETE /api/Machine/DeletePartCounter/<MACHINE_ID>/<internalName>`
- Read: `GET /api/Machine/GetPartCounters/<MACHINE_ID>` (External API: via `GET /Machine/GetAll`)

Usually OptiPeople or the customer sets counters up in the portal (Counter Configuration). A connector should read them and fail loudly if an expected internal name is missing.

### MCP alternative

```json
{ "machine": "<MACHINE_ID or name>", "counter": "Counter", "amount": -2, "timestamp": "2026-11-25T09:30:00+01:00" }
```

`counter` accepts display or internal name; `amount` is a number, not 0. Recorded with source `McpTool`; returns `processed` / `ignored` (Verified, tool schema).

## Rules & gotchas

- **Deltas, not totals.** Send `current_total - total_already_sent`. Persist `total_already_sent` (gateways store `PartsSent` on disk). If the source counter resets (rollover, PLC restart), send the new raw value, not a negative delta (Verified, OptiGate Modbus).
- **Negative = reject.** A negative delta is never a "correction". Do not use it to undo an over-count.
- **Identical timestamps can be dropped.** Do not send two entries for the same counter with the same time. Put rejects 1 s before good parts (Verified, DemoMachineWebJob comment).
- **Name must match the internal name** exactly. Case sensitivity is Unconfirmed: match the case. The MCP tool accepts the display name too; IoT Hub does not (Inferred).
- **Unknown names**: accepted by the hub with no error; whether the count is then lost or auto-created is Unconfirmed ([I1](../reference/open-questions.md)). Configure first, and verify each counter once after setup.
- **Decimals** are accepted. Use `.` as decimal separator. The portal's decimals/rounding settings decide display.
- **Cadence.** Aggregate and send every 5–60 s, only when something was counted. Never faster than 1 message / 5 s per device. Put all counters of a device in the same message.
- Whether a count is booked to the order running at the count's event time or to the one running when the message is processed is Unconfirmed ([O8](../reference/open-questions.md)). Send the order start (`BatchSetting`) **before** the counts of that order, with an earlier event time, so both readings give the same result. See [orders-and-batches.md](orders-and-batches.md).
- Counts show up in OptiCloud almost at once (Verified, field log).

## How to verify

- MCP `get_machine_status`: produced and rejected units of the current order.
- MCP `query_data` with source `partCounters` (call `describe_sources` first), grouped by hour.
- External API `GET /Report/ExternalExportUnitCounter?machineId=<MACHINE_ID>&startDate=...` (daily totals per counter).

See [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

## Sources

- `Optipeople.mqqt.tester/README.md`
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md`
- `OptiGateV2/main.go` (`UpdatePartsCounted`, `ReportActiveTime`), `OptiGateV2/opcua/detector.go` (`SendPendingParts`)
- `optigatev2.ultralight/README.md` (length measurement, multiple counters)
- `OptiGate/OptiGate/OptiGateMBus.py`
- `DemoMachineWebJob/DemoMachineWebJob/Machine.cs` (reject 1 s earlier)
- `optipeople.service` docs (platform verification)
- The OptiPeople swagger ([openapi/README.md](../../openapi/README.md)) (`Machine/AddPartCounter`, `UpdatePartCounter`, `DeletePartCounter`, `GetPartCounters`, `AddUnitManual`, `RejectPartCounter`, `EditProducedUnitCounter`)
- Optipeople MCP tool schema `send_part_counter`
