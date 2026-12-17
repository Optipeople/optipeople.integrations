# Verify and troubleshoot

> How to confirm that data a connector sent actually arrived in OptiCloud, and what to check when it did not.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- An MQTT PUBACK only proves IoT Hub accepted the message. OptiCloud can still drop it later without any error. Always check the result in OptiCloud. (Verified)
- Fastest checks: MCP `get_machine_status` (state, stop reason, current order, produced/rejected, last heartbeat) and the portal's real-time dashboard.
- Scriptable checks: External API `DataExport/GetHeartbeats`, `DataExport/GetLatestStop`, `Report/CurrentUnitInformation`, `Report/ExternalExportUnitCounter`, `DataExport/GetTelemetryData`.
- Telemetry took **5–7 minutes** to show in one project (Inferred, one field log). States and counters show almost at once.
- Most silent failures are a name mismatch: counter internal name, telemetry identifier (lowercase), or a device id that is not paired with the machine.
- Use the Opti MQTT Tester to prove credentials and payload by hand before debugging your own code.

## 1. The verification ladder

Check in this order. Stop at the first step that fails.

| Step | Question | How |
|---|---|---|
| 1 | Did the connection succeed? | CONNACK return code 0. Codes 4/5 = bad credentials. |
| 2 | Did the hub accept the message? | PUBACK received (QoS 1). With the device SDK, `send_message` returned without error. HTTPS: 204. |
| 3 | Is the device alive in OptiCloud? | Heartbeat visible: `GetHeartbeats` or `get_machine_status` → last heartbeat. |
| 4 | Is the device paired with the right machine? | Heartbeat record has the expected `machineId`. |
| 5 | Did the data land on the machine? | State / counter / order / telemetry visible (sections below). |
| 6 | Is it booked correctly? | Right counter, right order, right time, right shift. |

**Raw messages are not kept.** OptiCloud stores only processed results (Cosmos DB, and what `GetEventExport` returns), not the raw device messages (Verified, `Docs/Scripts/Opti-Device-Monitor/README.md`). A message that matches no machine, counter or parameter therefore leaves **no trace** anywhere you can read: steps 3-6 simply show nothing. To see the raw messages, OptiPeople must watch the IoT Hub stream on a consumer group they own, for example `az iot hub monitor-events -n <HUB_NAME> --device-id <DEVICE_ID> --consumer-group <THEIR_GROUP>` (OptiPeople's own service checks do this) (Verified). A connector builder cannot do this without hub access: ask OptiPeople, and never use the `$Default` consumer group, which feeds ingestion.

## 2. MCP read tools

With an MCP connection ([mcp.md](../channels/mcp.md)) as a user of the customer's account:

| Tool | Shows |
|---|---|
| `get_machines` | Machine names and ids. |
| `get_machine` | One machine with its part counters (display and internal names). |
| `get_machine_status` | Live state (running, stopped, setup, notInShift), stop reason, since when, stops awaiting a reason, current shift, OEE so far, current order with produced and rejected units, **last heartbeat and its age** (null if none in 24 h). Times in factory offset. |
| `describe_sources` then `query_data` | Aggregates, for example `source: "partCounters"` grouped by hour, to see your deltas summed. Also master-data lists. |
| `get_oee_report` | OEE for past periods. |

Do **not** use the `send_*` tools to "test" a production machine: they write real data (Verified, optipeople.service forbids it in verification runs).

## 3. External API read endpoints

Base `https://dataexport.optipeople.dk/api`, header `Authorization: Opti <OPTI_ACCESS_CODE>`. Each endpoint must be granted to the access code ([external-api.md](../channels/external-api.md)).

| Endpoint | Verifies | Notes |
|---|---|---|
| `GET /DataExport/GetHeartbeats?$filter=ioTHubId eq '<DEVICE_ID>'&$orderby=timeOfOccurrence desc&$top=10` | Device alive, pairing | OData. Records `{ioTHubId, machineId, timeOfOccurrence, messageTime, id, ...}`. `timeOfOccurrence` = device time, `messageTime` = received. A large gap between them means clock drift. Max 10000 records per call. |
| `GET /DataExport/GetLatestStop?machineId=<MACHINE_ID>` | MachineState, stop cause | `{s, e, r}`: start, end (null while stopped), stop-cause id (null if not registered). |
| `GET /Report/CurrentUnitInformation?machineId=<MACHINE_ID>` | BatchSetting / order start | Order currently running on the machine. |
| `GET /Report/ExternalExportUnitCounter?machineId=<MACHINE_ID>&startDate=2026-11-25T00:00:00` | Part counters | Daily totals per counter. `ExternalExportUnitCounterPerHour` for hourly. |
| `GET /DataExport/GetTelemetryData?machineId=<MACHINE_ID>&parameter=<friendly name>&from=...&to=...` | Telemetry | Needs the account's Telemetry feature. Note: `parameter` is the **friendly name** here. |
| `GET /Device/GetAll` | Device exists, status | |
| `GET /Machine/GetWasteConfigurations?machineId=<MACHINE_ID>` | Stop-cause names and ids | Re-read after a test: unknown reason texts are auto-created as causes (Verified, 2026-12-17). |

Two **undocumented** main-API endpoints (Bearer) that the portal itself uses were seen working live on 2026-12-17. They are handy for checking a stop test by hand; don't build a customer connector on them without the backend owner:

| Endpoint | Shows |
|---|---|
| `GET https://api.optipeople.dk/api/waste/GetMachineStopsViaDashboard?machineId=<MACHINE_ID>&skip=0&take=20` | Recent stops with `wasteConfigurationName`, `isPending` (no cause yet) and `wasteTimeEventId` (see open question S6). |
| `GET https://api.optipeople.dk/api/machine/GetLastWasteReasonByMachineId?machineId=<MACHINE_ID>` | `Running`, or the name of the current/last stop cause. |

```bash
curl -s -H "Authorization: Opti $OPTI_ACCESS_CODE" \
  "https://dataexport.optipeople.dk/api/DataExport/GetLatestStop?machineId=$MACHINE_ID"
```

Responses that use the envelope `{data, errors, meta}` can be HTTP 200 with a non-empty `errors`: treat that as a failure.

## 4. Portal

`https://portal.optipeople.dk`: the real-time dashboard shows state, stop reason and counts per machine. Machine settings show the device pairing, IO configuration (stop timer), counter configuration (internal names) and telemetry configuration (identifiers). OptiPeople staff also have a live log stream of raw device messages per device (Verified); ask them to watch it during your first test.

## 5. Opti MQTT Tester

OptiPeople's desktop tool for PLC technicians (Verified). It takes hub host, device id, device primary key and token lifetime; shows the exact broker, port, client id, username, SAS password and topic; builds MachineState / PartCounter / Telemetry / BatchSetting test messages; sends with QoS 1 and waits for PUBACK (20 s timeout); and enforces the 5 s cooldown. Use it to:

- prove that the device id and key work before you blame your code;
- compare its payload byte for byte with yours.

Ask OptiPeople for the installer (`OptiMQTTTester-<version>-setup.exe` / `.msi`). Note that it stores the device key in plain text under `%APPDATA%\dk.optipeople.mqtt-tester\settings.json`; delete it after use on shared machines.

The reference sender in this repo has a `--dry-run` mode that prints payloads without connecting: [iot_hub_sender.py](../../examples/python/iot_hub_sender.py).

## 6. Symptoms → causes

| Symptom | Likely cause | Fix |
|---|---|---|
| CONNACK 4 or 5 / "not authorized" | Wrong key; token expired; `sr` built from a child id; username missing `/?api-version=...`; device disabled | Regenerate the token from the master device id and key; check the username format ([iot-hub.md](../channels/iot-hub.md#1-connection)). |
| TLS handshake fails | Missing Azure root CA (DigiCert Global Root G2 / Microsoft RSA/ECC Root 2017) on the device; clock far off | Install the CA bundle; set the clock with NTP. |
| Connection drops after a while, reconnects fail | Throttled for sending too fast | Respect 1 msg / 5 s per device; batch. Ask OptiPeople if the device was disabled. |
| PUBACK OK, nothing in OptiCloud at all, no heartbeats | Platform device not created or not paired with a machine; wrong device id in `functions[].deviceId` | Ask OptiPeople to check the pairing; send `Heartbeat` and look at `GetHeartbeats`. |
| Heartbeats arrive but `machineId` is null | Device not paired with a machine | OptiPeople pairs it (`Device/UpdateDevice`). |
| Data lands on the wrong machine | Wrong child id in `functions[].deviceId` | Use the child id paired with that machine. |
| State never changes | `name` not `state`; `value` misspelled (`running` instead of `Runtime` on IoT Hub); message not JSON | Use `Runtime`/`Downtime`; validate against [machine-state.schema.json](../../schemas/iot-hub/machine-state.schema.json). |
| Stop shows "not registered" although a reason was sent | Reason sent in a separate message after `Downtime` (Verified failure pattern, 2026-12-17) | Send the reason as `value` of the stop message itself; or use `RegisterAllPendingWaste` ([stop-causes.md](../data/stop-causes.md)). |
| Duplicate or odd stop causes appear in the machine's tree | Unknown reason texts are auto-created; matching ignores case but not spaces (Verified, 2026-12-17). Varying texts (spaces, NUL bytes, alarm numbers, timestamps) each become a cause | Send a fixed set of names, `Trim()` and strip NUL; clean up the tree in the portal. |
| Counter does not move | `name` is not the counter's internal name (or wrong case); counter not configured on the machine; value `0` | Read `GetPartCounters` and use the internal name exactly. |
| Counts too high (doubled) | Sending running totals instead of deltas; resending with a new timestamp after a timeout | Send deltas; persist the sent watermark; retry with the **same** message. |
| Rejects missing | Reject entry has the same timestamp as the good-count entry | Put rejects 1 s earlier ([counters.md](../data/counters.md)). |
| Some messages missing | Identical timestamps; bursts above the rate limit | Distinct ms timestamps; client-side limiter. |
| Telemetry missing | Not waited 5–7 min; identifier not in the telemetry configuration; identifier not lowercase; Telemetry feature off | Wait; configure the parameter in lowercase; check the account feature. |
| Text telemetry missing | Wrong `type` code (`0` vs `3`, Unconfirmed) | Try the other code on one machine; ask OptiPeople. |
| Events at the wrong time (shifted 1–2 h) | Naive local timestamps; local time labelled `Z` | Send real UTC with `Z`. |
| Counts booked to the wrong order | Order (`BatchSetting`) sent after the counts, or with a later time | Send the order start before the counts, with the correct event time. |
| Order start ignored | Empty `name`; same order re-sent (no change) | Non-empty order number; see [orders-and-batches.md](../data/orders-and-batches.md). |
| REST call returns 200 but nothing changed | `errors` array in the response body | Always check `errors`. |
| External API 401/403 | Access code wrong or endpoint not granted | Ask the account admin to grant the endpoint ([external-api.md](../channels/external-api.md)). |

More pitfalls: [gotchas.md](gotchas.md).

## Sources

- `Optipeople.mqqt.tester/README.md`, `app/ui/app.js`
- `GetHeartbeats/get_heartbeats.py`, `GetHeartbeats/heartbeats.json`
- `optipeople.vola/docs/api-doc.txt` (External API #15 GetHeartbeats, #17 GetLatestStop, #22 GetTelemetryData, #23 CurrentUnitInformation, #24 ExternalExportUnitCounter)
- `optipeople.service` docs (platform verification, automated service checks)
- `device.monitor/README.md`
- `Docs/Scripts/Opti-Device-Monitor/README.md` (raw messages not stored; reads the raw stream on its own consumer group)
- `DemoMachineWebJob/DemoMachineWebJob/Machine.cs`
- An OptiCore project log of a customer OPC-UA connection
- Live test on a test machine over IoT Hub, 2026-12-17 (S1: unknown reason texts, case, spaces; `Downtime` followed by a separate reason message; portal stop endpoints)
- Optipeople MCP tool schemas `get_machine_status`, `query_data`, `describe_sources`
