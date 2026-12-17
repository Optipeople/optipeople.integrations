# Machine states

> How to tell OptiCloud when a machine runs, stops, or stops for a known reason.
> Last verified: 2026-12-17 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- Send an IoT Hub message with `inputType: "MachineState"`, `name: "state"`, `value: "Runtime"` (running) or `"Downtime"` (stopped). (Verified)
- To stop **with a reason**, send the reason text as `value` instead of `Downtime` (Verified), max 80 characters: Verified for MCP, Inferred for IoT Hub. The text is matched case-insensitively to the machine's stop causes; an unknown text is **auto-created** as a new cause and the stop is registered with it, and the text is not trimmed (Verified live 2026-12-17, IoT Hub). Send a fixed, trimmed set of names; see [stop-causes.md](stop-causes.md).
- Send **on change only**, with the event time in `functions[].time` (UTC, ms, `Z`). (Verified)
- `Stopped` and `Offline` are also accepted values; their exact effect on OEE is Unconfirmed. Prefer `Runtime` / `Downtime` / reason text.
- Low-volume alternative: MCP tool `send_machine_state` (timestamped). REST `UpdateStateMachineManual` uses **server time** only.
- Verify with MCP `get_machine_status` or the portal's real-time dashboard.

## What it is in OptiCloud

The machine state is the base of availability and OEE. OptiCloud builds running periods and stop periods ("waste time events") from the state messages. A stop without a cause shows as "Ikke registreret" (not registered) and waits for an operator or a rule to give it a cause (Verified). Shifts with dynamic start/stop also start and end on machine activity (Verified).

## Channels

| Channel | Timestamp | Recommended for |
|---|---|---|
| **IoT Hub `MachineState`** ([iot-hub.md](../channels/iot-hub.md)) | client event time | **All connectors.** The path every production device uses. |
| MCP `send_machine_state` ([mcp.md](../channels/mcp.md)) | optional client time, ISO 8601 with offset, not in the future | An AI agent registering a few changes by hand. Acts as an OAuth user. |
| REST `PUT /api/Machine/UpdateStateMachineManual?machineId=<MACHINE_ID>&machineStart=true\|false` ([rest-api.md](../channels/rest-api.md)) | **server time** | Manual start/stop buttons only. Not for connectors. |

Recommendation: IoT Hub.

## Payload

```json
{
  "time": "2026-11-25T08:30:00.000Z",
  "inputType": "MachineState",
  "functions": [
    { "deviceId": "<DEVICE_ID>", "name": "state", "value": "Runtime", "time": "2026-11-25T08:30:00.000Z" }
  ]
}
```

Stop with a reason:

```json
{
  "time": "2026-11-25T09:12:04.250Z",
  "inputType": "MachineState",
  "functions": [
    { "deviceId": "<DEVICE_ID>", "name": "state", "value": "Missing Material", "time": "2026-11-25T09:12:04.250Z" }
  ]
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `functions[].deviceId` | string | yes | Machine's device id (child id behind a proxy). |
| `functions[].name` | string | yes | Always `state`. |
| `functions[].value` | string | yes | See values table. |
| `functions[].time` | string, ISO 8601 | yes | When the state changed. May be back-dated. |

Schema: [machine-state.schema.json](../../schemas/iot-hub/machine-state.schema.json).

### Values

| `value` | Meaning | Confidence |
|---|---|---|
| `Runtime` | Machine is running / producing. | Verified |
| `Downtime` | Machine stopped, reason not known. Becomes an unregistered stop. | Verified |
| `Stopped` | Accepted (official tester offers it). Difference to `Downtime` (planned? excluded from OEE?) | Unconfirmed |
| `Offline` | Accepted (official tester offers it). Meaning in OEE | Unconfirmed |
| any other text, max 80 chars (Inferred for IoT Hub) | Stopped **with this stop reason** ("automatic stop reason"). Example values used in production demos: `Coolant Stop`, `E7001: Overheat alarm`, `Setup - New Order/Item`, `Missing Material`, `Breaktime`. | Verified live 2026-12-17 (IoT Hub): stops with this cause at once (not pending); matched case-insensitively to existing causes; an unknown text is auto-created as a new root cause; not trimmed. See [stop-causes.md](stop-causes.md) |

Real Omron PLCs send only `Runtime` and `Downtime` and let operators or rules set the cause (Verified).

### MCP alternative

```json
{ "machine": "<MACHINE_ID or name>", "state": "stopped", "timestamp": "2026-11-25T09:12:04+01:00" }
```

`state` is `running`, `stopped`, or a stop reason (max 80 characters). The event is recorded with source `McpTool`. The tool returns `status: processed` or `ignored` (Verified, tool schema). Each call is one event; there is no batching.

### Other REST writes (for humans; server time)

These exist in the main API (paths, methods and bodies Verified in the swagger). None takes an event time, so each one is stamped with **server time** (Verified for `UpdateStateMachineManual`; Inferred for the rest, because the body has no time field). They are for people pressing buttons or typing notes, not for connectors.

| Method, path | Body / query | What it does |
|---|---|---|
| `PUT /api/Machine/UpdateStateMachineManual?machineId=<MACHINE_ID>&machineStart=true\|false` | query only | Manual start/stop from the portal. For humans; server time. |
| `PUT /api/OperatorPanelApp/UpdateStateMachineManual?machineId=<MACHINE_ID>&machineStart=true\|false` | query only | The operator-panel variant of the same button (Inferred: same effect). For humans; server time. |
| `PUT /api/Machine/AddManualLog` | `{ "machineId": "<MACHINE_ID>", "message": "Changed blade" }` | Adds a free-text manual log entry (operator note) to the machine. For humans; server time (Inferred). The operator panel uses `POST /api/OperatorPanelApp/AddManualLog` with the same body. Not idempotent (Inferred). |

Read manual logs back with External API #8 `GET /Machine/ExternalGetManualLogs?from=<yyyy-MM-dd>&machineId=<MACHINE_ID>&to=<yyyy-MM-dd>` (`machineId` and `to` optional; Verified, External API reference) or main API `GET /api/Machine/GetManualLogs?machineIds=<MACHINE_ID>`.

## Rules & gotchas

- **Send on change only.** Keep the last sent state and skip repeats. Gateways keep `runtimeSent`/`downtimeSent` flags (Verified).
- **Debounce.** If you derive the state from a raw signal, wait the machine's stop timer before sending `Downtime` (portal: Machine → IO Output → MachineState → Downtime "Activate after (ms)"; delivered via the device twin, see [iot-hub.md](../channels/iot-hub.md#10-device-twin-the-stop-timer)). Back-date the `Downtime` event time to when the signal was actually lost (OptiGateV2 does "signal lost + 2 s") (Verified).
- **Reason changes during a stop.** Sending a new reason text while already stopped: whether it re-labels the current stop or starts a new one is Unconfirmed (S5). Send the reason with the first stop message when you know it.
- **Don't send `Downtime` and then the reason in a separate message.** A device that sent `Downtime` and, 100 ms later, the reason text as a new `MachineState` got a pending stop: the reason was not attached and no cause was created (Verified failure pattern, PLC test 2026-12-17). Put the reason in `value` of the stop message itself; if the PLC learns it later, wait for it (within the stop timer) before sending the stop.
- **Reason texts become stop causes.** Unknown texts are auto-created, matched case-insensitively and not trimmed (Verified live 2026-12-17). `Trim()` the text, strip NUL bytes, and never send alarm texts with numbers or timestamps, or the stop-cause tree fills with duplicates.
- **80 characters** max for a reason (Verified for MCP, Inferred for IoT Hub). Truncate longer texts. Keep reason texts stable (same spelling every time).
- One state per message is normal. Several state changes for the same machine can go in one `functions[]` with distinct times, but keep them in time order (Inferred).
- Rate limit 1 message / 5 s per device still applies. State changes faster than that must be queued.
- After a restart, send the current state once so OptiCloud is in sync.

## How to verify

- MCP `get_machine_status` → `state`, stop reason, `since`, and whether stops await a reason.
- Portal real-time dashboard for the machine.
- External API `GET /DataExport/GetLatestStop?machineId=<MACHINE_ID>` → `{s, e, r}` = start, end, stop-cause id of the latest stop.

Details: [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

## Sources

- `Optipeople.mqqt.tester/README.md` (payload format, values)
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md`
- `DemoMachineWebJob/DemoMachineWebJob/Machine.cs`, `appsettings.json` (`stopReasons`)
- `OptiGateV2/iomode/messages.go`, `OptiGateV2/main.go`
- `optipeople.core/src/lib/devices/stop-time.ts`, `stop-time.test.ts`
- `optipeople.service` docs (automated service checks)
- Optipeople MCP tool schema `send_machine_state`
- Live test on a test machine over IoT Hub, 2026-12-17 (S1: unknown reason texts, case, spaces; `Downtime` followed by a separate reason message; portal stop endpoints)
- The OptiPeople swagger ([openapi/README.md](../../openapi/README.md)) (`Machine/UpdateStateMachineManual`, `OperatorPanelApp/UpdateStateMachineManual`, `Machine/AddManualLog`, `AddManualLogViewModel`, `Machine/GetManualLogs`)
- External API reference #8 (`Machine/ExternalGetManualLogs`)
