# Machines, devices and their configuration

> How machines and IoT devices are provisioned in OptiCloud, which endpoints create and configure them, and what must exist before a connector sends any data.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- A **machine** is what OEE, orders, stops and counts belong to. A **device** is an Azure IoT Hub identity. A machine shows device data only when a device is **paired** with it.
- Provisioning is admin work and **usually done by OptiPeople** (OptiCore onboarding). A connector normally only **reads** machines and configuration.
- Order of work: IoT Hub device identity (OptiPeople) → platform device (`Device/CreateDevice`) → machine (`Machine/GenerateMachineKey` + `Machine/Create`) → pair (`Device/UpdateDevice`) → part counters, telemetry parameters, stop causes, IO configuration.
- Before you send: the machine exists, the device is paired, counter **internal names** and telemetry **identifiers** are configured exactly as you will send them, and stop causes exist.
- IoT Hub accepts any name and reports nothing back. Unknown telemetry identifiers are dropped (Inferred, one field log); what happens to unknown counter names is Unconfirmed ([I1](../reference/open-questions.md)). Configure first, then send.
- Several `Update*` endpoints are **full replace**. Read, change, send everything back.

## What it is in OptiCloud

Hierarchy: **Account → Factory → Machine →** (shifts, part counters, telemetry parameters, stop causes). See [glossary.md](../reference/glossary.md).

| Thing | Key fields | Notes |
|---|---|---|
| Factory | `id`, `name`, `accountId`, time zone, country | orders are per factory; shift identifiers are per factory |
| Machine | `id` (GUID), `name`, `factoryId`, `accountId`, `validationCode`, `expectedSpeed`, `target`, `productionYear`, dynamic start/stop, setup mode, stop rules, `deviceId`/`asscociatedDeviceId` (sic) | `MachineViewModel` has ~50 fields (Verified by spec) |
| Device (platform row) | `id` (GUID), `deviceID`, `ioTHubId`, `location`, `timeZone` (platform time-zone GUID), `heartbeatInterval`, `cloudRefreshInterval` (ms), `factoryId`, `machineID`, `proxyDeviceId` | mirrors an IoT Hub identity (Verified) |
| Proxy / child device | device ids like `<DEVICE_ID>-0` … `-6` | one gateway connection reports for several machines by putting the child id in each message; the child's platform row points to the master via `proxyDeviceId` (Verified: production log and OptiCore). Whether a child also needs its own IoT Hub identity is Unconfirmed ([I6](../reference/open-questions.md)). See [iot-hub.md](../channels/iot-hub.md) §8 |
| Part counter | `friendlyName`, `internalName`, `unitOfMeasurement`, `counterDecimals` (0–6), `counterRoundingMethod` | devices send the **internal name** (Verified). See [counters.md](counters.md) |
| Telemetry parameter | `identifier`, `friendlyName`, `valueType` (`"0"` Text, `"1"` Integer, `"2"` Decimal), units, `displayOnOp`, `isDerived`, `formula`, `baseParameter` | versioned per machine. **Use lowercase identifiers** (Inferred, one field log). See [telemetry.md](telemetry.md) |
| Stop causes | tree of folders and causes per machine (`MachineWasteConfigurationItems`) | See [stop-causes.md](stop-causes.md) |
| IO configuration | per machine: inputs/outputs incl. MachineState debounce ("Activate after (ms)") | raw JSON object (Verified) |

Device id series seen: `OM0xxxx` (Omron PLC boxes), `OG0xxxx` (OptiGate), `RP0xxxx` (RevPi), plus demo ids (Verified). Device ids are 1–15 characters (Verified).

## Who provisions, and which channel

| Step | Who | Channel |
|---|---|---|
| Create the IoT Hub device identity and its key | OptiPeople only (hub policy) | Azure IoT Hub registry, via OptiCore onboarding |
| Register the device in the platform, create factory/machine, pair, configure | OptiPeople, or a customer **account administrator** | [Main REST API](../channels/rest-api.md) or the portal |
| Read machines, counters, telemetry config, stop causes | the connector's service user | Main REST API or [External API](../channels/external-api.md) |

Recommendation: let OptiPeople provision. A connector should **not** create machines or devices. It should read the configuration at start-up, check it matches its own mapping, and stop with a clear error if not. The exact permission needed for the create endpoints is Unconfirmed; OptiCore onboarding runs them with an OptiPeople technician's own portal login (Verified).

## Endpoints (main API, Bearer)

### Create and pair

| Method, path | Body | Notes |
|---|---|---|
| `POST /api/Factory/Create?accountId=` | `FactoryUpdateViewModel` `{ name, accountId, timeZoneId, timezone:{id,name}, country:{id,name}, ... }` | |
| `GET /api/Machine/GenerateMachineKey` | — | `data` = a fresh machine key (string). Required by `Machine/Create` |
| `POST /api/Machine/Create` | `MachineViewModel` | refused without `productionYear` or `validationCode` (Verified). `data` = new id |
| `PUT /api/Machine/Update` | `MachineViewModel` | full replace (Inferred). Read `GET /api/Machine/Get/{id}` first |
| `POST /api/Device/CreateDevice` | `CreateDeviceDTO` | registers a device **that already exists in IoT Hub**. Answers `data.id = null`; find the id afterwards in `GET /api/Device/GetUnpairDevices` or `GetAllDevice?keyword=` by `ioTHubId` (Verified: live test on staging 2026-10-06, recorded in `optipeople.core/src/lib/onboarding/platform.ts`) |
| `POST /api/Device/UpdateDevice/{deviceId}` | object | pair with `{ id, factoryId?, machineID? }`. To change other settings, send the **whole** `GET /api/Device/GetDeviceSettings/{deviceId}` answer with only your fields changed: omitted fields may be reset (Verified) |
| `DELETE /api/Device/DeleteDevice?deviceId=` | — | platform row only; the IoT Hub identity stays |

Example: create a machine.

```http
GET  /api/Machine/GenerateMachineKey            → { "data": "<MACHINE_KEY>", "errors": [], "meta": {} }

POST /api/Machine/Create
{ "name": "Saw 2", "accountId": "22222222-3333-4444-5555-666666666666",
  "factoryId": "33333333-4444-5555-6666-777777777777",
  "validationCode": "<MACHINE_KEY>", "productionYear": 2000, "target": 50 }
```

Example: register and pair a device.

```http
POST /api/Device/CreateDevice
{ "deviceID": "<DEVICE_ID>", "ioTHubId": "<DEVICE_ID>", "location": "Hall 1",
  "timeZone": "<PLATFORM_TIMEZONE_ID>", "heartbeatInterval": 60000, "cloudRefreshInterval": 60000,
  "factoryId": "33333333-4444-5555-6666-777777777777", "machineID": "11111111-2222-3333-4444-555555555555" }
```

`CreateDeviceDTO` fields:

| Field | Type | Required | Notes |
|---|---|---|---|
| `deviceID` | string | yes | 1–15 chars; same as the IoT Hub device id |
| `ioTHubId` | string | yes | the IoT Hub device id |
| `location` | string | no | free text |
| `timeZone` | string | yes in practice | the platform's own time-zone **GUID** (from `GET /api/TimeZone/GetByCountry?country=`), not an IANA name (Verified) |
| `heartbeatInterval`, `cloudRefreshInterval` | int (ms) | yes | onboarding uses 60000 |
| `factoryId`, `machineID` | GUID | no | pair at once; else pair later with `UpdateDevice` |
| `proxyDeviceId` | string | no | for child devices |

Lookups for these forms: `GET /api/Country/GetAllCountry`, `GET /api/TimeZone/GetByCountry?country=`, `GET /api/Manufacturer/GetAll`, `GET /api/Entity/GetEntityTypes?page=1&pageSize=200`.

### Part counter definitions

| Method, path | Body |
|---|---|
| `GET /api/Machine/GetPartCounters/{machineId}` | — |
| `POST /api/Machine/AddPartCounter/{machineId}` | `{ "friendlyName": "Good parts", "internalName": "Counter", "unitOfMeasurement": "pcs", "formattingSettings": { "counterDecimals": 0, "counterRoundingMethod": 0 } }` |
| `PUT /api/Machine/UpdatePartCounter/{machineId}` | `{ currentInternalName, newFriendlyName, newInternalName, formattingSettings, unitOfMeasurement }` |
| `DELETE /api/Machine/DeletePartCounter/{machineId}/{internalName}` | — |

`counterRoundingMethod` is an int enum; the portal shows Round, Floor, Ceil (order Unconfirmed).

### Telemetry configuration

| Method, path | Body |
|---|---|
| `GET /api/Machine/GetTelemetryConfiguration?machineId=` | current version |
| `POST /api/Machine/CreateTelemetryConfiguration` | `TelemetrySettingsDataViewModel` |
| `POST /api/Machine/UpdateTelemetryConfiguration` | same |

```json
{ "versionNumber": 1, "machineId": "11111111-2222-3333-4444-555555555555",
  "parameters": [ { "identifier": "spindlespeed", "friendlyName": "Spindle speed", "isDerived": false,
                    "unitOfMeasurementLong": "revolutions per minute", "unitOfMeasurementShort": "rpm",
                    "valueType": "2", "displayOnOp": false, "formula": null, "baseParameter": null } ] }
```

Whether `Update` replaces the parameter list or creates a new version is Unconfirmed; send the full list.

### IO configuration

| Method, path | Body |
|---|---|
| `GET /api/Machine/GetIOConfiguration/{id}` | — |
| `PUT /api/Machine/UpdateIOConfiguration/{machineId}` | the whole object from `GetIOConfiguration`, changed |

Holds the MachineState debounce ("Activate after (ms)"). Gateways sync it every 5 minutes (Verified, field log). Do not edit unless you know why.

### Stop causes

See [stop-causes.md](stop-causes.md): `Waste/SaveMachineWasteConfigurationItem`, `Waste/SaveMachineFolder`, `Waste/importConfig/{machineId}`; read `Waste/GetWasteFoldersAndConfigurationsByMachineId/{machineId}`.

## What a connector must have before sending

| Check | How | Fails how if missing |
|---|---|---|
| Machine exists, and you have its GUID | `GET /api/Machine/GetMachinesForAccountLight?accountId=` | 4xx / `errors[]` on REST writes |
| Device paired with the machine (IoT path) | `GET /api/Device/GetById?deviceId=` → `machineID`; or `GET /api/Machine/Get/{id}` → device | messages arrive in IoT Hub but show nowhere |
| You hold the device's key or SAS token (IoT path) | from OptiPeople | connection refused |
| Counter internal names match what you send | `GET /api/Machine/GetPartCounters/{machineId}` | no error; counts likely lost (Unconfirmed, I1) |
| Telemetry identifiers configured, lowercase | `GET /api/Machine/GetTelemetryConfiguration?machineId=` | no error; values dropped (Inferred, one field log) |
| Stop causes configured, with the names you send | `GET /api/Waste/GetWasteFoldersAndConfigurationsByMachineId/{machineId}` | an unknown text is auto-created as a new, unplanned root cause (Verified 2026-12-17, S1) |
| Shifts planned | `GET /api/MachineShift/ExternalGetMachineShiftByMachineId?machineId=` | data lands in overtime; OEE looks wrong |
| Order custom fields configured (if you use `send_order` fields) | portal | refused |

Put these checks in your connector's start-up. See [connector-checklist.md](../guides/connector-checklist.md).

## Rules & gotchas

1. Do not create devices or machines from a connector. Ask OptiPeople.
2. `CreateDevice` does not create the IoT Hub identity and returns no id.
3. `UpdateDevice` and `UpdateIOConfiguration` are whole-object saves.
4. Telemetry identifiers must be lowercase; the old portal fails to save uppercase silently (Inferred, one field log).
5. Device `timeZone` is a platform GUID, not `Europe/Copenhagen`.
6. Device rate limit: at most 1 message per 5 s per device, or OptiPeople may throttle or deactivate it (Verified, MQTT docs). See [iot-hub.md](../channels/iot-hub.md).
7. A device that is gone answers with an error in the envelope, not a 404 (Verified).
8. `GET /api/Machine/GenerateMachineKey` makes a new key each call; only call it when creating a machine.

## How to verify

- `GET /api/Machine/Get/{id}` shows `factoryId` and the paired device.
- `GET /api/Device/GetAllDevice?keyword=<DEVICE_ID>` shows pairing and last activity.
- External API `GET /DataExport/GetHeartbeats` proves the device talks.
- MCP `get_machine` shows counters and telemetry parameters.

## Sources

- `optipeople.core/src/lib/onboarding/platform.ts`, `optipeople.core/src/lib/onboarding/steps/platform-device.ts`
- `optipeople.core/docs/superpowers/specs/2026-10-06-onboarding-design.md`
- The OptiPeople swagger ([openapi/README.md](../../openapi/README.md)) (`CreateDeviceDTO`, `MachineViewModel`, `AddCounterRequest`, `UpdateCounterRequest`, `TelemetrySettingsDataViewModel`, `PartCounterFormattingSettings`)
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md`
- An OptiCore project log of a customer OPC-UA connection (2026-11-20, unconfirmed)
- API notes in a customer project repo (kiln drying)
- A customer project repo (scan-station integration): station app `OptiCloudClient.cs` (machine reads)
