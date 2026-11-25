# Connector checklist

> Step-by-step checklist for an agent building a new connector that sends data into OptiCloud, from gathering inputs to handover.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- Do not write code until you have every item in [step 1](#1-gather-inputs). Most failed connectors guessed a counter name, a device id or an account.
- Pick a channel **per data type** from the decision matrix in [overview.md](../overview.md): IoT Hub for time-stamped machine data, main REST API for lists/orders/tasks, External API for curated writes and the list upsert.
- Keep a **mapping table** from source ids to OptiCloud GUIDs, resolved once and cached.
- Every write goes through a **persisted outbox** with backoff 2, 5, 15, 30, then 60 s; classify errors as **auth / rejected / transient**; dead-letter only after **3 identical refusals in a row**. (Verified: [scan-station case](../reference/scan-station-case.md))
- Make every write **idempotent** (client key, upsert, or "read before write") or prove it is safe to repeat.
- All times **UTC with `Z`**, from an NTP-synced clock. At most **1 IoT message per 5 s per device**.
- Test on staging if it exists for the customer (Unconfirmed), then verify in the portal, then hand over with a runbook.

---

## 1. Gather inputs

Ask the customer and OptiPeople. Write the answers into the connector's config spec (no secrets in the spec; put secrets in the secret store).

### From OptiPeople

| Item | Placeholder | Needed for | How to check |
|---|---|---|---|
| Account id | `<ACCOUNT_ID>` | All REST calls | `GET /api/User/GetCurrentUser` → `data.accountId` |
| Factory id(s) | `<FACTORY_ID>` | Orders (`ExternalSetPartOrder` is per factory) | `GET /api/Factory/GetByAccountId?accountId=` or `GET /api/Machine/Get/{id}` → `factoryId` |
| Machine ids | `<MACHINE_ID>` | Every machine-level call | `GET /api/Machine/GetMachinesForAccountLight?accountId=` → `[{id, name, factoryId}]` |
| Device ids and keys per machine | `<DEVICE_ID>`, `<DEVICE_PRIMARY_KEY>` or `<SAS_TOKEN>` | IoT Hub | Created by OptiPeople only. Child ids look like `<DEVICE_ID>-0`. Max 15 chars. |
| Part-counter **internal names** per machine | e.g. `Counter` | `PartCounter` messages | `GET /api/Machine/GetPartCounters/{machineId}`. No error for an unknown name; whether the count is lost is Unconfirmed (I1). |
| Telemetry **identifiers** per machine (lowercase) | e.g. `motorload` | `Telemetry` messages | `GET /api/Machine/GetTelemetryConfiguration?machineId=` |
| Stop-cause names per machine | e.g. `Missing material` | Stop reasons in `MachineState` | `GET /api/Waste/GetWasteFoldersAndConfigurationsByMachineId/{machineId}` (main) or External `GET /Machine/GetWasteConfigurations` |
| Order custom fields configured per machine | e.g. `Customer` | `BatchSetting` / `send_order` custom fields | Portal machine settings (fields must exist first) |
| Service-account user | `<SERVICE_USER_EMAIL>`, `<SERVICE_USER_PASSWORD>` | Main API | [service-account.md](service-account.md) |
| External API access code + granted endpoints | `<OPTI_ACCESS_CODE>` | External API | Portal → Accounts → External API |
| Staging availability | | Testing | Ask: does the account exist on `api-staging.optipeople.dk` and the staging hub? (Unconfirmed) |
| Data package / metering | | Cost | External API and MCP usage is metered (Verified); ask about the customer's package. |

### From the customer

| Item | Why |
|---|---|
| Source systems, versions, access method (OPC-UA, Modbus, SQL, REST, files) | Defines the reader side. |
| Which source machine/line is which OptiCloud machine | The mapping table. |
| Source id formats (order no., item no., barcode, serial) and examples | Keys, String vs Int, leading zeros. |
| What "running", "stopped", "reject" mean in the source | State and counter logic. |
| Expected volumes (events/day, items, orders/day) | Rate limits, list suitability. |
| Time zone and clock source of the source system | Time conversion to UTC. |
| Who is the contact when data looks wrong | Handover. |
| Where the connector will run (server, edge PC, router) and its network access to `*.optipeople.dk` and `*.azure-devices.net:8883` | Deployment. |

## 2. Choose channels per data type

Use the [decision matrix in overview.md](../overview.md#decision-matrix-which-channel-for-which-data). Summary of decisions already made:

| Data | Channel | Doc |
|---|---|---|
| Machine state, stop reasons | IoT Hub `MachineState` | [machine-states.md](../data/machine-states.md), [stop-causes.md](../data/stop-causes.md) |
| Produced / rejected parts | IoT Hub `PartCounter` (deltas) | [counters.md](../data/counters.md) |
| Process values | IoT Hub `Telemetry` | [telemetry.md](../data/telemetry.md) |
| Order start on a machine | IoT Hub `BatchSetting`, or External API `SetMachinePartInformation` (time-stamped), or main API `SetOrderToMachine` (server time) | [orders-and-batches.md](../data/orders-and-batches.md) |
| Order custom fields | `ExternalSetPartOrder` | [orders-and-batches.md](../data/orders-and-batches.md) |
| Items, ERP headers, BOM, recipes, scans, quality | Master-data lists | [master-data-lists.md](../data/master-data-lists.md), [items.md](../data/items.md) |
| Operators | External API `CreateOrUpdateOperators` | [operators-and-tasks.md](../data/operators-and-tasks.md) |
| Tasks | Main API `TaskConfiguration/CreateBasicTask` | [operators-and-tasks.md](../data/operators-and-tasks.md) |
| Low-volume agent writes | MCP `send_*` | [mcp.md](../channels/mcp.md) |

Do not use the REST "manual" state/counter endpoints (`UpdateStateMachineManual`, `AddUnitManual`) for streams: they use server time and are not idempotent. Do not call `DeviceMessage/ProcessEvent*`: it is internal.

## 3. Map source ids to OptiCloud GUIDs

- Build a mapping table: `source machine id → { machineId, factoryId, deviceId, counter names, telemetry ids }`. Keep it in config, reviewed by a human, not discovered by name at runtime.
- Resolve GUIDs once at start (and every few minutes for names), cache them. The scan-station connector re-reads machine names every 5 minutes.
- Validate GUIDs leniently: OptiCloud GUIDs are not always RFC 4122 compliant (use a "GUID shape" check, not a strict UUID-version check). (Verified)
- Order numbers, counter internal names, telemetry identifiers and list key columns are the only customer identifiers OptiCloud matches on. Everything else is a GUID.
- If a mapping is missing, keep the record queued and alert; do not drop it and do not guess.

## 4. Outbox and retry design

Model it on the station app of the [scan-station case](../reference/scan-station-case.md) (`Outbox.cs`, Verified):

1. **Persist before send.** Write each record to a durable outbox (one file per record via temp file + flush + atomic rename, or a database table) before you try to send it. Nothing may be lost on crash or power cut.
2. **Send oldest first**, one sender loop per channel (and per device for IoT Hub, to respect 1 msg / 5 s).
3. **Backoff** after a failure: 2 s, 5 s, 15 s, 30 s, then every 60 s. Reset on success. A new record or a network change may cut the wait short only when the last failure was "unreachable".
4. **Classify errors:**

   | Class | Signals | Action |
   |---|---|---|
   | **auth** | 401 after one token refresh; 403; wrong password | Keep the record. Retry with backoff. Alert a human. Wrong password: no logins for 15 min. Never dead-letter. |
   | **rejected** | HTTP 4xx except 401/403/408/429; HTTP 200 with `errors`; 404 on a known table (see below) | Check idempotency first (was it already stored?). Count identical refusals. After **3 identical refusals in a row**, move to a dead-letter folder/table and alert. Re-queue dead letters once on every start. |
   | **not found** | 404 on `CreateRow` | The list was deleted: run "ensure list" again, retry once. |
   | **transient** | network error, timeout, 408, 429, 5xx | Retry with backoff, forever. |

5. **Journal.** Keep a short append-only log (scan-station case: 3 days of JSONL) of what was sent, to rebuild or replay by hand.
6. **Timeouts.** 10-20 s for JSON calls, 60 s for uploads.
7. **Status.** Expose: queue length, oldest record age, last success, last error class, dead-letter count. A human must see "auth" problems quickly.

For IoT Hub: QoS 1 gives a PUBACK from the hub only; there is no application ack. Mark a message sent on PUBACK, keep a persisted watermark (for counters: units already sent), and reconnect with backoff.

## 5. Idempotency

Assume every write can arrive twice.

| Write | Safe to repeat? | How to make it safe |
|---|---|---|
| `ExternalCreateOrUpdateRow` | Yes (upsert by key) | Send all key columns. |
| `CreateRow` (main API) | No | Unique client key column + lookup on refusal ([master-data-lists.md](../data/master-data-lists.md#idempotency)). |
| `UpdateRow` | Yes (partial, same values) | |
| `ExternalSetPartOrder` | Yes (upserts fields by label) | |
| `CreateOrUpdateOperators` | Yes (upsert by `workerId`) | |
| `SetOrderToMachine` | **No**: same number again starts a new run | Read `GetCurrentOrderActiveByMachineId` first; set only if different; never replay. |
| `SetMachinePartInformation` | Unconfirmed | Read current order (`Report/CurrentUnitInformation`) first. |
| IoT `PartCounter` | **No**: values are deltas | Persisted "sent" watermark; distinct timestamps. |
| IoT `MachineState`, `BatchSetting` | Unconfirmed: the MCP `send_order` docs say re-sending the running order changes nothing, but this is not confirmed for IoT `BatchSetting` (see [orders-and-batches.md](../data/orders-and-batches.md)) | Send on change only; keep last-sent state persisted. |
| `CreateBasicTask` | No (Inferred) | Keep a local key → task id map. |

## 6. Clocks and time

- Send all timestamps as **UTC ISO 8601 with `Z`** (milliseconds fine). Never naive local time; never local time with a fake `Z`.
- Convert source times with the source's real time zone, including DST.
- Keep the host clock NTP-synced. Router and PLC clocks drift.
- Give every IoT message for the same device and counter a **distinct** timestamp: identical timestamps can be dropped. 1 s apart is the only proven gap (put a reject 1 s before the good count); smaller gaps are untested.
- MCP and REST timestamps must not be in the future.
- Server-stamped calls (`SetOrderToMachine`, manual state/counter endpoints) cannot be back-dated: treat them as "desired state now", never as history.
- Measure ages and timeouts with a monotonic clock.

## 7. Rate limits and volume

- IoT Hub: **max 1 message per 5 s per device**. Batch several values in one message's `functions[]`. Floods get the device throttled or disabled.
- PLC-style counters: aggregate and send at most every 5-60 s, nothing when zero.
- REST: no published limits (Unconfirmed). Pace bulk syncs (scan-station case: 1 s between file uploads) and run full re-syncs off-peak.
- Lists: a few thousand rows a day works for the scan-station connector; suitability for more is Unconfirmed. Ask before streaming high volume into a list.
- External API and MCP usage is metered against the account's data package.

## 8. Test against staging

- Main API staging: `https://api-staging.optipeople.dk`; there is also a staging IoT Hub (ask OptiPeople). Whether a given customer account, its machines and devices exist on staging, and how to get staging device keys, is **Unconfirmed**: ask OptiPeople.
- If there is no staging account, test in production on a **test machine** and a **test list** (`<Name>Test`) agreed with OptiPeople, and delete only what you created (never permanently delete a list holding real files).
- Run a local fake server for unit tests (the scan-station connector has one with `--forbid-writes` to simulate a read-only user).
- Test: first run (list creation), restart mid-send, duplicate send, network down for 10 minutes, wrong password, 403, list deleted, unknown mapping, clock jump.

## 9. Verify

- Portal: machine dashboard (state, counters, current order), Lists, telemetry graphs. Telemetry took **5-7 minutes** to appear in one project (Inferred, one field log); counters show at once.
- External API reads: `DataExport/GetHeartbeats`, `DataExport/GetLatestStop`, `Report/CurrentUnitInformation`, `MasterData/ExternalSearchRows`.
- IoT: watch the device's messages arrive (OptiPeople can monitor the hub stream).
- Compare a full day of source data with OptiCloud totals.
- Details: [verify-and-troubleshoot.md](verify-and-troubleshoot.md).

## 10. Handover docs

Write a short `README` / runbook in the connector repo with:

- What data goes where (data type → channel → endpoint/list), and the mapping table.
- Which credentials exist, who owns them, where they are stored (location only, never values), how to rotate.
- How to see status, the outbox, dead letters, and how to re-queue.
- Schedules and timeouts.
- Known limits and open questions (link [open-questions.md](../reference/open-questions.md)).
- Contacts at the customer and at OptiPeople.
- A list of the lists (name, columns, key) the connector owns.
- Add the connector to [existing-integrations.md](../reference/existing-integrations.md).

## Sources

- A customer project repo (scan-station integration), see [scan-station-case.md](../reference/scan-station-case.md): station app `Outbox.cs`, `OptiCloudException.cs`, `ScanTable.cs`, `MachineOrders.cs`, `CloudSync.cs`; design notes on lists and orders
- `optipeople.qr/src/lib/optipeople.ts`, `optipeople.core/src/lib/onboarding/platform.ts`
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md`, `Optipeople.mqqt.tester` README
- `OptiGateV2` (`main.go`, `azureconnection/azureConnection.go`), `DemoMachineWebJob/DemoMachineWebJob/Machine.cs`
- Azure notes in a customer project repo (staging hub), an OptiCore project log of a customer OPC-UA connection (telemetry delay)
