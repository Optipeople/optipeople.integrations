# Existing integrations

> Every known integration that sends data into OptiCloud or reads data out of it, with channel, data, status and repo. Customer integrations are described without the customer's name.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](open-questions.md))

## TL;DR for agents

- Most machine data arrives over **IoT Hub** from Omron PLC boxes and OptiGate routers. (Verified)
- The richest **REST** writer is a customer's scan-station app (lists + machine orders). See [scan-station-case.md](scan-station-case.md).
- The only **External API** writers are scripts (SAP orders, MES replay) and one customer's app notifications. No production connector yet uses `ExternalCreateOrUpdateRow`. (Verified)
- No integration uses the MCP `send_*` tools in production. (Verified)
- Rows marked **read-only** never write to OptiCloud; they are listed so you do not mistake them for ingest examples.
- Copy patterns from: the scan-station app (REST), optipeople.qr (small TypeScript auth client), Opti MQTT Tester and OptiGateV2 (IoT Hub).

---

## Inbound (writes into OptiCloud)

| Integration | Channel | Data sent | Status | Repo / location |
|---|---|---|---|---|
| Omron NX PLC boxes, library "NX-IIOT_OptiCloud" | IoT Hub, MQTT over TLS from the PLC (some older PLCs post over HTTPS, which ones Unconfirmed); long-lived SAS token | `MachineState` (Runtime/Downtime), `PartCounter` (every 60 s, only when counting), `Telemetry`, `Heartbeat` (600 s) | Production, many customers | `Docs/PLC/` (standard program, libraries), `Optipeople/optipeople.plc.backups` |
| OptiGateV2 (Go, Teltonika routers) | IoT Hub MQTT, pre-signed SAS token | IO mode: state, `Counter` deltas, `Drifttimer` hours; Modbus: telemetry; OPC-UA: state, counters, telemetry, `BatchSetting`; heartbeat 10 min | Production | `Optipeople/OptiGateV2` (2026-09-14) |
| optigatev2.ultralight | IoT Hub MQTT | IO only: state, `Counter`, `Meter` (length) | Production | `Optipeople/optigatev2.ultralight` (2026-10-27) |
| OptiGate v1 (Python) | IoT Hub MQTT | State, counters, `HourCounter` | Legacy | `OptiGate` (2025-02) |
| OPCGate / OPCUA (RevPi, Python SDK) | IoT Hub, device connection string; one connection for many child devices | `MachineState`, `BatchSetting` on change, telemetry batched every 30 s, heartbeat, `PartCounter` (branch) | Production (2025) | `Optipeople/OPCUA` (main 2025-01-21, branches 2025-10-13), `OPCGate` |
| A customer's saw line | OPC-UA → OptiGate → IoT Hub | State, running metres as `Counter`, m² counter, lowercase telemetry | Production, project log unconfirmed | An OptiCore project log of a customer OPC-UA connection (2026-11-20) |
| A customer's maintenance-system bridge | IoT Hub, X.509 certificate | `Heartbeat` only (600 s, after a good cycle) | Production | Customer project repos (not public) |
| A kiln-drying control PC | IoT Hub (via the kiln vendor's HMI and control software) | Kiln telemetry (`t`, `emc`, `wood`, ...) | Production | A customer project repo (not public) |
| The kiln vendor's middleware | Unconfirmed (SQL or API) | Kiln order status custom field `KilnCurrentStatus` (~30 s lag) | Production, mechanism Unconfirmed | Not in a readable repo |
| Customer-specific app notifications | External API `incomacapp/api/MachineNotification/CreateByDeviceIoTHubId`, `DismissTopicByDeviceIoTHubId` | Push notifications to a customer-specific mobile app | Production | A customer project repo (not public) |
| DemoMachineWebJob | IoT Hub, device SDK (C#) | Simulated state with stop reasons, counters with rejects, telemetry, `BatchSetting` for demo machines | Running status Unconfirmed (last commit 2025-05-22) | `Optipeople/DemoMachineWebJob` |
| **Scan-station app** ([case](scan-station-case.md)) | Main API, password-grant user | Lists `StationScans`, `OrderDocuments` (+ PDFs); `SetOrderToMachine`; `ExternalSetPartOrder` | Production | A customer project repo (2026-11-23) |
| optipeople.qr | Main API, service user | `TaskConfiguration/CreateBasicTask` from QR service requests | Production (Vercel `optipeople-qr`) | `Optipeople/optipeople.qr` (2026-10-21) |
| optipeople.task.app | Main API, user login | `TaskInstance/Update`, `BatchUpdateStatus`, `CreateBasicTask`, notifications read | Production app | `optipeople.task.app` (contract 2026-08-24) |
| OptiCore onboarding | IoT Hub registry + main API, admin user | Accounts, factories, machines, devices, device pairing, IO config | Production (internal) | `optipeople.core/src/lib/onboarding/` (2026-10-30) |
| SAP orders script | External API `SetMachinePartInformation` | Orders from a SAP Excel export, planned amount as custom field | Script, run by hand | A customer script in `Docs/Scripts/OptiPy/` |
| MES replay (one production line) | External API `SetMachinePartInformation` + IoT Hub | Historic orders, states, telemetry | Script, run once | `Docs/Scripts/OptiPy/Json-*.py` |
| Opti MQTT Tester | IoT Hub MQTT | Test messages of every type (5 s cooldown) | Tool for PLC technicians | `Optipeople.mqqt.tester` (2026-09) |
| Portal file imports | Main API multipart | Unit information CSV, stop-cause tree CSV | Manual, format Unconfirmed | Portal |
| MCP server tools `send_machine_state`, `send_order`, `send_part_counter` | MCP (OAuth user) | Device-equivalent messages with timestamps | Exist; no production user | `mcp.optipeople.dk` (source not in an accessible repo) |

## Outbound (read-only)

| Integration | Channel | Data read | Status | Repo / location |
|---|---|---|---|---|
| Scan-station web portal (**read-only**) | Main API, service account | Lists + PDFs → Supabase read model | Production | A customer project repo |
| Maintenance-system bridge (**read-only** part) | External API `DataExport/GetHoursSpentBetweenTelemetryThresholds` (older: `PartOrderNumber/ExternalGetUnitsProduced`) | Hours/units → maintenance counters | Production | Customer project repos (not public) |
| A partner's machine portal (**read-only**) | Bearer on `/api/external/*` | Machine state, OEE, telemetry | **Broken by design**: those paths exist in no swagger and will 404 | A partner project repo |
| optipeople.ai.chat (**read-only**) | MCP (OAuth per account) | MCP reads for the chat assistant | Production | `optipeople.ai.chat` |
| optipeople.service (**read-only**) | `az iot hub monitor-events` (on its own consumer group) + MCP reads | Fleet health checks; forbids `send_*` | Internal | `optipeople.service` (2026-11-24) |
| device.monitor / Opti-Device-Monitor (**read-only**) | IoT Hub Event Hub endpoint | Raw device messages to JSONL / UI | Internal | `Optipeople/device.monitor`, `Docs/Scripts/Opti-Device-Monitor` |
| Power BI embeds (**read-only**) | External API DataExport | Reports | Production | `pbi.embedded`, `Docs/PBI` |
| QA and KPI scripts (**read-only**) | Cosmos DB, DataExport | OEE recomputation | Scripts | `QA Opti`, `Docs/Scripts/OptiPy/Data-Export-QA` |
| GetHeartbeats (**read-only**) | External API `DataExport/GetHeartbeats` | Heartbeat check | Script | `GetHeartbeats` |
| OptiCore data usage (**read-only**) | Main API `APIUsage/GetAllExternalAPIUsage` | API usage for billing | Production | `optipeople.core/src/lib/data-usage/platform.ts` |
| OptiCore device events (**read-only** from OptiCloud's view) | Event Grid from IoT Hub | Device connect/disconnect/create/delete into OptiCore | Production | `optipeople.core/src/lib/devices/iothub-events.ts` |

## Not integrations

Checked and found to have no OptiCloud data flow: `Notes`, `opti.worker`, `optipeople.workorders` (UI prototype), `ChargeTimeAPI` (Energi Data Service), `TRB141` (empty), `optipeople.vercel.demo` (simulated portal; its `/api/external/lists/...` API is fictional), and several customer project repos (empty, or local tools only).

## Sources

- Research notes of 2026-11-25 (REST, IoT Hub, other channels, the scan-station case); see [sources.md](sources.md).
- `optipeople.qr`, `optipeople.task.app`, `optipeople.core`, `OptiGateV2`, `optigatev2.ultralight`, `OPCUA`, `DemoMachineWebJob`, `Docs/Scripts`, `optipeople.ai.chat`, `optipeople.service`, `device.monitor`, and customer and partner project repos (not public).
