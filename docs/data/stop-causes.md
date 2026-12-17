# Stop causes

> How a connector gives stops a cause in OptiCloud: by sending a reason with the machine state, or by registering causes on stops afterwards.
> Last verified: 2026-12-17 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- There is **no separate stop-cause message**. Send the reason as the `MachineState` `value` when the machine stops (Verified); keep it to 80 characters (Verified for MCP, Inferred for IoT Hub).
- A reason text that matches no cause is **auto-created** as a new stop cause at the root of the machine's tree, and the stop is registered with it at once (Verified live 2026-12-17, IoT Hub; answer to S1). Matching is **case-insensitive**; the text is **not trimmed**. So send a fixed set of names, `Trim()` them and strip NUL bytes, and never put free text, alarm numbers or timestamps in `value`.
- Auto-created causes are unplanned (`isPlanned: false`). Create planned causes (breaks, planned maintenance) in the tree first, or fix them afterwards.
- Send the reason **in the stop message itself**. `Downtime` followed by the reason in a separate message left the stop pending (Verified failure pattern, 2026-12-17).
- Stop causes ("waste configuration") are a tree of folders and causes **per machine**. Read it with External API `GET /Machine/GetWasteConfigurations?machineId=` or main API `GET /api/Waste/GetWasteFoldersAndConfigurationsByMachineId/{machineId}`.
- To give a cause to stops after the fact: External API `POST /Waste/RegisterAllPendingWaste` (all pending stops, one cause), or main API `RegisterWasteItemByWasteRegisterForm` (one stop).
- To add a whole stop with explicit start/end: main API `POST /api/Waste/addCustomWasteEvent`.
- OptiCloud calls stops "waste" in the API.

## What it is in OptiCloud

Every stop period ("waste time event") can carry a stop cause ("waste configuration item"). Causes live in a tree per machine (folders and causes). Each cause has an id (`wasteConfigurationId`), a name, a category (for example Human), and flags such as `isPlanned` (planned stops do not hurt availability), `isRequireReason`, `isDefault`, `isDefaultSetupMode` (Verified). Machine-level rules can give stops a cause automatically (threshold rules by stop length, a default stop, setup-mode auto-close). A stop with no cause shows as "Ikke registreret" and counts in `stopsAwaitingReason` (Verified).

## Channels

| Goal | Channel | Endpoint / message | Timestamp |
|---|---|---|---|
| Stop **with** a reason, live | **IoT Hub** (recommended) | `MachineState`, `value` = reason text | client |
| Stop with a reason, by an agent | MCP | `send_machine_state` `state` = reason text | client, optional |
| Give all pending stops one cause | External API | `POST /Waste/RegisterAllPendingWaste` | n/a |
| Give one existing stop a cause | Main API (Bearer) | `POST /api/Waste/RegisterWasteItemByWasteRegisterForm` | n/a |
| Add a stop with start and end | Main API (Bearer) | `POST /api/Waste/addCustomWasteEvent` | explicit |
| Split, merge or re-label existing stops (for humans) | Main API (Bearer) | `PUT /api/Waste/SplitWaste`, `POST /api/Waste/mergeWasteEvent`, `PUT /api/Waste/UpdateRegistratedWaste` | edits existing stops |
| Configure the cause tree | Main API (Bearer) | `SaveMachineWasteConfigurationItem` etc. | n/a |

Recommendation: send the reason with the state over IoT Hub. Use `RegisterAllPendingWaste` when the reason becomes known later (for example from an MES).

## Payload / request

### 1. Reason with the machine state (IoT Hub)

```json
{
  "time": "2026-11-25T09:12:04.250Z",
  "inputType": "MachineState",
  "functions": [
    { "deviceId": "<DEVICE_ID>", "name": "state", "value": "Missing Material", "time": "2026-11-25T09:12:04.250Z" }
  ]
}
```

Full rules: [machine-states.md](machine-states.md).

### 2. Read the cause tree

External API ([external-api.md](../channels/external-api.md)):

```
GET https://dataexport.optipeople.dk/api/Machine/GetWasteConfigurations?machineId=<MACHINE_ID>
Authorization: Opti <OPTI_ACCESS_CODE>
```

Main API ([rest-api.md](../channels/rest-api.md)):

```
GET https://api.optipeople.dk/api/Waste/GetWasteFoldersAndConfigurationsByMachineId/<MACHINE_ID>
Authorization: Bearer <JWT>
```

Use the cause **names** for the IoT Hub reason text and the cause **ids** for the REST calls below.

### 3. Register all pending stops with one cause (External API)

```
POST https://dataexport.optipeople.dk/api/Waste/RegisterAllPendingWaste?machineId=<MACHINE_ID>&wasteConfigurationId=<WASTE_CONFIGURATION_ID>
Authorization: Opti <OPTI_ACCESS_CODE>
```

No body. HTTP 200 with an empty body on success; HTTP 500 with an error string on failure (Verified, External API reference #50). The access code must be granted this endpoint.

### 4. Register a cause on one stop (main API)

```json
POST https://api.optipeople.dk/api/Waste/RegisterWasteItemByWasteRegisterForm
Authorization: Bearer <JWT>

{
  "machineId": "<MACHINE_ID>",
  "wasteTimeEventId": "11111111-2222-3333-4444-555555555555",
  "machineWasteConfigurationItemsId": "<WASTE_CONFIGURATION_ID>",
  "reason": "Material from supplier late"
}
```

`connectionId` is optional (portal SignalR). How to find `wasteTimeEventId` for a stop from a connector is not documented. The portal reads it from `GET /api/waste/GetMachineStopsViaDashboard?machineId=<MACHINE_ID>&skip=0&take=20` (seen in use live 2026-12-17; undocumented, see [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md) and open question S6).

### 5. Add a stop with explicit times (main API)

```json
POST https://api.optipeople.dk/api/Waste/addCustomWasteEvent
Authorization: Bearer <JWT>

{
  "machineId": "<MACHINE_ID>",
  "startTime": "2026-11-25T09:12:04Z",
  "endTime": "2026-11-25T09:40:00Z",
  "wasteConfigurationId": "<WASTE_CONFIGURATION_ID>",
  "comment": "Imported from MES"
}
```

Used by the backoffice "add stop" feature (Verified). How it interacts with stops already built from device states is Unconfirmed. Do not combine it with live `MachineState` for the same machine and period.

### 6. Split, merge or re-label existing stops (main API, for humans)

These are the portal's stop-editing actions. Paths, methods and bodies are Verified in the swagger; what each does is Inferred from names and fields. They change stops that OptiCloud already built from `MachineState` messages, are not idempotent (Inferred), and are for people correcting stops, not for connectors.

| Method, path | Body | What it does |
|---|---|---|
| `PUT /api/Waste/SplitWaste` | `SplitWasteViewModel` `{ machineId, wasteTimeEventId, wasteConfigurationId, existingWasteInSeconds (int32), wasteTimeEventStart (int64), comment }` | Split one stop in two and give a cause to one part |
| `POST /api/Waste/mergeWasteEvent` | `MergeWasteEventViewModel` `{ machineId, sourceWasteTimeEventId, targetWasteTimeEventId }` | Merge two stops into one |
| `PUT /api/Waste/UpdateRegistratedWaste` | `EventIndividualDTO` `{ documentId, machineId, wasteTimeEventId, wasteConfigurationId, reason, wasteStartDate, wasteEndDate, ... }` | Change the cause or comment of a stop that already has one |

The same actions exist under `RealtimeDashboard/SplitWaste`, `RealtimeDashboard/mergeWasteEvent` and `OperatorPanelApp/UpdateRegistratedWaste` (Verified in the swagger). Finding the `wasteTimeEventId` of a stop is open question S6.

### 7. Configure the cause tree (main API, admin)

| Method, path | Body |
|---|---|
| `POST /api/Waste/SaveMachineWasteConfigurationItem` | `MachineWasteItemDTO` (below) |
| `PUT /api/Waste/UpdateMachineWasteConfigurationItem` | same |
| `POST /api/Waste/SaveMachineFolder` | same, `isFolder: true` |
| `POST /api/Waste/importConfig/{machineId}` | multipart CSV; export the format with `GET /api/Waste/ExportConfigCsv/{machineId}` |

`MachineWasteItemDTO` fields: `id, name, cssClass, machineId, parentId, sortOrder, isFolder, isPlanned, isManualRegister, wasteCategoryId, isRequireReason, nodrop, isExpanded, isDefault, isDefaultSetupMode, isHeartbeatDefault, backgroundImageRefId, tags[], color, children[]` (Verified, swagger). Usually OptiPeople or the customer sets the tree up in the portal; a connector rarely needs to write it.

## Rules & gotchas

- **Unknown texts are auto-created** (Verified live 2026-12-17, IoT Hub, test machine; answers S1). A `MachineState` `value` that matches no cause on the machine creates a new cause at the **root** of the machine's tree, in the same category as the default "Unknown" cause, with `isPlanned: false`, `isManualRegister: false`, `isDefault: false`, `sortOrder: 1`. The stop is registered with it at once (`isPending: false`, `reason` null): it does not wait for an operator, and the operator panel shows the cause in the red stop box.
- **Matching is case-insensitive** (Verified): `s1 test ...` reused the cause created by `S1 TEST ...`, and the stored spelling is shown.
- **Texts are not trimmed** (Verified): the same text with leading and trailing spaces created a second, separate cause.
- **Consequence: send a fixed set of names.** `Trim()` the text and strip NUL (`\0`) bytes from PLC string buffers before sending. Never send free text, alarm texts with numbers, counters or timestamps as `value`, or the tree fills with near-duplicate causes that someone must clean up by hand.
- **Planned stops must be set up first.** Auto-created causes are unplanned and not for manual registration, so a break sent as an unknown text counts against availability. Create such causes in the tree with `isPlanned: true` before the first message (or edit the auto-created one). Creating the causes you send up front is still the cleanest way to control folder, category and flags.
- Not tested yet: whether a text matches a cause inside a sub-folder (or creates a new root cause), texts over 80 characters, NUL bytes, MCP `send_machine_state`, and a new reason sent while the machine is already stopped (S5).
- **Send the reason in the stop message itself.** A device that sent `Downtime` and, 100 ms later, the reason text as a new `MachineState` message got a pending stop: the reason was not attached and no cause was created (Verified failure pattern, PLC test 2026-12-17). Whether this is the reason-while-stopped rule (S5) or the second message arriving too soon was not isolated.
- Max **80 characters** for a reason text (MCP tool limit; Verified for MCP, Inferred for IoT Hub).
- Stop causes are **per machine**. The same name on two machines has two different ids.
- `RegisterAllPendingWaste` registers **every** pending stop on the machine. Do not call it unless all of them really have that cause.
- REST stop writes are **not idempotent**. Calling `addCustomWasteEvent` twice adds two stops.
- Main API responses can be HTTP 200 with a non-empty `errors` array: treat that as failure.
- The External API endpoints need per-endpoint grants on the access code.

## How to verify

- MCP `get_machine_status`: stop reason and whether stops await a reason.
- External API `GET /DataExport/GetLatestStop?machineId=<MACHINE_ID>` → `r` is the cause id of the latest stop (null if none).
- Re-read the cause tree after a test to spot causes that were auto-created by a misspelled or untrimmed text.
- Portal endpoints seen in use (undocumented, main API): `GET /api/waste/GetMachineStopsViaDashboard?machineId=<MACHINE_ID>&skip=0&take=20` (recent stops with `wasteConfigurationName`, `isPending`, `wasteTimeEventId`) and `GET /api/machine/GetLastWasteReasonByMachineId?machineId=<MACHINE_ID>` (`Running` or the cause name). See [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).
- Portal: the machine's stop list / stop registration view.

See [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

## Sources

- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md`
- `DemoMachineWebJob/DemoMachineWebJob/appsettings.json` (`stopReasons`), `Machine.cs`
- `optipeople.vola/docs/api-doc.txt` (External API reference #10, #17, #50)
- The OptiPeople swagger ([openapi/README.md](../../openapi/README.md)) (`Waste/*`, `MachineWasteItemDTO`, `SplitWasteViewModel`, `MergeWasteEventViewModel`, `EventIndividualDTO`)
- `optipeople.backoffice` (add stop via `Waste/addCustomWasteEvent`)
- `Docs/Scripts/OptiPy/Data-Export-QA/query-results.json` (stop event fields)
- Optipeople MCP tool schema `send_machine_state`
- Live test on a test machine over IoT Hub, 2026-12-17 (S1: unknown reason texts, case, spaces; `Downtime` followed by a separate reason message; portal stop endpoints)
