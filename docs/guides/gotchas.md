# Gotchas

> Every known sharp edge when sending data into OptiCloud, each as symptom → rule.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- HTTP 200 does not mean success: check `errors[]` on every REST answer (#1).
- `SetOrderToMachine` is not idempotent; part counters are deltas: a retry can corrupt data (#9, #19).
- Nothing reports an unknown name: telemetry is dropped (Inferred), counters are Unconfirmed; use lowercase telemetry names (#21, #22).
- Max 1 IoT message per 5 s per device; identical timestamps can be dropped (#25, #20).
- Lists: check hidden lists before creating; orphan files can never be deleted (#33, #36).
- Several documented-looking paths do not exist (`/api/external/*`) and the swagger is behind an IP wall (#50, #51).

Numbers are stable IDs: refer to them as "gotcha #n". Never renumber; a new entry gets the next free number.

---

## REST, auth and envelope

1. **200 with errors.** *Symptom:* HTTP 200, but nothing was stored. *Rule:* every answer except login is `{ data, errors, meta }`; treat a non-empty `errors` as a failure on any status. Entries may be `{title, message}` objects or plain strings. (Verified)
2. **Login is not enveloped.** *Symptom:* your generic parser finds no `data` in the login answer. *Rule:* login returns `{ access_token, refresh_token, expires_in, user_name }` at top level; success only if `access_token` is present. (Verified)
3. **Bad login has three shapes.** *Symptom:* a wrong password reported as "unexpected", or a proxy page reported as "wrong password". *Rule:* 400, 401, or 200-with-`errors` = bad credentials; 200 with neither token nor `errors` = unexpected answer. (Verified)
4. **Login body is JSON; refresh needs `username`.** *Symptom:* 400 on login or refresh. *Rule:* send `application/json`, not form data; include `username` in the refresh grant. (Verified)
5. **Lockout risk.** *Symptom:* a retry loop with a wrong password locks the user. *Rule:* after a wrong password, no logins for 15 minutes across all processes; persist the "blocked until" time. (Verified practice; lockout policy Inferred)
6. **Do not decode the JWT.** *Symptom:* code breaks when claims change. *Rule:* get identity and account from `GET /api/User/GetCurrentUser`; fall back to a configured account id if refused. (Verified)
7. **401/403 are about the user.** *Symptom:* good records dead-lettered during an access problem. *Rule:* keep and retry the record; alert a human. Read-only users get 403 on `CreateRow`. (Verified)
8. **No client-credentials grant on the main API.** *Symptom:* searching for an API key or OAuth client for server-to-server. *Rule:* use a dedicated service-account user ([service-account.md](service-account.md)), or the External API access code. (Verified by spec)

## Orders

9. **`SetOrderToMachine` is not idempotent.** *Symptom:* order time split into many short runs. *Rule:* read `GET /api/RealtimeDashboard/GetCurrentOrderActiveByMachineId?machineId=` first and call only when the number differs; never replay old calls; after a failed set, read again before anything else. (Verified live)
10. **`SetOrderToMachine` uses server time.** *Symptom:* late sends start orders at the wrong time. *Rule:* treat it as "desired state now". For a past start use External `SetMachinePartInformation` with `timeOfOccurence` (back-dating behaviour Unconfirmed) or IoT `BatchSetting`. (Verified)
11. **Unknown order numbers are auto-created as "Batch".** *Symptom:* orders appear with `identifierType 0` (Batch Number). *Rule:* expected; "batch" is only an identifier type, there is no batch entity. (Verified live)
12. **"No order" is not "no order".** *Symptom:* clearing an order leaves a blank order running. *Rule:* `number: ""`/null/absent switches to a hidden default order (`isDefaultPartInfo: true`); a machine never returns to "no order at all". A never-set machine reads all-zero GUIDs and `number: null`; an empty `data` means "unknown", not "none". (Verified)
13. **`SetOrderToMachine` ignores custom fields.** *Symptom:* fields sent with the order are missing. *Rule:* send them separately with `ExternalSetPartOrder` after the order exists. (Verified)
14. **Custom-field shapes differ per endpoint.** *Symptom:* fields silently missing. *Rule:* `SetMachinePartInformation` uses `{name, value}`; `ExternalSetPartOrder` uses `{label, text}`; IoT `BatchSetting` uses `{n, v}`. (Verified)
15. **Machine custom fields must exist first.** *Symptom:* `BatchSetting`/`send_order` custom fields ignored. *Rule:* configure them on the machine in the portal before sending. (Verified in tool description)
16. **`PartOrderNumber/Update` is a full replace.** *Symptom:* other fields reset after an update. *Rule:* prefer `ExternalSetPartOrder` (upserts by label); if you must use `Update`, send the full current object. (Verified)
17. **Per-machine order custom fields cannot be read back.** *Symptom:* values written with `UpdateMachineOrderCustomFieldValues` never show in reads. *Rule:* use the per-order `customFieldItems` (via `ExternalSetPartOrder`). (Verified)
18. **Some reads lie or fail.** *Symptom:* `Machine/GetByPage.currentOPNumber` stale; `PartOrderNumber/GetByPage` ignores `keyword`; report endpoints return empty/400/500 on a machine without an active shift. *Rule:* read the current order with `GetCurrentOrderActiveByMachineId` (main) or `Report/CurrentUnitInformation` (External). (Verified)

## IoT Hub messages

19. **Counters are deltas.** *Symptom:* counts explode after a reconnect or a duplicate. *Rule:* send units since the last message, never running totals; keep a persisted "sent" watermark; QoS 1 can duplicate. (Verified)
20. **Reject timestamp collision.** *Symptom:* a reject (`-1`) sent with the same timestamp as the good count is not registered. *Rule:* give every message a distinct timestamp (the demo sender puts rejects 1 s earlier). Exact dedup key Unconfirmed. (Verified comment)
21. **Unknown names give no error.** *Symptom:* hub accepts the message, nothing shows up. *Rule:* counter `name` must equal the counter's internal name; telemetry `name` must exist in the machine's telemetry configuration. Read them from the API before sending. (Telemetry dropped: Inferred, one field log. Counters: Unconfirmed, I1. Stop-cause texts are the exception: they are auto-created, see 30; Verified 2026-12-17, S1)
22. **Telemetry names must be lowercase.** *Symptom:* uppercase identifier never shows; the old portal silently fails to save it. *Rule:* lowercase identifiers only. (Inferred, one field log)
23. **Telemetry text type code conflicts.** *Symptom:* text telemetry not stored. *Rule:* numbers use `"type": "2"` (decimal) or `"1"` (integer); for text, `"3"` (tester) vs `"0"` (OptiGateV2, portal) is Unconfirmed: test both on a test machine.
24. **Telemetry latency.** *Symptom:* "nothing arrives" during the first minutes. *Rule:* telemetry took 5-7 minutes to appear in one project; counters appear at once. Wait before debugging. (Inferred, one field log)
25. **Rate limit 1 message / 5 s per device.** *Symptom:* device throttled or disabled. *Rule:* batch values into one message's `functions[]`; send counters every 5-60 s; never one message per register. (Verified policy; enforcement point Unconfirmed)
26. **Timestamps without zone.** *Symptom:* events shifted by 1-2 hours. *Rule:* always UTC with `Z`. Naive local times are accepted but their meaning is Unconfirmed; local time with a fake `Z` (a known demo bug) is plainly wrong. (Verified)
27. **Values as strings.** *Symptom:* parser differences between senders. *Rule:* send every `value` as a JSON string (`"10"`, `"1.23"`); numbers are tolerated but the DTO is string. (Verified)
28. **`deviceId` casing.** *Symptom:* confusion between `deviceId` and `deviceid` in examples. *Rule:* send `deviceId`; both work in practice, backend rule Unconfirmed. (Verified both accepted)
29. **`BatchSetting` name must not be empty.** *Symptom:* order start refused. *Rule:* `name` = the order number, never empty; there is no "end batch" message, a new batch replaces the old. (Verified)
30. **Stop reason text.** *Symptom:* new causes appear in the machine's stop-cause tree, or a stop with a reason lands as unregistered. *Rule:* send `Runtime`/`Downtime`, or a reason text ≤ 80 characters from a fixed set, trimmed and without NUL bytes, in the stop message itself. An unknown text is auto-created as an unplanned root cause; matching ignores case but not spaces; a reason sent in a separate message after `Downtime` was not attached. (Matching and auto-create Verified live 2026-12-17, S1; 80-char limit Verified for MCP, Inferred for IoT Hub)
31. **No application ack on MQTT.** *Symptom:* PUBACK received but data missing. *Rule:* PUBACK only means the hub accepted it; verify in the portal or via DataExport reads. (Verified)
32. **Device ids are short.** *Symptom:* device creation fails. *Rule:* max 15 characters; child devices are `<DEVICE_ID>-n`. Device identities are created by OptiPeople only. (Verified)
59. **Unmatched messages leave no trace.** *Symptom:* PUBACK received, nothing in OptiCloud, and no log to look in. *Rule:* OptiCloud keeps only processed results (Cosmos DB, `GetEventExport`), never the raw device messages. To see what was really sent, OptiPeople must watch the IoT Hub stream on a consumer group they own (for example `az iot hub monitor-events --consumer-group <THEIR_GROUP>`); also log every payload you send on the connector side. See [verify-and-troubleshoot.md](verify-and-troubleshoot.md) §1. (Verified)

## Master-data lists

33. **Hidden lists.** *Symptom:* a second list with the same name appears. *Rule:* look for your list with and without `includeHidden=true` before `CreateTable`. (Verified)
34. **Column names from the UI are kebab-case; reads are camelCase.** *Symptom:* values written under a guessed name are refused or lost; reads miss keys. *Rule:* read `name` from `GetColumns`; match keys case-insensitively. (Verified)
35. **Read shapes vary.** *Symptom:* parse errors on reads. *Rule:* `values` may be a JSON string; `dataType` may be a number or a name; paging uses `totalPage` or `totalPages`. (Verified)
36. **Orphan blobs.** *Symptom:* storage fills with files nobody can delete. *Rule:* row first, upload second, `UpdateRow` third; persist the reference before attaching; never upload what may not be kept. There is no delete-file endpoint. (Verified live)
37. **Permanent list delete deletes files.** *Symptom:* documents gone, also behind handed-out links. *Rule:* never permanently delete a list that holds real files; test on a throwaway list. (Verified live)
38. **`keyword` search is fuzzy.** *Symptom:* lookup finds the wrong row or none. *Rule:* use `keyword` to narrow, then check an exact match; have a fallback read. (Verified)
39. **No date filter; sort not guaranteed.** *Symptom:* missing recent rows, very slow reads. *Rule:* read newest first with a page cap, detect unsorted pages, read backwards from the last page. (Verified)
40. **No upsert on the main API.** *Symptom:* duplicate rows after retries. *Rule:* unique client key column + lookup on refusal, or External `ExternalCreateOrUpdateRow`. (Verified)
41. **Duplicate-key error shape unknown.** *Symptom:* code tries to parse "duplicate" from the message. *Rule:* don't; on any refusal, look the key up. (Unconfirmed)
42. **Column type and name are fixed; slots are limited.** *Symptom:* cannot fix a wrong column type; `AddColumn` refused. *Rule:* plan the schema; deleted columns keep their slot until `ReleaseDeletedColumns`; check `GetSlotUsage`. (Verified; max numbers Unconfirmed)
43. **External `ExternalGetTables` type enum is short.** *Symptom:* crash on `Link`/`Blob` or numeric types. *Rule:* accept unknown `dataType` names. (Verified doc lists only 7 names)

## Tasks

44. **`CreateBasicTask` with `description: null` → 500.** *Rule:* send `""` at least. (Verified)
45. **`TaskInstance/Update` is a full replace.** *Symptom:* assignee, subtasks or custom fields reset. *Rule:* read the instance and send every current value. (Verified)
46. **`CreateBasicTask` is not idempotent.** *Rule:* keep a local key → task id map. (Inferred)

## Other REST

47. **Manual state/counter endpoints use server time.** *Symptom:* back-filled data lands "now". *Rule:* `UpdateStateMachineManual`, `AddUnitManual`, `RejectPartCounter` are for humans; use IoT Hub or MCP for timed data. (Verified)
48. **`DeviceMessage/ProcessEvent*` is internal.** *Rule:* do not build on it without the backend owner's written OK. (Inferred)
49. **`RegisterAllPendingWaste` errors are not enveloped.** *Symptom:* 500 with a plain string. *Rule:* handle non-JSON error bodies. (Verified doc)
50. **Swagger is behind an IP wall.** *Symptom:* 403 "Access denied" on `/swagger`. *Rule:* ask OptiPeople for access or a current copy, and never commit a copy to a public repo; see [openapi/README.md](../../openapi/README.md). (Verified)
51. **Non-existent paths.** *Symptom:* 404 on `/api/external/machines`, `/api/external/oee`, `/api/external/telemetry`, `/api/external/lists/...`. *Rule:* these were guessed (one portal) or demo-only; they are in no swagger. Use only paths from the swagger or the External API Reference. (Verified absent)
52. **WorkOrder endpoints are not in the swagger.** *Rule:* `WorkOrder/*` is used by the backoffice but undocumented; do not use without the backend owner. (Verified absent)
53. **Opti code on the main host is untested.** *Rule:* send `Authorization: Opti` calls to `https://dataexport.optipeople.dk/api`, not `api.optipeople.dk`. (Unconfirmed)
54. **External API grants are per endpoint.** *Symptom:* 401/403 on one endpoint while others work. *Rule:* ask the account admin to grant that endpoint to your external application; telemetry endpoints also need the account's Telemetry feature. (Verified grants; exact status code Inferred)
55. **OptiCloud GUIDs are not strict UUIDs.** *Symptom:* validators reject real ids. *Rule:* validate the GUID shape, not RFC 4122 version bits. (Verified)

## Modelling

56. **`ItemScan` does not fit events.** *Rule:* use a master-data list for scans and items ([items.md](../data/items.md)). (Verified)
57. **One order per machine at a time.** *Symptom:* parallel work at a station makes order time approximate; two stations on one machine fight ("last started wins"). *Rule:* map one station to one machine; accept approximation for parallel work. (Verified)
58. **No IoT, no OEE.** *Symptom:* order time shows, OEE stays empty. *Rule:* OEE needs machine state and counters over IoT Hub; REST orders alone do not give OEE. (Verified)

## Sources

- A customer project repo (scan-station integration), see [scan-station-case.md](../reference/scan-station-case.md): station app `OptiCloudClient.cs`, `ScanTable.cs`, `MachineOrders.cs`, `Outbox.cs`; web portal `lib/sync/opticloud-service.ts`, `lib/auth.ts`; design notes on lists and orders
- `optipeople.qr/src/lib/optipeople.ts`, `optipeople.task.app/docs/api-contract.md`
- `optipeople.backoffice/src/app/core/models/master-data.models.ts`, `src/app/core/service/work-order.service.ts`
- `optipeople.vola/docs/Optipeople_External_API.pdf`
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md`, `Optipeople.mqqt.tester` README
- `DemoMachineWebJob/DemoMachineWebJob/Machine.cs`, `OptiGateV2` (`main.go`, `opcua/detector.go`), `OPCUA/IoTHubClient.py`
- An OptiCore project log of a customer OPC-UA connection (2026-11-20)
- `Docs/Scripts/Opti-Device-Monitor/README.md`, `optipeople.service` (`az iot hub monitor-events` on its own consumer group)
- A partner's machine portal (guessed `/api/external/*` paths), `optipeople.core/src/lib/onboarding/platform.ts`
