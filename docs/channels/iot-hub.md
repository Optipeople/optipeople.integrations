# IoT Hub device channel (MQTT)

> How a connector sends time-stamped device data (machine states, stop reasons, part counters, telemetry, order start, heartbeats) into OptiCloud through Azure IoT Hub.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- Connect as an Azure IoT Hub **device** to `IotHubProdOptipeople.azure-devices.net:8883`, MQTT 3.1.1 over TLS 1.2, password = device SAS token. Verify the server certificate. (Verified)
- Publish with **QoS 1** to `devices/<DEVICE_ID>/messages/events/$.ct=application%2Fjson&$.ce=utf-8`. Wait for PUBACK. (Verified)
- Body is one JSON envelope: `{"time", "inputType", "functions":[{"deviceId","name","value","time", ...}]}`. Send every `value` as a **string**. Use UTC ISO 8601 with `Z` and milliseconds. (Verified)
- `inputType` is one of `MachineState`, `PartCounter`, `Telemetry`, `BatchSetting`, `Heartbeat`. One type per message. (Verified)
- At most **1 message per 5 s per device**. Put several values of the same type into one message's `functions[]` instead of sending more messages. (Verified as policy)
- PUBACK means "the hub accepted it", nothing more. There is no application ack. Verify in OptiCloud ([verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md)).
- OptiPeople creates the device and pairs it with a machine. You receive: hub host, device id, and a device primary key or a pre-signed SAS token. You cannot self-provision.
- Do not use the legacy `"inputType":"Output"` format.

## When to use this channel

Use IoT Hub for all data that is an **event on a machine at a point in time**. It is the path every production device uses: Omron PLCs, OptiGate routers, OPC-UA gateways and the demo simulator (Verified). For master data, orders on factory level, operators and tasks, use [rest-api.md](rest-api.md) or [external-api.md](external-api.md). For a handful of manual writes by an AI agent, [mcp.md](mcp.md) is simpler.

## 1. Connection

| Setting | Value | Confidence |
|---|---|---|
| Host | `IotHubProdOptipeople.azure-devices.net` (the single production hub) | Verified |
| Port | `8883` (MQTT over TLS). Port 443 / WebSockets is not used by any OptiPeople sender. | Verified |
| Protocol | MQTT **3.1.1** | Verified |
| TLS | TLS 1.2. Server certificate chains to the Azure IoT Hub roots (DigiCert Global Root G2, Microsoft RSA Root CA 2017, Microsoft ECC Root CA 2017). No client certificate with SAS auth. | Verified |
| Client ID | `<DEVICE_ID>` | Verified |
| Username | `IotHubProdOptipeople.azure-devices.net/<DEVICE_ID>/?api-version=2021-04-12` (PLC programs use `api-version=2018-06-30`; both work) | Verified |
| Password | `<SAS_TOKEN>`, the full string starting with `SharedAccessSignature sr=...` | Verified |
| Keep-alive | 60 s | Verified (tester, OptiGate v1) |
| Clean session | Either works. `clean_session=False` lets the broker redeliver QoS 1 messages after a reconnect (OptiGate v1 does this). | Verified |

Use the operating system's CA store or the Azure IoT root bundle. Do **not** disable certificate verification. OptiGateV2 sets `InsecureSkipVerify: true`; that is a known gap, not a pattern to copy (Verified).

OptiPeople also runs a dev hub and a staging IoT Hub (ask OptiPeople). Connectors for customers use the production hub (Verified).

## 2. SAS token

The token is an HMAC-SHA256 signature over the resource URI and an expiry, signed with the device's primary key (base64, from the IoT Hub device registry).

```
SharedAccessSignature sr=<url-encoded "<hub>/devices/<deviceId>">&sig=<url-encoded base64 HMAC>&se=<expiry epoch seconds>
```

Python (standard library only):

```python
import base64, hashlib, hmac, time
from urllib.parse import quote_plus, urlencode

def generate_sas_token(hub_host: str, device_id: str, device_key_b64: str, ttl_seconds: int = 3600) -> str:
    uri = f"{hub_host}/devices/{device_id}"
    expiry = int(time.time() + ttl_seconds)
    to_sign = f"{quote_plus(uri)}\n{expiry}".encode("utf-8")
    sig = base64.b64encode(hmac.new(base64.b64decode(device_key_b64), to_sign, hashlib.sha256).digest())
    return "SharedAccessSignature " + urlencode({"sr": uri, "sig": sig, "se": str(expiry)})
```

C# (no SDK):

```csharp
using System.Security.Cryptography; using System.Text; using System.Net;

static string GenerateSasToken(string hubHost, string deviceId, string deviceKeyB64, TimeSpan ttl)
{
    var uri = WebUtility.UrlEncode($"{hubHost}/devices/{deviceId}");
    var expiry = DateTimeOffset.UtcNow.Add(ttl).ToUnixTimeSeconds();
    using var hmac = new HMACSHA256(Convert.FromBase64String(deviceKeyB64));
    var sig = Convert.ToBase64String(hmac.ComputeHash(Encoding.UTF8.GetBytes($"{uri}\n{expiry}")));
    return $"SharedAccessSignature sr={uri}&sig={WebUtility.UrlEncode(sig)}&se={expiry}";
}
```

Rules:

- If you hold the **key**, generate short-lived tokens (for example 1 h) and renew them before expiry; reconnect with the new token. This is the safer pattern.
- If OptiPeople hands you a **pre-signed token** instead, it is long-lived (PLCs use tokens valid for 10 years or more) (Verified). Store it like a password.
- `sr` must be the URL-encoded `<hub>/devices/<deviceId>` of the **connecting** device, not a child id.
- Keys and tokens never go into source control, logs or docs. Read them from environment variables or a secret store.

## 3. Topic and QoS

```
devices/<DEVICE_ID>/messages/events/$.ct=application%2Fjson&$.ce=utf-8
```

- `$.ct` (content type) and `$.ce` (content encoding) are IoT Hub system properties. Set them; IoT Hub routing needs them to query the body (Verified). `$.ct=application%2Fjson%3Bcharset%3Dutf-8` without `$.ce` also works (Verified, OptiGate v1).
- `<DEVICE_ID>` in the topic is the **connecting** device id.
- **QoS 1**, retain `false`. IoT Hub does not support QoS 2.
- No custom application properties are needed. The message type is in the body (`inputType`) (Verified).
- Max message size is 256 KB (IoT Hub limit). PLC string buffers are usually the real limit.

## 4. Envelope

```json
{
  "time": "2026-11-25T08:30:00.000Z",
  "inputType": "PartCounter",
  "functions": [
    { "deviceId": "<DEVICE_ID>", "name": "Counter", "value": "12", "time": "2026-11-25T08:30:00.000Z" }
  ]
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `time` | string, ISO 8601 | yes | Send time of the message. |
| `inputType` | string | yes | `MachineState`, `PartCounter`, `Telemetry`, `BatchSetting` or `Heartbeat`. Case as shown. |
| `functions` | array, 1..n | yes | All entries are of the message's `inputType`. Batch here to respect the rate limit. |
| `functions[].deviceId` | string | yes | Device id that OptiCloud uses to find the machine. Equal to the connecting device, or a child id (section 8). Spell it `deviceId`; lowercase `deviceid` is also accepted in practice (Inferred). |
| `functions[].name` | string | yes | Meaning depends on the type (table below). Empty string for `Heartbeat`. |
| `functions[].value` | string | yes | **Always a string.** Numbers have been accepted from some senders, but the backend DTO type is string (Verified). |
| `functions[].time` | string, ISO 8601 | yes | **Event time.** This is the time OptiCloud registers. It may be earlier than the envelope `time` (back-dating is allowed). |
| `functions[].type` | string | Telemetry only | `"1"` integer, `"2"` decimal, text: see [telemetry.md](../data/telemetry.md). |
| `functions[].e` | string | BatchSetting only, optional | Expected speed, units per hour. Synonym: `expectedSpeed`. |
| `functions[].totalAmountToProduce` | string | BatchSetting only, optional | Order quantity. Sent by gateways (OptiGateV2 sends `"0"`) (Verified); whether OptiCloud stores it is Unconfirmed ([O5](../reference/open-questions.md)). |
| `functions[].customFields` | array of `{n, v}` | BatchSetting only, optional | Order custom fields configured on the machine. |

JSON Schemas: [envelope.schema.json](../../schemas/iot-hub/envelope.schema.json) and one per type in [schemas/iot-hub/](../../schemas/iot-hub/).

### The five inputTypes

| `inputType` | `name` | `value` | Data doc | Schema |
|---|---|---|---|---|
| `MachineState` | `state` | `Runtime`, `Downtime`, `Stopped`, `Offline`, or a stop-reason text (max 80 chars: Verified for MCP, Inferred for IoT Hub) | [machine-states.md](../data/machine-states.md), [stop-causes.md](../data/stop-causes.md) | [machine-state.schema.json](../../schemas/iot-hub/machine-state.schema.json) |
| `PartCounter` | counter internal name, e.g. `Counter` | delta since last message; negative = rejects | [counters.md](../data/counters.md) | [part-counter.schema.json](../../schemas/iot-hub/part-counter.schema.json) |
| `Telemetry` | lowercase parameter identifier | measured value; plus `type` | [telemetry.md](../data/telemetry.md) | [telemetry.schema.json](../../schemas/iot-hub/telemetry.schema.json) |
| `BatchSetting` | order / batch / unit number (not empty) | `startBatch` | [orders-and-batches.md](../data/orders-and-batches.md) | [batch-setting.schema.json](../../schemas/iot-hub/batch-setting.schema.json) |
| `Heartbeat` | `""` | `"0"` | this page, section 11 | [heartbeat.schema.json](../../schemas/iot-hub/heartbeat.schema.json) |

## 5. Timestamps

- Send **UTC with `Z` and millisecond precision**: `2026-11-25T08:30:00.123Z`. This is what the official tester sends (Verified). OptiGateV2 sends 7 fractional digits (`.0000000Z`), which is also accepted (Verified).
- Offsets such as `+01:00` are accepted (Verified, older OptiGateV2).
- Do **not** send naive local time without zone (`2025-12-05T07:27:18.327`). Some senders do, but how it is interpreted (UTC or factory time zone) is Unconfirmed.
- `functions[].time` is the event time. Do not send it in the future.
- Keep the clock in sync with NTP. Router clocks drift by minutes (Verified, OptiGateV2 corrects with an NTP offset).

## 6. Duplicates and identical timestamps

- Two messages for the same device and counter with the **identical** timestamp may be dropped as duplicates (Verified comment in `DemoMachineWebJob`: "if the message with the scrap counter has the same timestamp as the others, it won't be registered"). The exact dedup key is Unconfirmed.
- Give every message a distinct event time (ms resolution). When you send good parts and rejects for the same moment, set the reject entry **1 s earlier** (that is what the demo simulator does).
- QoS 1 is at-least-once, so the hub can see a message twice after a reconnect. Counters are deltas, so a real duplicate would double count unless the backend dedups it. Keep a persisted "sent" watermark (count sent so far) like the gateways do, and resend the same message (same timestamp) on retry, never a new one.

## 7. Rate limit and batching

- **At most 1 message per 5 s per device** (connection). "Faster senders are throttled or disabled" (Verified, tester README and OptiGateV2 comments). Where it is enforced (IoT Hub quota or backend) is Unconfirmed.
- To send more data, **batch**: one message can carry many `functions[]` entries of the same `inputType` (for example `Counter` and `Meter`, or 20 telemetry tags) (Verified).
- Different `inputType`s need separate messages. Queue them and send one every 5 s.
- Send `MachineState` **on change only**. Aggregate counters and send every 5–60 s. Send telemetry no faster than you need (30–60 s is typical).
- The reference sender [iot_hub_sender.py](../../examples/python/iot_hub_sender.py) has a client-side limiter that keeps entries in FIFO order and merges a new entry only into the last queued message of the same type, so an order start is never overtaken by later counts.

## 8. Child (proxy) devices

One IoT Hub connection may report for several machines (Verified in production: one OPC-UA gateway sends for `RP01004-0`, `RP01004-6`, `RP01004-9`).

- The connecting device (for example `OG01023`) is the "proxy master". Machines are paired with platform devices named `<master>-<n>` (for example `OG01023-0`), whose platform record points to the master (`proxyDeviceId`) (Verified, OptiCore).
- Connect, sign the token and build the topic with the **master** id. Put the **child** id in `functions[].deviceId`.
- Whether a child also needs its own IoT Hub identity is Unconfirmed ([I6](../reference/open-questions.md); OptiCore wording suggests platform-only). Ask OptiPeople which ids to use; they create both.

## 9. Acknowledgement and errors

| Signal | Meaning |
|---|---|
| CONNACK 0 | Connected. |
| CONNACK 4 / 5 | Bad username/password: wrong key, expired token, wrong `sr`, or wrong username format. |
| Connection refused / closed right away | Device disabled or deleted in IoT Hub, or throttled. |
| PUBACK | IoT Hub accepted and stored the message. **Not** a confirmation that OptiCloud matched it to a machine, counter or parameter. |
| No PUBACK within ~20 s | Treat as failed; reconnect and resend the same message. |

There is **no application-level ack** and no error message back over MQTT. Data that names an unknown counter, telemetry parameter or stop cause is accepted by the hub and nothing reports it back. Unknown telemetry is then dropped (Inferred, one field log). An unknown stop-cause text is auto-created as a new stop cause, matched case-insensitively and not trimmed (Verified live 2026-12-17, S1; see [stop-causes.md](../data/stop-causes.md)). What happens to unknown counters (I1) is still Unconfirmed. Always verify end to end: [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

Reconnect with backoff (for example 5 s, doubling to 2 min). Buffer messages while offline and send them in order with their original event times.

## 10. Device twin: the stop timer

OptiCloud pushes device configuration through the device twin (Verified, OptiGateV2):

1. The device sends `$iothub/twin/GET/?$rid=<n>` and subscribes to `$iothub/twin/res/#`.
2. The twin's `desired.deviceConfigurationURL` points to the machine's IO configuration JSON on OptiCloud (probably `api.optipeople.dk/api/Device/GetDeviceIOConfigurationJson/<id>`, Inferred).
3. In that JSON, `Outputs[].stateSignals[signalValue=="Downtime"].triggerTime` (ms) is the **stop timer**: how long the production signal must be absent before the machine counts as stopped. In the portal: Machine → IO Output → MachineState → Downtime "Activate after (ms)".

OptiGateV2 polls this every 5 minutes. A connector that decides running/stopped itself from raw signals should use the same debounce, or at least not flap faster than it. A connector that reads a clear state from the machine controller can ignore the twin. Twin desired properties also carry `heartbeatInterval` and `cloudRefreshInterval` (ms) (Verified). Cloud-to-device messages and direct methods are **not** used (Verified).

## 11. Heartbeat

```json
{"time":"2026-11-25T08:30:00.000Z","inputType":"Heartbeat",
 "functions":[{"deviceId":"<DEVICE_ID>","name":"","value":"0","time":"2026-11-25T08:30:00.000Z"}]}
```

Send one at startup and every **10 minutes** (Verified: all gateways and PLCs). It lets OptiCloud and OptiPeople support see that the connector is alive. Read back with `DataExport/GetHeartbeats` or the MCP tool `get_machine_status` ("last heartbeat").

## 12. BatchSetting (order start), in short

`BatchSetting` starts an order, batch or unit on the machine at `functions[].time`. `name` is the order number and must not be empty; `value` is `startBatch`; `e`, `totalAmountToProduce` and `customFields` are optional. There is no "end batch" message: the next batch replaces the current one. Full rules: [orders-and-batches.md](../data/orders-and-batches.md). Schema: [batch-setting.schema.json](../../schemas/iot-hub/batch-setting.schema.json).

```json
{"time":"2026-11-25T08:30:00.000Z","inputType":"BatchSetting",
 "functions":[{"deviceId":"<DEVICE_ID>","name":"9025410002","value":"startBatch","e":"100",
               "time":"2026-11-25T08:30:00.000Z","customFields":[{"n":"OrderNo","v":"9649952"}]}]}
```

## 13. Alternative transports

All of these deliver the same envelope to the same hub. Pick plain MQTT when you want few dependencies, the Azure SDK when you want reconnects and token renewal handled for you.

### Azure IoT device SDK, Python (`azure-iot-device`)

```python
import json, os
from azure.iot.device import IoTHubDeviceClient, Message

conn_str = (f"HostName=IotHubProdOptipeople.azure-devices.net;"
            f"DeviceId={os.environ['OPTI_DEVICE_ID']};SharedAccessKey={os.environ['OPTI_DEVICE_KEY']}")
client = IoTHubDeviceClient.create_from_connection_string(conn_str)  # MQTT by default
client.connect()
msg = Message(json.dumps(envelope))
msg.content_type = "application/json"
msg.content_encoding = "utf-8"
client.send_message(msg)  # blocks until PUBACK
```

Used in production by the OPC-UA RevPi gateway (Verified).

### Azure IoT device SDK, C# (`Microsoft.Azure.Devices.Client`)

```csharp
using Microsoft.Azure.Devices.Client; using System.Text;

var connStr = $"HostName=IotHubProdOptipeople.azure-devices.net;DeviceId={deviceId};SharedAccessKey={deviceKey}";
using var client = DeviceClient.CreateFromConnectionString(connStr, TransportType.Mqtt);
using var msg = new Message(Encoding.UTF8.GetBytes(json)) { ContentType = "application/json", ContentEncoding = "utf-8" };
await client.SendEventAsync(msg);
```

Used by the demo machine simulator (Verified). `TransportType.Amqp` also works with IoT Hub.

### HTTPS device-to-cloud

For senders that cannot keep a connection open (batch jobs, firewalls that block 8883):

```
POST https://IotHubProdOptipeople.azure-devices.net/devices/<DEVICE_ID>/messages/events?api-version=2021-04-12
Authorization: <SAS_TOKEN>
Content-Type: application/json

<envelope JSON>
```

HTTP 204 = accepted by the hub (standard IoT Hub behaviour). Seen in OptiPeople scripts (Verified, used by hand) and in an older Omron PLC library (Inferred: which PLCs still use it is Unconfirmed). The same rate limit applies.

### X.509 certificate authentication

One integration (a heartbeat sender) authenticates with an X.509 client certificate via `IoTHubDeviceClient.create_from_x509_certificate(hostname, device_id, x509)` (Verified). This needs OptiPeople to register the device with certificate auth. Treat it as possible on request, not standard; ask before you plan for it. DPS (Device Provisioning Service) is not used (Verified).

## 14. How OptiPeople provisions a device

You do not create devices yourself. OptiPeople does this (Verified, OptiCore onboarding):

1. Creates the device identity in IoT Hub with symmetric keys.
2. Creates the platform device in OptiCloud (`POST /api/Device/CreateDevice`; the platform refuses ids that do not exist in IoT Hub). Device ids are max 15 characters, like `OM00000`, `OG00000`, `RP00000` (fictitious).
3. Pairs the platform device with a machine (and creates child devices `<id>-<n>` for multi-machine connectors).
4. Configures the machine: part counters (internal names), telemetry parameters (lowercase identifiers), stop causes, IO configuration (stop timer).

The connector author receives:

| Item | Placeholder |
|---|---|
| Hub host | `IotHubProdOptipeople.azure-devices.net` |
| Device id (connecting / master) | `<DEVICE_ID>` |
| Device primary key **or** a pre-signed SAS token | `<DEVICE_PRIMARY_KEY>` / `<SAS_TOKEN>` |
| Child device ids per machine, if any | `<DEVICE_ID>-0`, `<DEVICE_ID>-1`, ... |
| Counter internal names, telemetry identifiers, stop-cause names per machine | from OptiPeople or the portal |

See [connector-checklist.md](../guides/connector-checklist.md) for the full handover list.

## 15. Legacy "Output" format (do not use)

A 2018 gateway sent:

```json
{"inputType":"Output","DeviceId":"<DEVICE_ID>","functions":[
  {"outputName":"<output>","friendlyName":"<name>","timeStamp":"<time>","value":"<value>"}]}
```

The backend still has a DTO for it (Inferred), but no current sender uses it. New connectors must use the envelope in section 4. You may also see internal endpoints `POST /api/DeviceMessage/ProcessEvent*` in the swagger; they are called by the ingestion pipeline and are not a supported entry point for connectors (Inferred).

## 16. Wire quirks seen in the wild (do not copy)

- Single-quoted pseudo-JSON (OptiGate v1 sends Python `str(dict)`); it is apparently accepted, but send real JSON.
- Trailing NUL bytes from PLC string buffers. Send the exact length.
- Trailing spaces in order numbers. Trim them.
- Numbers instead of strings in `value`. Send strings.

## Sources

- `Optipeople.mqqt.tester/README.md`, `opti_mqtt_tester.py`, `app/src-tauri/src/lib.rs`, `app/ui/app.js`
- `OptiGateV2/azureconnection/azureConnection.go`, `OptiGateV2/main.go`, `OptiGateV2/deviceconfig/deviceconfig.go`, `OptiGateV2/iomode/messages.go`, `OptiGateV2/opcua/detector.go`, `OptiGateV2/TODO.md`
- `optigatev2.ultralight/README.md`, `optigatev2.ultralight/CLAUDE.md`
- `OptiGate/OptiGate/OptiGateIO.py`
- `OPCUA/IoTHubClient.py`
- `DemoMachineWebJob/DemoMachineWebJob/Machine.cs`
- `Optigate-old/communication/mqtthandler.cpp`
- `optipeople.core/src/lib/onboarding/iothub.ts`, `platform.ts`, `sas-renew.ts`; `optipeople.core/src/lib/devices/proxy-pairs.ts`, `stop-time.ts`
- `device.monitor/README.md`, `device.monitor/app/api/ingest/route.ts`
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md`
- `Docs/Scripts/OptiPy/MachineState.py` (HTTPS D2C), a customer bridge to a maintenance system (X.509)
- The OptiPeople swagger (see [openapi/README.md](../../openapi/README.md)) (`ProcessEventOmronDTO`, `ProcessEventDTO`)
