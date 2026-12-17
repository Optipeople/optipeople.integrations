---
name: opti-integration
description: Build, review or debug integrations that send data into OptiPeople's OptiCloud platform (platform.optipeople.dk / api.optipeople.dk) — IoT Hub device messages (MachineState, PartCounter, Telemetry, BatchSetting, Heartbeat), the main REST API, the External API (dataexport, Opti access code) and the MCP server. Covers connectors from PLCs, gateways, OPC-UA, ERP/MES, scanners, spreadsheets and simulators, plus provisioning a machine so its data shows (devices, part counters, telemetry parameters, stop causes, shifts) and verifying end to end. Use it whenever someone at OptiPeople builds or fixes anything that writes to OptiCloud, even if they only say "send data to the platform", "IoT Hub-besked", "connector", "integration til en kunde", "dashboardet viser Not in Shift", "OEE er 0", "data kommer ikke frem", or ask about message formats, SAS tokens, device ids, ERP order import or master-data lists.
---

# OptiCloud integrations

OptiPeople's integration knowledge lives in the repo **`Optipeople/optipeople.integrations`**. This skill carries a snapshot of it in `references/` and adds the workflow and the field lessons on top. The repo is the source of truth: when you have it (or can clone it with `gh repo clone Optipeople/optipeople.integrations`), `git pull` and read it there; use `references/` only when you can't. Answer in the user's language; the docs are in English.

Every claim in the docs carries a confidence tag: **Verified**, **Inferred** or **Unconfirmed**. Build on Verified. Tell the user when you rely on Inferred. Test Unconfirmed on a test machine first (open questions: `references/docs/reference/open-questions.md`).

## Read before you write code

1. `references/AGENTS.md` – the ten rules (secrets, event time, configure names first, check `errors`, idempotency, rate limit, no guessed endpoints, production changes customers' OEE).
2. `references/docs/overview.md` – data model, the four channels, the decision matrix.
3. The data docs you need (`references/docs/data/`) and the channel docs (`references/docs/channels/`).
4. `references/docs/guides/gotchas.md` – 59 known sharp edges. Skim all; read the sections you touch.
5. `references/docs/guides/connector-checklist.md` and `verify-and-troubleshoot.md`.
6. Working code: `references/examples/` (Python IoT Hub sender with rate limiter and outbox; TypeScript client). JSON Schemas: `references/schemas/iot-hub/`. Validate every device message against them.

Don't skip the reading for "small" changes: most failures we have seen came from one wrong field (`name: ""` instead of `"state"`, `runtime` instead of `Runtime`) or from a configuration step nobody knew was needed.

## Pick the channel

| Data | Use | Not |
|---|---|---|
| Machine state, stop reason, part counts, telemetry, order start on a machine | **IoT Hub** device messages with event time | REST "manual" endpoints (server time, not idempotent) |
| A few writes by an AI agent | MCP `send_*` tools | — |
| Master data, ERP headers, items, scans | Lists (MasterData) via REST / External `ExternalCreateOrUpdateRow` | `ItemScan` |
| Orders onto a machine "now" | IoT `BatchSetting`, or External `SetMachinePartInformation` | replaying `SetOrderToMachine` |
| Reads for verification | MCP `get_machine_status`, `get_shift_schedule`, `get_machines`; External `DataExport/*` | guessing |

Details and alternatives: the decision matrix in `references/docs/overview.md`. OEE needs IoT state **and** counters; REST orders alone give no OEE.

## Device message cheat sheet (IoT Hub)

One envelope per message, one `inputType` per message, every `value` a **string**, times UTC ISO 8601 with `Z` and milliseconds, never in the future. At most **one message per 5 s per device** – batch several values into `functions[]`. Topic/HTTPS details, SAS tokens and transports: `references/docs/channels/iot-hub.md`.

```json
{"time":"2026-11-25T08:30:00.000Z","inputType":"MachineState",
 "functions":[{"deviceId":"<DEVICE_ID>","name":"state","value":"Runtime","time":"2026-11-25T08:30:00.000Z"}]}
```

| inputType | name | value |
|---|---|---|
| `MachineState` | `"state"` | `Runtime`, `Downtime`, or a stop-cause name (≤ 80 chars) in the stop message itself. Unknown names are auto-created as causes (case-insensitive, not trimmed), so send a fixed, trimmed set. Send on change only, and once after a restart. |
| `PartCounter` | the counter's **internal name** | delta since last message; negative = rejects, sent 1 s before the good count |
| `Telemetry` | configured **lowercase** identifier | the reading, plus `"type":"2"` (decimal) or `"1"` (integer) |
| `BatchSetting` | the order number (never empty) | `"startBatch"`; optional `e` (expected speed/h), `totalAmountToProduce`, `customFields:[{n,v}]` |
| `Heartbeat` | `""` | `"0"`; at start-up and every 10 min |

Counters are deltas: keep a persisted outbox and resend the *same* message (same timestamps) after an ambiguous failure, never a re-built one, or the platform counts twice.

## Workflow

### 1. Gather
What data, from which system, for which account/factory/machines, how often, and who is the customer contact. Credentials come from **OptiPeople**, never the customer: device id + key (or SAS token), a service-account user for REST, an External API access code with the right endpoint grants. Secrets go in a secret store or environment variables – never in code, git, logs or chat.

### 2. Make sure the platform side is configured *before* the first message
OptiCloud matches device data **by name** and reports nothing back when a name is unknown. Check (and if you are the one provisioning, create) per machine – endpoints in `references/docs/data/machines.md`:

- **Device** exists in IoT Hub *and* as a platform device paired to the machine, with `ioTHubId` = the device id, `proxyDeviceId` only for child devices, `timeZone` = the platform's time-zone **GUID**, intervals 60000 ms. `UpdateDevice` is a whole-object save: send the full `GetDeviceSettings` answer back with only your fields changed.
- **Part counter** with the exact internal name you will send (`Machine/AddPartCounter`). Creating a machine with a "performance friendly name" does **not** create it.
- **Telemetry parameters** with lowercase identifiers (`Machine/CreateTelemetryConfiguration`). Unknown identifiers are dropped.
- **Stop causes** with the exact texts you will send. An unknown text is auto-created as an unplanned cause at the root of the tree (Verified 2026-12-17), so this is not strictly required, but create planned causes (breaks) and the folder/category you want first, and never send free or varying text.
- **Shifts** planned for the time data arrives (see the shift lessons below – this is the one that bit us hardest).

Put these checks in the connector's start-up and stop with a clear error if one is missing.

### 3. Build the sender
Start from `references/examples/python/iot_hub_sender.py` (rate limiter, FIFO outbox, merging of same-type entries) or port it. Validate payloads against the schemas. Log every payload you send on your side – OptiCloud keeps no raw device messages.

### 4. Verify end to end
A hub acknowledgement (PUBACK / HTTP 204) only means the hub stored it. Verify in OptiCloud:
- MCP `get_machine_status` (the OptiPeople MCP connector, "Opti demo"/production): `state`, `since`, current shift, OEE, last heartbeat. If `since` does not move when you send a state, the platform is not applying your messages.
- Backoffice → machine → **Individual Events**: every processed event with its shift name. "Overtid" means no planned shift covered it.
- `references/docs/guides/verify-and-troubleshoot.md` for the full list. Telemetry can take 5–7 min to appear.

### 5. Hand over and keep the docs right
Follow the handover list in `connector-checklist.md`. If you learned something the docs don't say, or found them wrong, open a PR to `optipeople.integrations`: change the doc, its confidence tag and its source, and keep "Last verified" honest. That is how the next person avoids your afternoon.

## Field lessons (2026-12-08, demo account "Opticloud Demo Simulation", one project)

These came from building a full simulated customer end to end. They are **Verified live** unless marked; most are not in the docs yet – add them when you confirm them again.

- **Create shifts before the shift starts.** The platform opens a shift document with a scheduled job at shift start. Shifts added after a shift has begun get no document for that shift: the dashboard shows "Not in Shift" and events go to "Overtid" until the next shift starts. Set up shifts the day before data flows.
- **Shift templates** can only be published when their first period starts in the future, and a machine can only be associated with a *published* template (associating first returns 500). For the current week, add weekly shifts on the machine itself (`machineShift/Create`, the machine's shift calendar); templates whose start is in the future are ignored until then.
- **Factory time zone:** for Denmark the platform lists Copenhagen as "(UTC+01:00) Brussels, Copenhagen, Madrid, Paris"; the first entry for the country is Casablanca. Pick by name, then check `currentFactoryDateTime`.
- **Devices created with the backoffice's placeholder values** (`ioTHubId`/`proxyDeviceId` = `"1"`, 5000 ms intervals, no time-zone GUID) must be corrected with a whole-object `UpdateDevice`.
- **Messages that broke the format** (`name: ""` for `MachineState`, lowercase `runtime`/`downtime`) were dead-lettered with "Internal Server Error" in the Omron Service Bus queues, while heartbeats and `BatchSetting` from the same devices were processed. The exact server cause was not proven (Inferred). OptiPeople staff can see dead-letter counts on the prod Service Bus queues `omron-iot` / `omron-iot-2`.
- **`createblankshift`** as a MachineState value is undocumented. Don't use it.
- **Telemetry needs an ADX database on the account.** In production, telemetry is ingested only by the ADX router (`TelemetryADXRouterFunction`); an account whose telemetry store is "shared SQL" (`databaseType 0`) or has no ADX database silently drops it, and the dashboard telemetry reads return 500. A new account needs `PUT Account/{id}/CreateADXDatabase` and `PUT Account/UpdateTelemetryDedicatedDBSettings/{id}` with `databaseType: 2` and that name (super admin). `Account/UpdateFeatures` with Telemetry resets this, so do it after.
- **Re-send the state at every shift change**, not only after a restart: each new shift document starts as "Unknown" until the machine reports. Machines running back-to-back shifts never have a quiet period to reset on.
- **Operations complete only at their full target.** A step that ends a little short (rejects, a missed count) stays open until the machine starts its next order, so downstream logic should treat "machine moved on" (no open run) as delivered.
- **Unattended senders** belong in OptiPeople's Azure (e.g. a WebJob next to `DemoMachineWebJob` on `DevAPIOptiPeople`), with secrets as Key Vault references, never on a laptop. That App Service's default Node is 6.9.1 and is shared – point the job at an installed Node 20+ explicitly.
- **Undocumented endpoints** we had to use for a full demo (`WorkOrder/*`, `WorkOrderOperation/GetBoard`, `shiftTemplate/*`, `machineShift/Create`) work, but the docs say not to build customer connectors on them without the backend owner (gotchas 48, 52). The same goes for sending the `Opti` access code to `api.optipeople.dk` instead of `dataexport.optipeople.dk` (gotcha 53).

## When something does not show up

| Symptom | First checks |
|---|---|
| Hub accepts, nothing in OptiCloud | device paired? device id spelled the same in topic and `functions[].deviceId`? names configured? |
| "Not in Shift" / OEE 0 during planned hours | shifts existed before the shift started? factory time zone right? `get_shift_schedule` |
| Stop pending although a reason was sent | reason sent in a separate message after `Downtime`: put it in `value` of the stop message itself |
| Duplicate stop causes in the tree | varying reason texts (spaces, NUL, alarm numbers); unknown texts are auto-created |
| State `since` never moves | `name` = `"state"`, value `Runtime`/`Downtime`/configured cause, string values, UTC `Z`, ≤ 1 msg/5 s |
| Counts missing or doubled | internal name matches; deltas not totals; same-body resend; rejects 1 s earlier |
| Telemetry missing | lowercase identifier configured; wait 5–7 min |
| REST call "succeeded" but nothing changed | non-empty `errors` in a 200 response |

Then work through `references/docs/guides/verify-and-troubleshoot.md`.
