# Sources

> Every source repo, file and document this documentation was built from, what each contributed, and how fresh it is.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](open-questions.md))

## TL;DR for agents

- Production code beats docs: when a doc and running code disagree, trust the code (the scan-station app, optipeople.qr, OptiGateV2) and note the conflict.
- The newest swagger read is the 2026-11-17 version. The live swagger is IP-restricted and no copy is kept in this repo; see [openapi/README.md](../../openapi/README.md).
- The External API Reference PDF (54 endpoints) is the official contract for `dataexport.optipeople.dk`.
- OptiCore has **no curated notes on ingestion**; everything there is raw documents with freshness "unconfirmed".
- All research was read-only on 2026-11-25. No write calls were made against live APIs. Later live tests (on test machines) are listed under Documents with their date.

---

## Repositories

Paths are repo-relative in the Optipeople GitHub org (or the local workspace where noted). Customer and partner repos are not named; they are described by what they do. "Freshness" = last commit or file date seen.

| Repo | Key files | Contributed | Freshness |
|---|---|---|---|
| A customer project repo (scan-station integration) | Station app cloud code (`OptiCloudClient`, `ScanTable`, `ScanEvent`, `OrderDocumentUpload`, `MachineOrders`, `Outbox`, `OptiCloudException`, `CloudSync`), `SettingsStore.cs`, web portal `lib/sync/*.ts`, `lib/paging.ts`, `lib/auth.ts`, `vercel.json`, design notes on lists, order documents, orders, the portal and its read model | Auth flow, envelope, list module usage, files, idempotency, outbox, machine orders, live test results (2026-11-10, 2026-11-11). See [scan-station-case.md](scan-station-case.md) | 2026-11-23 |
| The same repo | A copy of the main API swagger | Newest swagger read (790 paths); not copied here, see [openapi/README.md](../../openapi/README.md) | 2026-11-17 |
| The station app's releases repo | Releases `station-v1.0.x` | Release cadence only (bodies empty) | 1.0.34, 2026-11-23 |
| `optipeople.backoffice` | `src/app/core/models/master-data.models.ts`, `src/app/workspace/components/lists-workspace/**`, `src/app/core/service/external-api.service.ts`, `src/app/core/service/work-order.service.ts`, `src/environments/*.ts` | List data model, column types and UI labels, Lookup system tables, Blob configuration, external application grants, WorkOrder API, base URLs | read 2026-11-25 |
| `optipeople.qr` | `src/lib/optipeople.ts`, `src/app/api/ticket/route.ts` | Smallest TypeScript auth client, task creation, env names | 2026-10-21 |
| `optipeople.task.app` | `docs/api-contract.md` | Login contract, `expires_in` 3600, `TaskInstance/Update` full replace | 2026-08-24 |
| `optipeople.core` | `src/lib/onboarding/platform.ts`, `iothub.ts`, `sas-renew.ts`, `src/lib/devices/*.ts` | Provisioning (devices, machines), child devices, SAS signing, Event Grid | 2026-10-30 to 2026-11 |
| `optipeople.ai.chat` | `docs/optipeople-data-access.md`, `src/lib/mcpOauth.ts`, `src/lib/mcpConfig.ts`, an older swagger copy under `docs/` | MCP OAuth, oldest swagger | 2026-05 |
| `optipeople.vola` | `docs/Optipeople_External_API.pdf`, `docs/api-doc.txt` | External API Reference (54 endpoints) | 2026-09-18 |
| `optipeople.website` | `content/blog/opticloud-mqtt-json-schema.md`, `content/blog/opticloud-api-how-to-use-it-step-by-step.md` | Public IoT Hub message schema; External API how-to | updated 2026-10-26 |
| `optipeople.service` | docs on platform verification and automated service checks | Real PLC captures, verification practice | 2026-11-24 |
| `Optipeople.mqqt.tester` (local, plus session-2 worktree) | `README.md`, `opti_mqtt_tester.py`, `app/src-tauri/src/lib.rs`, `app/ui/app.js` | Reference MQTT wire format, SAS signing, 5 s cooldown | 2026-09-25 / 2026-09-28 |
| `OptiGateV2` | `main.go`, `azureconnection/azureConnection.go`, `iomode/messages.go`, `opcua/detector.go`, `deviceconfig/deviceconfig.go`, `TODO.md` | Gateway behaviour, timestamps, rate-limit comments, device twin config | 2026-09-14 (local clone stale: 2025-10-06) |
| `optigatev2.ultralight` | `README.md`, `CLAUDE.md` | Multi-counter messages, length counter | 2026-10-27 |
| `OptiGate` (v1) | `OptiGate/OptiGateIO.py`, `OptiGateMBus.py` | Legacy gateway quirks | 2025-02 |
| `OPCUA` / `OPCGate` | `IoTHubClient.py`, `opcConfig.json`, `Log/opc_gate.log` | Child devices from one connection, BatchSetting, naive timestamps | 2025-01-21 (branches 2025-10-13); log 2025-12 |
| `DemoMachineWebJob` | `DemoMachineWebJob/Machine.cs` | Stop reasons as state values, reject timestamp collision | 2025-05-22 |
| `device.monitor` | `app/api/ingest/route.ts`, `README.md` | Downstream path, NUL-byte quirk | 2026-06 |
| A customer project repo (kiln drying, local) | Azure notes, API notes, app and domain notes, a swagger copy | Backend pipeline (az CLI survey), latency, customer app flows, older swagger | 2026-10-22 |
| Customer repos for a maintenance-system bridge (local) | IoT Hub client (X.509), counter reads | X.509 heartbeat, DataExport reads | read 2026-11-25 |
| `Docs` (local) | `Scripts/OptiPy/*.py`, `Scripts/Send Data/**`, `Scripts/Azure/cosmosOutput.json`, `PLC/**` | Replay scripts, a customer's SAP order script, HTTPS device-to-cloud, Cosmos shift document, PLC library | various, read 2026-11-25 |
| A partner's machine portal | its OptiPeople connector | Example of non-existent `/api/external/*` paths | 2026-11-24 |
| `GetHeartbeats` (local) | `get_heartbeats.py`, `heartbeats.json` | Heartbeat read-back format | 2026-03 |

## Documents

| Document | Contributed | Date | Freshness |
|---|---|---|---|
| OptiCloud External API Reference (PDF, public copy on `storageprodoptipeople` blob) | External endpoints, request shapes, response schemas, master data #32-#39 | imported 2026-09-28 | Official, but OptiCore marks it unconfirmed |
| An OptiCore project log of a customer OPC-UA connection | Lowercase telemetry names, 5-7 min telemetry delay, counter names must match | updated 2026-11-20 | unconfirmed |
| OptiCore note "Datapakker (API og MCP)" | Metering / data packages | 2026-10-19 | **superseded** (check its successor) |
| Optipeople Demo MCP system context and tool schemas | Data model, `send_*` semantics (80-char stop reasons, timestamps not in future) | live 2026-11-25 | live |
| Live test on a test machine over IoT Hub (device with its own identity) | S1 answer: stop-reason texts matched case-insensitively, not trimmed, unknown texts auto-created; `Downtime` + separate reason message leaves the stop pending; portal endpoints `waste/GetMachineStopsViaDashboard`, `machine/GetLastWasteReasonByMachineId` | 2026-12-17 | live |
| MCP OAuth discovery documents (`mcp.optipeople.dk/.well-known/*`) | OAuth endpoints, scopes | live GET 2026-11-25 | live |
| `GET https://api.optipeople.dk/api/Connection/IsAPIOnline` | Health check, envelope | live GET 2026-11-25 | live |

## Research notes

Four internal research notes (REST, IoT Hub/MQTT, other channels, the scan-station case), written 2026-11-25 from the sources above, were the working basis for this repo. They are internal and not published here.

## Sources

- This page lists them.
