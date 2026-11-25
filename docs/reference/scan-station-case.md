# Scan stations writing to lists: worked example

> How a manufacturer's scan stations write scans, documents and machine orders into OptiCloud, and what a new connector should copy from it. The customer is not named; the design and the lessons are what matter.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](open-questions.md))

## TL;DR for agents

- A manufacturer with barcode scanner stations on an assembly line runs the most complete REST connector in production. The code lives in a customer project repo (scan-station integration), read at its 2026-11-23 state. (Verified)
- The **only writer** is the **station app** (WPF, .NET 10). It logs in as a normal OptiCloud user with the password grant and writes into the **list module**: one list for scan events, one list for order PDFs. (Verified)
- It also keeps each station's OptiCloud **machine** on the element in progress with `SetOrderToMachine` (read first, set only on change) and adds order custom fields with `ExternalSetPartOrder`. (Verified)
- The **web portal** (Next.js on Vercel) uses the integration's service account **read-only**: it copies list rows and PDFs into its own Supabase read model. It never writes to OptiCloud. (Verified)
- No IoT Hub, counters, telemetry, machine states or stop causes come from this connector, so the stations get order time but no OEE. (Verified)
- Copy: the ensure-list routine, client-UUID key + lookup on refusal, the disk outbox with error classes, row-first file uploads, and "desired state, read before write" for machine orders.

---

## Architecture

```
 Barcode scanners (7)                                         OptiCloud (api.optipeople.dk)
       │                                                     ┌───────────────────────────────┐
       ▼                                                     │ Lists (MasterData)            │
 Station app (WPF, central PC) ── password grant, Bearer ──► │   StationScans                │
   • outbox on disk                                          │   OrderDocuments + files      │
   • scan → row                                              │ Machines (one per station)    │
   • PDFs from a file share → row + Blob                     │   current order (SetOrderTo-  │
   • element in progress → machine order                     │   Machine, ExternalSetPartOrder)│
       ▲                                                     └──────────────┬────────────────┘
       │ polls StationScans every 5 s                                       │ read only
 Station app (viewer PCs) ◄─────────────────────────────────────────────────┤ (service account)
                                                                            ▼
                                                        Web portal (Next.js, Vercel crons)
                                                          → Supabase read model (raw.scans, documents)
                                                          → the customer's report pages
```

- **Station app**: one central PC with 7 handheld barcode scanners (one per station) in Scan mode; other PCs in Viewer mode. Auto-updates from a public releases repo (release notes are empty; history lives in git). Setup screen: API URL, username, password, account id, mode, and per station the scanner, the OptiCloud machine (picked from `Machine/GetByAccountId`), "max in progress", documents folder. (Verified)
- **Web portal**: Vercel crons copy list rows and PDFs into Supabase and build reports. OptiCloud stays the single source of truth. (Verified)
- Whether the station PCs run as the same service account in production is Unconfirmed; the live write tests used it.

## Channels used

| # | Call | Who | Direction | What |
|---|---|---|---|---|
| 1 | `MasterData/GetTables`, `CreateTable`, `GetColumns`, `AddColumn` | station | write | Ensure the two lists. |
| 2 | `MasterData/CreateRow`, `UpdateRow`, `GetRow`, `GetRowsPaged` | station | write + read | Scan rows, document rows. |
| 3 | `MasterDataBlob/Upload`, `Get` | station | write + read | Order PDFs. |
| 4 | `RealtimeDashboard/GetCurrentOrderActiveByMachineId`, `SetOrderToMachine` | station | read + write | Machine's current order. |
| 5 | `PartOrderNumber/ExternalSetPartOrder`, `Machine/Get/{id}` | station | write | Order custom fields (factory from the machine). |
| 6 | `User/GetCurrentUser`, `Machine/GetByAccountId/{accountId}` | station, portal | read | Account id, machine names. |
| 7 | `MasterData/GetTables` (also `includeHidden=true`), `GetRowsPaged`, `MasterDataBlob/Get` | portal (service account) | read only | Sync into Supabase. |

All on the main API with a Bearer token. No External API, no MCP, no IoT Hub.

## The two lists

Both are created by code on first connect (Ensure: find by name, create, add missing columns, cache id, re-ensure on 404). See [master-data-lists.md](../data/master-data-lists.md#ensure-a-list-idempotent).

### `StationScans` ("Station scans")

Description: "Scan in and out at the stations. Written by the station app." One row per scan In or Out. (`ScanEvent.cs`, Verified)

| name | friendlyName | dataType | flags | Meaning / example |
|---|---|---|---|---|
| ScanId | Scan id | 0 String | unique, key | UUID made by the client: the idempotency key |
| Barcode | Barcode | 0 String | | 12 digits, `058556050103` |
| OrderNo | Order no. | 2 Int | | `58556` |
| Position | Position | 2 Int | | `5` |
| SubPosition | Sub-position | 2 Int | | `1` |
| Piece | Piece | 2 Int | | `3` |
| Station | Station | 0 String | | `Station 10`, `Packing` |
| StationNo | Station no. | 2 Int | | 1-7 |
| StationKind | Station kind | 0 String | | `Assembly` / `Packing` |
| MachineId | Machine id | 0 String | | OptiCloud machine GUID, or `""` |
| Direction | Direction | 0 String | | `In` / `Out` |
| ScanTime | Scanned | 3 DateTime | | UTC ISO 8601, client time |
| DurationSec | Duration (s) | 2 Int | | On Out only; **omitted** (not null) on In |
| Device | PC | 0 String | | Windows machine name |

No column is required. (The production list uses local-language friendly names; any text works.)

```http
POST /api/MasterData/CreateRow/<TABLE_ID>
Authorization: Bearer <access_token>
Content-Type: application/json

{ "values": {
  "ScanId": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  "Barcode": "058556050103",
  "OrderNo": 58556, "Position": 5, "SubPosition": 1, "Piece": 3,
  "Station": "Station 10", "StationNo": 1, "StationKind": "Assembly",
  "MachineId": "22222222-3333-4444-5555-666666666666",
  "Direction": "Out",
  "ScanTime": "2026-11-10T07:05:09.0000000Z",
  "DurationSec": 1832,
  "Device": "STATION-PC01" } }
```

Barcode acceptance before anything is written: 12 digits starting with 0, order ≥ 58000 (or older with its PDF present), ≤ newest known + 1000. This keeps retail EAN/UPC codes out. (`Barcode.TryParseScan`, Verified)

### `OrderDocuments` ("Order documents")

One row per ERP order PDF from a network file share, named `[prefix_]<order>_<yyyyMMdd>.pdf`. (`OrderDocumentUpload.cs`, Verified)

| name | friendlyName | dataType | flags | Meaning / example |
|---|---|---|---|---|
| FileName | File name | 0 String | required, unique, key | `58721_20261022.pdf` |
| OrderNo | Order | 2 Int | | `58721` |
| Prefix | Prefix | 0 String | | a short letter prefix, or `""` |
| PrintDate | Print date | 3 DateTime | | `2026-10-22T00:00:00Z`; omitted if unknown |
| File | File | 8 Blob | | `{ name, contentType, reference }` |
| SizeBytes | Size (bytes) | 2 Int | | `11533` |
| Sha256 | SHA-256 | 0 String | | hex |
| Device | Device | 0 String | | PC that claimed the upload |
| ClaimedAt | Claimed | 3 DateTime | | UTC `yyyy-MM-ddTHH:mm:ssZ`, corrected for server clock skew from the `Date` header |

Flow per new PDF (several PCs may see the same file):

1. `CreateRow` **without** the file. The unique `FileName` lets exactly one PC win.
2. `POST /api/MasterDataBlob/Upload/{tableId}` (multipart `file`, `application/pdf`, 60 s timeout) → `{ name, contentType, reference }`. The reference is persisted locally (`document-uploads.json`) until attached.
3. `UpdateRow` with `File` = that object, plus `SizeBytes` and `Sha256`.

Take-over: a row without a file is finished by its `Device`. When `ClaimedAt` is over 1 hour old, any PC may re-claim: `UpdateRow` `Device` + `ClaimedAt`, wait 2-10 s, read back, go on only if its own name is still there. Files: printed in the last 60 days, written ≥ 2 minutes ago, start with `%PDF-`, end with `%%EOF`, ≤ 50 MB; 1 s pause between uploads; every 5 minutes + 0-60 s jitter.

## Orders on machines

Rule: **a machine's order = the element in progress at its station** (the latest In if several), else none. (`MachineOrders.cs` and the project's design notes, Verified)

- Each physical element is its own OptiCloud order: the **full 12-digit barcode** is the order number, so each element's time is its own.
- Set:
  ```http
  POST /api/RealtimeDashboard/SetOrderToMachine
  { "machineId": "22222222-3333-4444-5555-666666666666", "number": "058556050103", "expectedSpeed": 0 }
  ```
  `number: ""` clears (switches to the hidden default order). Unknown numbers are created in the machine's factory as `identifierType 0` (Batch Number). Server time. Always HTTP 200; errors in the envelope.
- **Not idempotent**, so the station treats it as **desired state**: read `GET /api/RealtimeDashboard/GetCurrentOrderActiveByMachineId?machineId=` first; set only if different; let the desired state settle 3 s before acting; never set while the current state is unknown; after a failed set, read again before anything else. Late or replayed scans never replay order sets.
- "No order" reads two ways: never-set machine = all-zero GUIDs and `number: null`; cleared = `isDefaultPartInfo: true` and `number: ""`. Empty `data` = unknown.
- Custom fields (ignored by `SetOrderToMachine`), sent after the set:
  ```http
  POST /api/PartOrderNumber/ExternalSetPartOrder
  { "factoryId": "33333333-4444-5555-6666-777777777777", "partOrderNumber": "058556050103",
    "customFields": [ { "label": "Order", "text": "58556" }, { "label": "Position", "text": "5" },
                      { "label": "Sub-position", "text": "1" }, { "label": "Piece", "text": "3" },
                      { "label": "Scanned in", "text": "2026-11-10 08:05:09" } ] }
  ```
  Upserts by label (idempotent), does not touch the run. `factoryId` from `GET /api/Machine/Get/{machineId}`, cached per machine. `Scanned in` is local time without offset (a display field). Queue per machine, max 20, newest fields per order win; never for a clear.
- **OptiPeople leads.** If someone changes the order on the dashboard (two verify reads 5 s apart agree), the station ends the element with an Out scan and does not set it back.

## Outbox and retry

(`Outbox.cs`, `OptiCloudException.cs`, `ScanJournal.cs`, Verified)

- One JSON file per scan (`<ticks>-<ScanId>.json`), written via `.tmp` + write-through + move. Sent oldest first. Plus a 3-day JSONL journal. Nothing lost on restart or power cut.
- Backoff 2, 5, 15, 30, then every 60 s. Wrong password: 15 minutes (document loop: 1 hour). A new scan or a network change cuts the wait only when the last failure was "unreachable".
- Error classes:
  - **rejected**: 4xx except 401/403/408/429, or `errors` with a 200 → look up `ScanId` (keyword search + exact match, then rows from 1 minute before `ScanTime`); found = already sent. Else count. **3 identical refusals in a row** → `outbox\failed`. `failed` is re-queued once on every start.
  - **auth**: 401 after one refresh, or 403 → keep and retry; the status line says OptiCloud refuses the user (access).
  - **404 on `CreateRow`** → the list was deleted: Ensure again, retry once.
  - **network / 5xx / timeout** → retry.
- Timeouts: 15 s JSON, 60 s upload (portal: 20 s JSON, 30 s blob, 10 s login).
- Late data is fine for lists (rows carry client `ScanTime`); machine orders are server-stamped, so never replayed.
- Clocks: status ages on a monotonic clock; server clock skew from the `Date` header for `ClaimedAt`.

## Schedules

| Job | Interval |
|---|---|
| Station outbox sender | continuous, event-driven |
| Station poll of `StationScans` | 5 s (10-minute window; full 36 h every 12th poll) |
| Station machine names | 5 min |
| Station machine-order verify | 5 s per machine in step |
| Station PDF upload | 5 min + 0-60 s jitter |
| Portal `/api/cron/sync` | every minute, 45 s budget, deep run every 5 min (36 h floor) |
| Portal `/api/cron/reconcile` | daily 02:30, 45-day window; a deletion needs 2 agreeing passes |
| Portal `/api/cron/snapshot` | monthly, 1st at 02:15 |

## Auth and credentials

- Password grant, JSON body; refresh with `username`; renew 60 s early; single-flight refresh; 15-minute shared wrong-password backoff. Details: [service-account.md](../guides/service-account.md).
- Station: username, API URL, account id in a settings JSON; password encrypted with DPAPI (CurrentUser) in a `password.bin` under the app's `%LOCALAPPDATA%` folder. HTTPS only; a saved password is reused only for the same API URL and username.
- Portal: Vercel env `OPTICLOUD_SERVICE_USER`, `OPTICLOUD_SERVICE_PASSWORD`, an account-id variable, `OPTIPEOPLE_API_URL`; token cached in process memory and in a private Postgres row so serverless instances share it and the login backoff.
- No Key Vault. A non-expiring service credential has been requested from the backend owner (Unconfirmed).

## Lessons learned

1. **`ItemScan` did not fit**: it needs an Items row per element, has no client time and no direction. A list did. See [items.md](../data/items.md).
2. **Lists work as an event store** for a few thousand rows a day, with client time, so late sends are correct. Volume suitability is not confirmed by the backend owner.
3. **Hidden lists**: the station reads `GetTables` without `includeHidden`, so a hidden `StationScans` would make it create a second one. The portal reads both. New connectors must check both.
4. **Keyword search is fuzzy**: always confirm an exact match, and keep a fallback read.
5. **No date filter, unreliable sort**: read newest first with a page cap and detect unsorted pages.
6. **Row first, then file**: orphan uploads can never be deleted; deleting the list deletes the files.
7. **`SetOrderToMachine` is not idempotent**: read before write, desired state only.
8. **Custom fields go per order** with `ExternalSetPartOrder`. Per-machine custom fields (`UpdateMachineOrderCustomFieldValues`) write but cannot be read back. `PartOrderNumber/Update` is a full replace.
9. **Some reads are unreliable**: `Machine/GetByPage.currentOPNumber`, `PartOrderNumber/GetByPage?keyword=`, reports on machines without an active shift.
10. **No IoT, no OEE**: stations get order time but no running signal or counters.
11. **One order per machine**: parallel work at a station makes order time approximate; two stations on one machine = setup mistake (last started wins).
12. **401/403 never lose data**: auth problems keep records queued and show a clear status.
13. **Error shapes are not documented**: the duplicate-key refusal is not recognisable, so the code looks the key up on any refusal.

## Sources

- A customer project repo (scan-station integration), read 2026-11-25 at its 2026-11-23 state:
  - station app cloud code: `OptiCloudClient.cs`, `ScanTable.cs`, `ScanEvent.cs`, `OrderDocumentUpload.cs`, `CloudDocumentSource.cs`, `MachineOrders.cs`, `Outbox.cs`, `OptiCloudException.cs`, `ScanJournal.cs`, `CloudSync.cs`
  - station settings and parsing: `SettingsStore.cs`, `StationSettings.cs`, `Barcode.cs`
  - web portal: `lib/sync/opticloud-service.ts`, `scans.ts`, `reconcile.ts`, `documents.ts`; `lib/paging.ts`, `lib/auth.ts`, `vercel.json`, `.env.example`
  - design notes on lists, order documents, machine orders (with a live test), the web portal and its read model
- The station app's public releases repo (releases `station-v1.0.x`, latest 1.0.34 on 2026-11-23)
