# Open questions

> Merged list of questions for the OptiPeople backend owner, grouped by area, each with why it matters for connector builders.
> Last verified: 2026-12-17 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](open-questions.md))

## TL;DR for agents

- Anything marked **Unconfirmed** in this repo traces to a question here. Do not build on the unconfirmed behaviour; design so either answer works, or ask.
- The questions that block most connectors: required role for a service user (**A1**), list volume and duplicate-key errors (**L1**, **L2**), unknown counter/telemetry names (**I1**), timestamp interpretation (**I3**). Stop-reason matching (**S1**) was answered by a live test on 2026-12-17.
- IDs (A1, L2, ...) are stable. When a question is answered, move the answer into the relevant doc, mark the item **Answered (date)** here, and keep the ID.

---

## Auth and REST (A)

| ID | Question | Why it matters for connectors |
|---|---|---|
| A1 | Which role/permission must a service-account user have to create lists, columns and rows, and to set orders on machines? What is the minimum? | Today we ask for "rights to create master data and set orders" without a name. Too little gives 403; too much (Partner, SuperAdministrator) sees other customers. |
| A2 | How should a service-account user be created (portal, backoffice, by whom), and is there a naming convention? | Every new connector needs one; the scan-station case's account creation is not documented. |
| A3 | Access-token and refresh-token lifetimes? Is a non-expiring service credential or an OAuth client-credentials grant planned for server-to-server use? | Decides refresh logic and whether password rotation breaks connectors. |
| A4 | After how many wrong passwords is a user locked, and for how long? | We back off 15 minutes on a guess. |
| A5 | Does `api.optipeople.dk` accept `Authorization: Opti <code>`? Is the Opti code the `ExternalApplication.primaryAccessKey`, and can the secondary key be used for rotation? | Decides which host to call and how to rotate codes without downtime. |
| A6 | Can any write endpoint be granted per external application (e.g. `SetMachinePartInformation`, `ExternalCreateOrUpdateRow`)? What status comes back for a non-granted endpoint? | Lets connectors avoid password users entirely. |
| A7 | Are there REST rate limits on the main or External API? | Bulk syncs (items, BOMs) need pacing rules. |
| A8 | Can connector builders get the swagger outside the IP allow-list (published copy or exception)? | The swagger is 403 from outside, and a copy cannot be kept in this public repo; the docs rely on the 2026-11-17 version. |
| A9 | Is `/api/DeviceMessage/ProcessEvent` (and `ProcessEventOmron`, `ProcessEventExcludedPartCounter`) callable by integrations, with which auth/role? What are the `WasteEventMessageSource` names (is 6 = `McpTool`)? | Would give a REST path for time-stamped device data without IoT Hub. |
| A10 | Is a supported HTTP ingest path for third parties planned (an External API equivalent of the MCP `send_*` tools)? | Some customers cannot open MQTT port 8883. |
| A11 | Is staging (`api-staging.optipeople.dk` and the staging IoT Hub) available for connector testing, and how do we get a staging account, machines and device keys? | Without it, tests run on production test machines. |
| A12 | WorkOrder / WorkCenter API: deployed to production? Why missing from the 2026-11-17 swagger? | Planning connectors may want work orders instead of lists. |
| A13 | `EditProducedUnitCounter.action` and `IncomacApp/SetMachineState.state`: allowed values? | Needed to use those endpoints at all. |

## Orders (O)

| ID | Question | Why it matters for connectors |
|---|---|---|
| O1 | `SetMachinePartInformation`: does back-dating `timeOfOccurence` work (and before the current run)? Does an empty name stop the order? Does it create a missing order? Is it idempotent for the running order? | It is the only REST order start with a client timestamp; replay and late-send safety depend on it. |
| O2 | `ExternalSetPartOrder`: does it create an order that does not exist yet (spec says "create or update", untested)? | Lets connectors pre-create orders with fields before they start. |
| O3 | `BatchSetting`: does `startBatch` vs `StartBatch` matter? Are `customFields` (`n`/`v`) stored as order custom fields? Does `e` as number vs string matter? | IoT order starts from gateways and PLCs. |
| O4 | Can a machine be set back to "no order at all", rather than the hidden default order? | Connectors that clear orders get a blank run instead. |

## Lists / master data (L)

| ID | Question | Why it matters for connectors |
|---|---|---|
| L1 | Are lists fine for event volumes (a few thousand rows a day per list, more for bigger customers)? Any row limit per list? | Scans, quality results and events go into lists today. |
| L2 | What does the duplicate-value refusal on `CreateRow` look like (status, message, error code)? | Would let connectors detect a re-send without a lookup. |
| L3 | What does `keyword` on `GetRowsPaged` search (which columns, exact or fuzzy)? Is `Orderby` on a value column honoured? | Idempotency lookups and incremental reads depend on it. |
| L4 | Can `GetRowsPaged` get a date filter or a "changed since" cursor? | Today every incremental read pages through recent rows. |
| L5 | `ExternalCreateOrUpdateRow`: are several key columns a composite key? Does the update replace the row or only the given columns? Does `ExternalSearchRows` match exactly and case-sensitively? | It is the only real upsert; its semantics are not documented beyond one paragraph. |
| L6 | Column slot limits per data type (`GetSlotUsage.max`)? Blob size limit and allowed file types? | Schema design and file uploads. |
| L7 | What makes a list hidden, and do `ExternalGetTables` / `includeHidden` return hidden lists? Does the server refuse a second list with the same name? | Hidden lists cause duplicate lists. |
| L8 | What happens to a file when its row is deleted or its Blob value replaced? Can an endpoint to delete an orphan file be added? | Orphan uploads can never be deleted today. |
| L9 | Does `null` in `UpdateRow` clear a value? What happens to unknown keys in `values`? | Clearing fields and schema drift. |
| L10 | Is `MasterData/External*` on `api.optipeople.dk` (Bearer) the same as on `dataexport` (Opti)? | Which host and auth to use for the upsert. |
| L11 | Lookup columns into system tables (`sqlTableName: Machines`, ...): is the value the entity's id? | Linking list rows to machines in the UI. |

## Stops and stop causes (S)

| ID | Question | Why it matters for connectors |
|---|---|---|
| S1 | A stop-reason text in `MachineState.value` (or MCP `send_machine_state`): matched to configured stop causes by exact name? Case-insensitive? Auto-created? Unregistered or dropped when no match? **Answered (2026-12-17)**, live test over IoT Hub on a test machine: matched **case-insensitively** (the stored spelling is shown); **not trimmed** (leading/trailing spaces created a separate cause); an unknown text is **auto-created** as a new cause at the root of the machine's tree (category of the default "Unknown" cause, `isPlanned: false`, `isManualRegister: false`, `isDefault: false`, `sortOrder: 1`) and the stop is registered with it at once (not pending). Not tested: causes in sub-folders, texts over 80 characters, NUL bytes, MCP `send_machine_state` (Inferred: same rule), a new reason while already stopped (S5). Moved into [stop-causes.md](../data/stop-causes.md). | Decides whether connectors must sync stop-cause names first. Answer: not required, but send a fixed, trimmed set, and create planned causes first. |
| S2 | Exact semantics of `Stopped` and `Offline` versus `Downtime` (planned stop? excluded from OEE?). | Correct OEE. |
| S3 | Is the PLC event `Stop_Registered` (with `Stop_Cause`) ever sent or handled? | PLC-side stop reasons. |
| S4 | File formats for `Waste/importConfig` and `MachinePartInfomation/importUnitInfomation`. | Bulk setup of stop causes and unit info. |

## IoT Hub, counters and devices (I)

| ID | Question | Why it matters for connectors |
|---|---|---|
| I1 | Unknown `PartCounter` names: auto-created or dropped? Is `name` matched against the internal or display name, case-insensitively? | Today unknown names vanish silently. |
| I2 | Dedup rule: which key (device + name + time?) makes a message be ignored? | Rejects with the same timestamp are lost; QoS 1 duplicates of deltas would double-count. |
| I3 | Timestamps without offset: UTC or factory time zone? Is `functions[].time` or the top-level `time` authoritative? | Wrong-hour data from naive senders. |
| I4 | Where and how is the 1 message / 5 s per device limit enforced, and what does "disabled" mean in practice (and how to re-enable)? | Gateways burst; connectors need the real limit. |
| I5 | Is `deviceId` matched case-insensitively (`deviceid` also seen)? Is routing by `functions[].deviceId`? | Senders disagree on casing. |
| I6 | Child devices (`<DEVICE_ID>-n`): do they need an IoT Hub identity, or only a platform device with `proxyDeviceId`? Can a third-party connector get one master device and send for several machines? | One connector, many machines. |
| I7 | Exact hop from Service Bus to storage: which Function consumes the device-message queues, and does it call `ProcessEvent`? | Troubleshooting lost messages. |
| I8 | Will OptiPeople move to X.509 or DPS? Token lifetime policy for third-party devices? | Credential handling for connectors. |
| I9 | What does `ProcessEventExcludedPartCounter` do, and can a device trigger it? | Counters excluded from OEE. |
| I10 | Relation between platform `heartbeatInterval` (60 s) and device heartbeats every 600 s? | Connectivity alarms. |
| I11 | Is PartCounter field `q` (seen from PLCs) meaningful? | Quality counts from PLCs. |
| I12 | Are trailing spaces in batch names and trailing NUL bytes trimmed? | PLC string buffers. |

## Telemetry (T)

| ID | Question | Why it matters for connectors |
|---|---|---|
| T1 | Telemetry `type` for text: `"3"` (tester) or `"0"` (OptiGateV2, portal)? Are both accepted? | Text telemetry may be lost. |
| T2 | Unknown telemetry identifiers: dropped silently (observed) by design? Could the API report them? | Silent data loss. |
| T3 | Expected telemetry latency (5-7 minutes observed) and why? | Verification and alarms. |
| T4 | Is there any REST write for telemetry values other than the internal `ProcessEvent`? | Non-MQTT telemetry sources. |

## MCP (M)

| ID | Question | Why it matters for connectors |
|---|---|---|
| M1 | Where is the MCP server source; do `send_*` tools emit IoT Hub messages or call the API? | Behaviour and limits of agent writes. |
| M2 | Are `send_*` tools enabled in production accounts, and are they metered against the data package? | Cost and availability. |
| M3 | Would a REST equivalent of `send_*` be exposed on the External API? | See A10. |

## Other (X)

| ID | Question | Why it matters for connectors |
|---|---|---|
| X1 | A kiln vendor's middleware: does it write `KilnCurrentStatus` to SQL directly or through the API? | If SQL, it is not a pattern to copy. |
| X2 | Is DemoMachineWebJob still running against production devices? | Demo data mixing with real data. |
| X3 | Which PLCs still use the older HTTPS library instead of MQTT? | Fleet migration. |
| X4 | Data packages: current numbers for API + MCP (the 2026-10-19 note was superseded). | Customer cost. |
| X6 | `/api/external/*` (a partner's portal) and `/api/external/lists/...` (vercel demo): planned new external API, or guesses? | Avoid building on non-existent paths. |

## Added from the channel and data docs

These came up while the channel and data docs were written. The questions already listed above are not repeated.

| ID | Question | Why it matters for connectors |
|---|---|---|
| A14 | Does the External API have a staging host? | Testing External API connectors without touching production. |
| A15 | Which permission do the provisioning endpoints need (`Machine/Create`, `Device/CreateDevice`, `Device/UpdateDevice`)? | Decides whether a connector may ever provision, or OptiPeople always does it. |
| O5 | Does an IoT `BatchSetting` honour `totalAmountToProduce`? It is in the backend message format but not in the public MQTT schema. | Order quantity from gateways. |
| O6 | Does `expectedSpeed: 0` on `SetOrderToMachine` mean "use the machine default"? | Wrong speed targets ruin performance in OEE. |
| O7 | What do the integer values of `customFieldType` on order custom fields mean? | Writing typed order fields. |
| O8 | Is a part count booked to the order running at the count's event time (`functions[].time`), or to the order running when the message is processed? | Late or buffered counts around an order change may land on the wrong order. |
| S5 | Does a new reason text sent during an ongoing stop re-label that stop or start a new one? Observed 2026-12-17: `Downtime` followed 100 ms later by a reason text in a separate message left the stop pending, with no cause attached or created. Whether that was this rule or the second message arriving too soon was not isolated. | PLCs that learn the reason after the stop starts. |
| S6 | How should a connector find the `wasteTimeEventId` that `RegisterWasteItemByWasteRegisterForm` needs? Partly answered (2026-12-17): the portal uses the undocumented `GET /api/waste/GetMachineStopsViaDashboard?machineId=<MACHINE_ID>&skip=0&take=20`, which lists recent stops with `wasteTimeEventId`, `wasteConfigurationName` and `isPending`. Still open: is it supported for connectors, and with which role? | Registering a cause on an existing stop. |
| S7 | How does `Waste/addCustomWasteEvent` interact with stops already built from device `MachineState` messages? | Avoid double-counted downtime. |
| I13 | Is HTTPS device-to-cloud (`POST https://<hub>/devices/<id>/messages/events`) supported for third parties? | Sites that block port 8883. |
| I14 | What is the order of the `counterRoundingMethod` values (Round, Floor, Ceil)? | Counter definitions. |
| T5 | Does `UpdateTelemetryConfiguration` replace the parameter list or create a new version? | Adding parameters without losing old ones. |
| X7 | `CreateBasicTask`: is `deadline` honoured on create (it is not in the 2026-11-17 schema), and what does the response `data` look like? | Getting the new task's id. |
| X8 | Is `OperatorScan/Create` idempotent? No repo uses it. | Operator login events from badge readers. |

## Sources

- A customer project repo (scan-station integration): open items for the backend owner, web portal plan §9, orders design note
- Research notes 2026-11-25: REST (§9), IoT Hub/MQTT (§9), other channels (§11), the scan-station case (§7); see [sources.md](sources.md)
- Live test on a test machine over IoT Hub, 2026-12-17 (S1, S5 observation, S6 endpoint)
