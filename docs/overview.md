# Overview: how data gets into OptiCloud

> The map: OptiCloud's data model, the four ways in, and which way to use for each kind of data.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions](reference/open-questions.md))

## TL;DR for agents

- OptiCloud is OptiPeople's cloud platform (portal: `portal.optipeople.dk`). Everything belongs to an **account** → **factories** → **machines**.
- There are four ways in: **IoT Hub** (device messages), the **main REST API** (`api.optipeople.dk`, service-account user), the **External API** (`dataexport.optipeople.dk`, account access code) and the **MCP server** (`mcp.optipeople.dk`, OAuth user).
- Time-stamped machine data (state, stop reasons, counters, telemetry, order start) goes through **IoT Hub**. The REST "manual" equivalents use server time and are not idempotent.
- Master data (items, products, ERP headers, scans, anything tabular) goes into **lists** (MasterData tables) through the REST APIs.
- OptiCloud matches device data **by name**: counter internal names, telemetry identifiers and machine/device pairing must be configured in the portal first. Nothing reports an unknown name: telemetry is dropped (Inferred, one field log); unknown stop-cause texts are auto-created as new causes (Verified 2026-12-17, S1); unknown counters are Unconfirmed (I1).
- Every REST response except login is `{data, errors, meta}`. HTTP 200 with a non-empty `errors` is a failure.
- Never commit credentials. See [service-account](guides/service-account.md) for the three credential types.

## Data model

```
Account (tenant; one per customer)
 ├─ Factories (time zone, shift identifiers)
 │   ├─ Machines (shifts, part counters, telemetry parameters, stop-cause tree, IO configuration)
 │   │    └─ paired with a Device (an Azure IoT Hub identity, e.g. OM00000 or child OM00000-0)
 │   └─ Part order numbers (orders, per factory) → runs on machines ("part information")
 ├─ Lists / master data tables (account-wide, typed columns, key columns)
 ├─ Users (admins, users, operators, service accounts)
 ├─ Tasks (task configurations → task instances)
 └─ External applications (access codes with per-endpoint grants)
```

Definitions are in the [glossary](reference/glossary.md). Machines and devices are set up by OptiPeople; see [machines](data/machines.md).

## Pipeline (for orientation)

```
Device / gateway / connector
  ──MQTT 8883 · AMQP · HTTPS──► Azure IoT Hub (IotHubProdOptipeople)
  ──► Service Bus ──► Azure Functions / ingestion API
  ──► Cosmos DB (shift documents) · SQL Server (transactions) · Data Explorer (telemetry)

REST clients ──HTTPS──► api.optipeople.dk / dataexport.optipeople.dk ──► SQL / Cosmos
AI agents ──MCP/OAuth──► mcp.optipeople.dk ──► same ingestion as devices (Inferred)
```

Counters show up within seconds. Telemetry took about 5–7 minutes (Inferred, one field log).

## The four channels

| Channel | Endpoint | Credential | Best for | Doc |
|---|---|---|---|---|
| **IoT Hub** | `IotHubProdOptipeople.azure-devices.net:8883` (MQTT 3.1.1/TLS) | Device SAS token (one device identity per gateway/machine, created by OptiPeople) | Machine state, stop reasons, part counters, telemetry, order start, heartbeat, all with event timestamps | [iot-hub](channels/iot-hub.md) |
| **Main REST API** | `https://api.optipeople.dk` | Service-account user → Bearer JWT | Lists/master data incl. files, orders on machines, tasks, lookups, provisioning | [rest-api](channels/rest-api.md) |
| **External API** | `https://dataexport.optipeople.dk/api` | `Authorization: Opti <access code>`, grants per endpoint | Curated reads; time-stamped order start; list upsert; operator upsert; registering pending stops | [external-api](channels/external-api.md) |
| **MCP** | `https://mcp.optipeople.dk/` | OAuth 2.1 portal user | Low-volume writes by AI agents: `send_order`, `send_machine_state`, `send_part_counter` | [mcp](channels/mcp.md) |

## Decision matrix: which channel for which data

| Data | Recommended | Alternatives | Avoid | Doc |
|---|---|---|---|---|
| **Machine states** (running/stopped) | IoT Hub `MachineState` | MCP `send_machine_state` (low volume) | REST `UpdateStateMachineManual` (server time) | [machine-states](data/machine-states.md) |
| **Stop causes** (why it stopped) | IoT Hub `MachineState` with the reason text as value | External `RegisterAllPendingWaste`; REST waste registration | — | [stop-causes](data/stop-causes.md) |
| **Counters** (good / reject / hours / length) | IoT Hub `PartCounter` (deltas) | MCP `send_part_counter` | REST `AddUnitManual` (server time) | [counters](data/counters.md) |
| **Telemetry / process data** | IoT Hub `Telemetry` | — (no REST write) | — | [telemetry](data/telemetry.md) |
| **Orders** (start on a machine) | IoT Hub `BatchSetting`, or External `SetMachinePartInformation` (time-stamped) | REST `SetOrderToMachine` (read current order first), MCP `send_order` | Calling `SetOrderToMachine` blindly (every call starts a new run) | [orders-and-batches](data/orders-and-batches.md) |
| **Order fields / ERP header data** | External/REST `ExternalSetPartOrder` (idempotent by label) | A list with the order data | `PartOrderNumber/Update` (full replace) | [orders-and-batches](data/orders-and-batches.md) |
| **Batches** | Same as orders: "batch" is only an order identifier type | — | — | [orders-and-batches](data/orders-and-batches.md) |
| **Items / products / BOM** | A list (master data) | `ItemScan` (rarely fits) | — | [items](data/items.md), [master-data-lists](data/master-data-lists.md) |
| **Master data of any kind** | Lists: External `ExternalCreateOrUpdateRow` (upsert) or main API `CreateRow`/`UpdateRow` with a service account | — | Creating lists by hand per customer when code can ensure them | [master-data-lists](data/master-data-lists.md) |
| **Machines** (create/configure) | Ask OptiPeople (admin-level, done with device provisioning) | Main API `Machine/Create` etc. as admin | — | [machines](data/machines.md) |
| **Operators** | External `CreateOrUpdateOperators` (upsert by `workerId`) | — | — | [operators-and-tasks](data/operators-and-tasks.md) |
| **Tasks / service requests** | Main API `TaskConfiguration/CreateBasicTask` | — | — | [operators-and-tasks](data/operators-and-tasks.md) |

## What a connector needs before it sends anything

1. The customer's **account** and the **machines** exist in OptiCloud, and each machine is paired with a **device**.
2. For device data: the **device id** and its **key or SAS token** (from OptiPeople).
3. **Counter internal names**, **telemetry identifiers** (lowercase) and **stop-cause names** configured on each machine. Unknown telemetry names are dropped (Inferred, one field log); unknown stop-cause texts are auto-created as unplanned causes (Verified 2026-12-17, S1); unknown counter names are Unconfirmed (I1). Configure the names first either way.
4. For REST: a **service-account user** in the customer's account, or an **External API access code** with the right endpoints granted.
5. A mapping table from the source system's ids to OptiCloud GUIDs (machine, factory, list).

Work through the [connector checklist](guides/connector-checklist.md) and read the [gotchas](guides/gotchas.md) before writing code.
