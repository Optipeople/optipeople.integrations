# Telemetry

> How to send process values (temperatures, speeds, loads, energy readings) to OptiCloud telemetry parameters.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- IoT Hub message `inputType: "Telemetry"`, `name` = parameter identifier, `value` = the value as a string, `type` = `"1"` integer or `"2"` decimal. (Verified) Use **lowercase** identifiers (Inferred, one field log).
- Text values: the wire code is `"3"` per the official schema but `"0"` per the portal and two senders. **Unconfirmed**; ask OptiPeople, and prefer numeric telemetry.
- The parameter **must exist** in the machine's telemetry configuration. Unknown names are accepted by the hub and **dropped without an error**. (Inferred, one field log)
- Batch many tags into one message; never more than 1 message / 5 s per device.
- Data appears in OptiCloud **5–7 minutes** after sending in one project. Do not conclude failure sooner. (Inferred, one field log)
- There is **no REST write** for telemetry values. IoT Hub is the only path.

## What it is in OptiCloud

Telemetry parameters are defined per machine in a versioned telemetry configuration. Each parameter has an `identifier` (what devices send), `friendlyName`, `valueType` (a string: `"0"` Text, `"1"` Integer, `"2"` Decimal), units, `displayOnOp` (show on operator panel), and optional derived parameters (`formula`, `baseParameter`) (Verified). Values are stored in a time-series store (Azure Data Explorer) and used for charts, task triggers on thresholds, and exports. Telemetry endpoints on the External API need the account feature "Telemetry" (Verified).

## Channels

| Channel | Use |
|---|---|
| **IoT Hub `Telemetry`** ([iot-hub.md](../channels/iot-hub.md)) | The only way to send values. |
| Main API (Bearer) | Configure parameters only (below). |
| MCP | No telemetry write tool. |

## Payload

```json
{
  "time": "2026-11-25T08:30:00.000Z",
  "inputType": "Telemetry",
  "functions": [
    { "deviceId": "<DEVICE_ID>", "name": "spindletemp", "value": "41.7", "type": "2", "time": "2026-11-25T08:30:00.000Z" },
    { "deviceId": "<DEVICE_ID>", "name": "motorload", "value": "63", "type": "1", "time": "2026-11-25T08:30:00.000Z" }
  ]
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `functions[].deviceId` | string | yes | Machine's device id (child id behind a proxy). |
| `functions[].name` | string | yes | Parameter identifier, lowercase, must exist in the telemetry configuration. |
| `functions[].value` | string | yes | Already scaled to the configured unit. `.` as decimal separator. No unit in the message. |
| `functions[].type` | string | yes | `"1"` integer, `"2"` decimal. Text: see below. |
| `functions[].time` | string, ISO 8601 | yes | Sample time. |

Schema: [telemetry.schema.json](../../schemas/iot-hub/telemetry.schema.json).

### Type codes

| Code | Meaning | Source | Confidence |
|---|---|---|---|
| `"1"` | Integer | tester, MQTT schema blog, OptiGateV2 | Verified |
| `"2"` | Decimal (default everywhere) | all senders | Verified |
| `"3"` | Text | official tester and MQTT schema blog; OPCGate default | Unconfirmed |
| `"0"` | Text | portal `valueType` 0 = Text; OptiGateV2 OPC-UA (`string` → `0`); demo simulator (KILN2) | Unconfirmed |

Both `0` and `3` have been sent for text, and it is not known which the backend honours (maybe both). Until confirmed, send text with `"3"` as the official schema says, and verify on one machine.

### Configuration endpoints (main API, Bearer)

```json
POST https://api.optipeople.dk/api/Machine/CreateTelemetryConfiguration
{
  "versionNumber": 1,
  "machineId": "<MACHINE_ID>",
  "parameters": [
    { "identifier": "spindletemp", "friendlyName": "Spindle temperature", "isDerived": false,
      "unitOfMeasurementLong": "degrees Celsius", "unitOfMeasurementShort": "°C",
      "valueType": "2", "displayOnOp": false, "formula": null, "baseParameter": null }
  ]
}
```

- Update: `POST /api/Machine/UpdateTelemetryConfiguration` (same `TelemetrySettingsDataViewModel`).
- Read: `GET /api/Machine/GetTelemetryConfiguration?machineId=<MACHINE_ID>`.

Normally OptiPeople or the customer sets parameters up in the portal. A connector should read the configuration and refuse to send names that are not in it.

## Rules & gotchas

- **Lowercase identifiers.** The new platform requires them; the old portal silently fails to save uppercase ones (Inferred, one field log: a customer OPC-UA project log).
- **Must exist first.** Unknown names are dropped without any error (Inferred, one field log). Whether `name` matching is case-insensitive is Unconfirmed: send exactly the configured identifier.
- **Latency 5–7 min** from send to visible was seen in one project (Inferred, one field log; T3). Wait before debugging.
- **Batch.** Put all tags sampled at one moment in one message. OptiGateV2's Modbus mode sends one message per register every 60 s; its own comments call that bad practice (Verified).
- **Scale before sending.** There is no scale or unit field on the wire.
- **Sample rate.** 30–60 s is typical. Send on meaningful change if values are mostly flat.
- No REST, External API or MCP path writes telemetry values (Verified for the swagger copies examined).

## How to verify

- External API `GET /DataExport/GetTelemetryData?machineId=<MACHINE_ID>&parameter=<friendly name>&from=...&to=...` (needs the Telemetry feature and an endpoint grant).
- Main API `GET /api/Machine/GetTelemetryData?machineId=&parameter=&from=&to=`.
- MCP `query_data` with a telemetry source, if `describe_sources` lists one for the account.
- Portal: machine → telemetry chart.

See [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

## Sources

- `Optipeople.mqqt.tester/README.md`
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md`
- `OptiGateV2/opcua/detector.go` (`telemetryTypeCode`), `OptiGateV2` Modbus mode
- `OPCGate/IoTHubClient.py` (`construct_telemetry_message`)
- `DemoMachineWebJob/DemoMachineWebJob/Machine.cs`
- An OptiCore project log of a customer OPC-UA connection (lowercase names, 5–7 min latency)
- Domain notes in a customer project repo (kiln drying; ADX lag)
- The OptiPeople swagger ([openapi/README.md](../../openapi/README.md)) (`Machine/CreateTelemetryConfiguration`, `TelemetrySettingsDataViewModel`)
- `optipeople.vola/docs/api-doc.txt` (External API #22 `GetTelemetryData`)
