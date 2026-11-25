# Master data lists (the list module)

> How to create OptiCloud lists ("MasterData tables") from code and write, upsert, read and attach files to their rows.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- The list module is OptiCloud's generic store for customer data that has no first-class entity: products/items, ERP order headers, BOM lines, recipes, scans, quality results. UI name: **Lists**. API name: **MasterData**. (Verified)
- A list is a **table** with typed **columns** (types 0-8) and **rows** whose `values` map column `name` → value. (Verified)
- Two API surfaces. **Main API** (`https://api.optipeople.dk`, Bearer token from a [service account](../guides/service-account.md)) can create lists and columns, write rows and upload files. **External API** (`https://dataexport.optipeople.dk/api`, `Authorization: Opti <OPTI_ACCESS_CODE>`) can write and search rows, and has the **only real server-side upsert**: `ExternalCreateOrUpdateRow`. (Verified by spec and External API Reference; External row writes not yet used in production code)
- Create the list idempotently: find it by `name` **including hidden lists**, create it only if missing, then add each missing column. Do this once per process, single-flight. (Verified in the scan-station connector's code)
- Give every list a **client-made key column** (`isKey: true`, `isUnique: true`). On the main API, insert with `CreateRow`; on a refusal, look the key up and treat "found" as "already sent". (Verified in the scan-station connector's code)
- Files: **row first, then upload, then `UpdateRow`** with the Blob value. An uploaded file that no row points to can never be deleted. (Verified by live test 2026-11-11)
- Reading back: value keys may come back **camelCased**, `values` may be a **JSON string**, there is **no date filter**, and sort on a value column is not guaranteed. Page defensively. (Verified in the scan-station connector's code)
- Every response except login is `{ "data", "errors", "meta" }`, and **errors can come with HTTP 200**. Always check `errors`. (Verified)

---

## What it is in OptiCloud

The list module holds account-scoped tables that an admin can see and edit in the portal under **Lists** (backoffice `lists-workspace`). OptiCloud can report on them, and the MCP `query_data` tool reads them as the `lists` source (Inferred). Connectors use lists for any data that OptiCloud has no dedicated ingest for. See [items.md](items.md) for why products and items belong here.

Lists are **not** wired into OptiCloud's own orders, machines or stop causes. A list called `Orders` does not create orders. To put an order on a machine, use the order channels in [orders-and-batches.md](orders-and-batches.md). (Verified: the [scan-station connector](../reference/scan-station-case.md) keeps lists and machine orders as separate writes.)

### Data model

**Table** (a list). Belongs to one account. Fields as read back (backoffice `master-data.models.ts`, Verified):

| Field | Type | Notes |
|---|---|---|
| `id` | uuid | Use this in every row call. Cache it. |
| `accountId` | uuid | Owner account. |
| `name` | string | System name. Your code finds the list by this. Treat as case-insensitive. |
| `friendlyName` | string | Shown in the UI. Can be in the customer's language. |
| `description` | string | Free text. Say which integration writes the list. |
| `icon` | string or null | UI icon. |
| `folderId` | uuid or null | Optional folder (`MasterDataFolder/*`). |
| `isSystemManaged` | bool | Set on lists the platform owns (Inferred). Do not write to these. |
| `createdDate`, `updatedDate` | date-time | |
| `columns` | array | Present on some reads only. |

**Column** (Verified, same source):

| Field | Type | Notes |
|---|---|---|
| `id` | uuid | Needed for `UpdateColumn` / `DeleteColumn`. |
| `name` | string | The key used in row `values`. Pick it in code (PascalCase works). Lists made **in the UI** get a kebab-case name made from the friendly name (backoffice `toKebabCase`, Verified), so always read `name` from `GetColumns`; never guess it. |
| `friendlyName` | string | UI header. |
| `dataType` | int 0-8 (write) / int **or** string name (read) | See the type table. `GetColumns` may return `2` or `"Int"`: accept both. (Verified) |
| `sortOrder` | int | Display order. |
| `isRequired` | bool | Row must have a value. |
| `isUnique` | bool | No two rows may share the value (per column, not composite). |
| `isKey` | bool | Marks the row identity. `ExternalCreateOrUpdateRow` matches on the key columns. |
| `lookupTableId` | uuid or null | Lookup into another list. |
| `sqlTableName` | string or null | Lookup into a system table instead (see Lookup). |
| `displayColumn` | string or null | Which column of the lookup target the UI shows. |
| `configuration` | string or null | For Blob: a JSON-encoded array of allowed file extensions, e.g. `"[\".pdf\"]"`; null = any file type (backoffice, Verified). |

**Row** (Verified):

| Field | Type | Notes |
|---|---|---|
| `id` | uuid | Needed for `UpdateRow`, `GetRow`, `DeleteRow`. |
| `masterDataTableId` | uuid | External API calls it `tableId`. |
| `createdDate`, `updatedDate` | date-time | Server time. Useful when reading back. |
| `values` | object (sometimes a JSON string) | Column `name` → value. |

### Column types (`MasterDataColumnType`)

Sent as an integer in `AddColumn`. (Verified: swagger enum 0-8, names from backoffice and the scan-station connector's `ColumnType`.)

| Value | Name | UI label | Write as (JSON) | Example | Notes |
|---|---|---|---|---|---|
| 0 | String | String | string | `"058556050103"` | Use String for codes with leading zeros, ids from other systems and GUIDs. |
| 1 | Decimal | Decimal | number | `12.5` | |
| 2 | Int | Int | number (32-bit) | `58556` | Do not put values above 2,147,483,647 here. |
| 3 | DateTime | DateTime | ISO 8601 string, UTC with `Z` | `"2026-11-10T07:05:09Z"` | Always send UTC with `Z`. Time zone handling of values without a zone is Unconfirmed. |
| 4 | Bool | Bool | `true` / `false` | `true` | |
| 5 | Long | Long | number (64-bit) | `9007199254740991` | JavaScript loses precision above 2^53. If you need more, use String. |
| 6 | Lookup | Lookup | the target row's `id` as a GUID string | `"aaaaaaaa-bbbb-cccc-dddd-000000000101"` | Needs `lookupTableId` (another list) **or** `sqlTableName` (a system table), plus `displayColumn`. External API Reference: "a lookup row id as a GUID string" (Verified). For system tables the value is presumably that entity's id, e.g. a machine id (Inferred). |
| 7 | Link | Link | `{ "url": "...", "name": "..." }` | `{ "url": "https://erp.example/orders/58556", "name": "Order 58556" }` | Reads always return the object. Writes must send the object (backoffice, Verified). Set `name`; the UI uses the URL when it is empty. |
| 8 | Blob | Document | `{ "name", "contentType", "reference" }` | see [Files](#files-blob-columns) | `reference` comes from `MasterDataBlob/Upload`. A plain string is taken as the reference with null name and content type (Verified live). |

System tables a Lookup can point to via `sqlTableName` (backoffice `list-table-create.component.ts`, Verified; UI label in brackets): `Devices` (Connectors), `EntityTypes` (Entity Types), `Factories` (Groups), `Machines` (Entities), `PartOrderNumbers` (Part Order Numbers), `ShiftIdentifiers`, `TaskConfiguration` (Automation Tasks), `Users`.

Lookups make a connector harder: you must resolve the target row id before every write. For most connectors a plain String column holding the business key (item number, machine GUID) is simpler and good enough. Use a Lookup only when the customer wants the UI link.

The External API's `ExternalGetTables` documents `dataType` as a **string** enum with only `String, Decimal, Int, DateTime, Bool, Long, Lookup` (External API Reference p. 70, Verified). Link and Blob columns may still appear there; do not crash on unknown names.

### Keys and unique columns

- `isKey` says "this column identifies the row". `ExternalCreateOrUpdateRow` needs **at least one key column on the table** and a value for **every** key column in the body. (Verified: External API Reference #32)
- `isUnique` makes the server refuse a second row with the same value. The scan-station connector sets both `isKey` and `isUnique` on its id column, and relies on the refusal to stop duplicates. (Verified)
- Uniqueness is **per column**. For a composite identity (BOM line = parent + component + position), add one synthetic String key column such as `LineKey = "4711|1002|10"`. Whether several key columns combine into one composite key for `ExternalCreateOrUpdateRow` is Unconfirmed.
- The error a duplicate value produces (HTTP status, message) is **Unconfirmed**. Code must not parse it. Treat any refusal as "maybe a duplicate" and look the key up.

### Slot limits

Columns are stored in fixed physical slots per data type (a Link uses `Link1` + `LinkName1`, for example). So each list has a **maximum number of columns per type**. Deleted columns keep their slot until `POST /api/MasterData/ReleaseDeletedColumns/{tableId}`. Check with `GET /api/MasterData/GetSlotUsage/{tableId}` → `{ slotUsage: [{ dataType, used, deleted, available, max }], deletedColumns: [...] }`. (Verified: swagger + backoffice `SlotUsage`.) The actual `max` numbers are **Unconfirmed**. Keep lists narrow: put rarely used fields in one String column as JSON rather than adding many columns.

---

## Which channel can send it

| Channel | Can do | Auth | Recommendation |
|---|---|---|---|
| **Main API** `MasterData/*`, `MasterDataBlob/*` | Everything: create lists, add columns, create/update/read/delete rows, upload and read files | Bearer token of a service-account user ([service-account.md](../guides/service-account.md)) | **Use this to create lists and columns, and for files.** It is what the scan-station connector runs in production. |
| **External API** `MasterData/External*` | Read lists, create/update/upsert/delete/search rows. No list creation, no column creation, no file upload. | `Authorization: Opti <OPTI_ACCESS_CODE>` with the endpoints granted to that external application ([external-api.md](../channels/external-api.md)) | **Use `ExternalCreateOrUpdateRow` for row sync** once the list exists. It is the only server-side upsert. Not yet used by a production connector (Inferred to work as documented). |
| MCP | Reads lists (`query_data`, Inferred). No list writes. | OAuth user | Not for writing lists. |
| IoT Hub | Nothing. | | Not for lists. |

A common split: create the list and its columns once with the main API (at install, or on first start), then sync rows with the External API upsert. If you only have a service account, do everything with the main API and the key-plus-lookup pattern below.

---

## Main API (Bearer)

Base: `https://api.optipeople.dk`. Staging: `https://api-staging.optipeople.dk` (whether your customer's account exists there is Unconfirmed). All calls: `Authorization: Bearer <access_token>`, `Content-Type: application/json` (except the upload). (Verified)

| Method, path | Body / query | Returns `data` | Notes |
|---|---|---|---|
| `GET /api/MasterData/GetTables/{accountId}?includeHidden=true\|false` | | array of tables | Without `includeHidden=true` a hidden list is missing. See [ensure](#ensure-a-list-idempotent). |
| `GET /api/MasterData/GetTable/{id}` | | table | |
| `POST /api/MasterData/CreateTable/{accountId}` | `{ name, friendlyName, description, icon?, folderId? }` | the new table (`id`, `name`, ...) | |
| `PUT /api/MasterData/UpdateTable/{id}` | `{ friendlyName, description, icon, folderId }` | | `name` cannot change. |
| `DELETE /api/MasterData/DeleteTable/{id}` | | | Soft delete (Inferred). |
| `DELETE /api/MasterData/PermanentlyDeleteTable/{id}` | | | **Also deletes every file its rows point to**, even behind handed-out temp links (Verified live). |
| `GET /api/MasterData/GetColumns/{tableId}` | | array of columns | `dataType` number or name. |
| `POST /api/MasterData/AddColumn/{tableId}` | `{ name, friendlyName, dataType, isRequired, isUnique, isKey, lookupTableId?, sqlTableName?, displayColumn?, configuration? }` | | |
| `PUT /api/MasterData/UpdateColumn/{columnId}` | `{ friendlyName, sortOrder, lookupTableId, configuration }` | | **No type change, no rename.** A wrong type means a new column. |
| `DELETE /api/MasterData/DeleteColumn/{columnId}`, `.../PermanentlyDeleteColumn/{columnId}` | | | Slot stays used until `ReleaseDeletedColumns`. |
| `GET /api/MasterData/GetSlotUsage/{tableId}`, `POST /api/MasterData/ReleaseDeletedColumns/{tableId}` | | | See slot limits. |
| `POST /api/MasterData/CreateRow/{tableId}` | `{ "values": { ... } }` | the new row (`id`, ...) | Refused on a duplicate unique value. |
| `PUT /api/MasterData/UpdateRow/{rowId}` | `{ "values": { ... } }` | | **Partial**: only the given columns change (Verified in the scan-station connector's code, which relies on it). |
| `GET /api/MasterData/GetRow/{rowId}` | | row | |
| `GET /api/MasterData/GetRowsPaged/{tableId}?page=&pageSize=&Orderby=&IsAscending=&keyword=` | | `{ rows, count, totalPage (or totalPages), page, columns }` | Main read. `page` starts at 1. |
| `GET /api/MasterData/GetRows/{tableId}` | | all rows | Unpaged. Avoid on big lists. |
| `DELETE /api/MasterData/DeleteRow/{rowId}`, `.../PermanentlyDeleteRow/{rowId}` | | | What happens to the row's file is Unconfirmed. |
| `POST /api/MasterDataBlob/Upload/{tableId}` | `multipart/form-data`, one part named `file` | `{ name, contentType, reference }` | Stores the file. Makes **no** row. |
| `GET /api/MasterDataBlob/Get?path=<reference>` | | the file bytes (not enveloped) | Needs the Bearer token (401 without). |
| `GET /api/MasterDataBlob/GetTempUrl?path=<reference>&fileName=&contentType=&disposition=inline` | | a URL string | Read-only Azure Blob link, valid about 30 minutes, opens without login (Verified live). Do not log or store it. |
| `GET/POST/PUT/DELETE /api/MasterDataFolder/*` | `GetFolders/{accountId}`, `CreateFolder/{accountId}` ... | | Optional folders for tidiness. |

### Create a list (example)

```http
POST /api/MasterData/CreateTable/11111111-2222-3333-4444-555555555555
Authorization: Bearer <access_token>
Content-Type: application/json

{ "name": "AcmeItems",
  "friendlyName": "Acme items",
  "description": "Item master from Acme ERP. Written by the Acme ERP connector. Do not edit by hand." }
```

```json
{ "data": { "id": "aaaaaaaa-bbbb-cccc-dddd-000000000001", "accountId": "11111111-2222-3333-4444-555555555555",
            "name": "AcmeItems", "friendlyName": "Acme items", "description": "Item master from Acme ERP. ...",
            "icon": null, "folderId": null, "isSystemManaged": false,
            "createdDate": "2026-11-25T09:00:00Z", "updatedDate": "2026-11-25T09:00:00Z" },
  "errors": [], "meta": null }
```

(Response field set from backoffice models; exact envelope `meta` value varies: `null` or `{}`. Inferred.)

### Add a column (example)

```http
POST /api/MasterData/AddColumn/aaaaaaaa-bbbb-cccc-dddd-000000000001
Authorization: Bearer <access_token>
Content-Type: application/json

{ "name": "ItemNo", "friendlyName": "Item no.", "dataType": 0,
  "isRequired": true, "isUnique": true, "isKey": true }
```

A Lookup column into another list:

```json
{ "name": "Item", "friendlyName": "Item", "dataType": 6,
  "lookupTableId": "aaaaaaaa-bbbb-cccc-dddd-000000000001", "displayColumn": "ItemNo",
  "isRequired": false, "isUnique": false, "isKey": false }
```

A Blob column limited to PDFs:

```json
{ "name": "Drawing", "friendlyName": "Drawing", "dataType": 8,
  "configuration": "[\".pdf\"]", "isRequired": false, "isUnique": false, "isKey": false }
```

### Create a row (example)

```http
POST /api/MasterData/CreateRow/aaaaaaaa-bbbb-cccc-dddd-000000000001
Authorization: Bearer <access_token>
Content-Type: application/json

{ "values": {
    "ItemNo": "4711-020",
    "Description": "Side panel 600 mm",
    "Unit": "pcs",
    "StdCycleSec": 42.5,
    "Active": true,
    "SourceUpdatedAt": "2026-11-24T14:03:00Z",
    "ErpLink": { "url": "https://erp.example/items/4711-020", "name": "4711-020 in ERP" } } }
```

```json
{ "data": { "id": "aaaaaaaa-bbbb-cccc-dddd-000000000101", "masterDataTableId": "aaaaaaaa-bbbb-cccc-dddd-000000000001",
            "values": { "...": "..." } },
  "errors": [], "meta": null }
```

The scan-station connector reads only `data.id` and accepts a `data` that is not an object (then the id is unknown). Do the same. (Verified; full response shape Inferred.)

Rules for `values`:

- Keys are column `name`s. Match them case-insensitively when you build them from `GetColumns`.
- Omit a column to leave it empty. The scan-station connector omits `DurationSec` instead of sending `null` (Verified). Whether `null` clears a value on `UpdateRow` is Unconfirmed: to clear, prefer an empty string for String columns.
- A value must fit its column type. A wrong type is refused (External API Reference, Verified for External; Inferred for main).
- An unknown key: behaviour Unconfirmed. Run "ensure columns" before writing so every key exists.

### Update a row (partial)

```http
PUT /api/MasterData/UpdateRow/aaaaaaaa-bbbb-cccc-dddd-000000000101
Authorization: Bearer <access_token>
Content-Type: application/json

{ "values": { "Description": "Side panel 600 mm, oak", "SourceUpdatedAt": "2026-11-25T08:10:00Z" } }
```

Only `Description` and `SourceUpdatedAt` change. You need the row `id`, so you must look it up by key first (main API has no upsert).

### Read rows

```http
GET /api/MasterData/GetRowsPaged/aaaaaaaa-bbbb-cccc-dddd-000000000001?page=1&pageSize=500&Orderby=SourceUpdatedAt&IsAscending=false
Authorization: Bearer <access_token>
```

```json
{ "data": {
    "rows": [ { "id": "aaaaaaaa-bbbb-cccc-dddd-000000000101", "masterDataTableId": "aaaaaaaa-bbbb-cccc-dddd-000000000001",
                "createdDate": "2026-11-25T09:01:00Z", "updatedDate": "2026-11-25T09:05:00Z",
                "values": { "itemNo": "4711-020", "description": "Side panel 600 mm, oak", "active": true,
                            "erpLink": { "url": "https://erp.example/items/4711-020", "name": "4711-020 in ERP" } } } ],
    "count": 1834, "totalPage": 4, "page": 1, "columns": [ { "name": "ItemNo", "dataType": 0, "...": "..." } ] },
  "errors": [], "meta": {} }
```

Note `itemNo`, not `ItemNo`: keys may come back camelCased. (Verified in the scan-station connector's readers.)

---

## External API (Opti access code)

Base: `https://dataexport.optipeople.dk/api`. Header `Authorization: Opti <OPTI_ACCESS_CODE>` (preferred) or query `?access_code=<OPTI_ACCESS_CODE>`. The account comes from the code; there is no `accountId` parameter. Each external application is granted **specific endpoints** in the portal (Accounts → External API), so ask for exactly the ones below. (Verified: External API Reference, backoffice `external-api.service.ts`.) Whether `api.optipeople.dk` also accepts the `Opti` scheme is Unconfirmed: use the dataexport host.

| # | Method, path | Body | Returns `data` | Semantics |
|---|---|---|---|---|
| 37 | `GET /MasterData/ExternalGetTables` | | `[{ id, name, friendlyName, description, columns: [...] }]` | Lists with their columns, columns ordered by `sortOrder`. Use it to find `tableId` by `name`. Hidden lists: Unconfirmed. |
| 36 | `GET /MasterData/ExternalGetTable/{tableId}` | | one table | |
| 35 | `GET /MasterData/ExternalGetRows/{tableId}` | | `[{ id, tableId, values }]` | All rows, unpaged. |
| 32 | `POST /MasterData/ExternalCreateOrUpdateRow/{tableId}` | `{ "values": {...} }` | `{ id, tableId, values }` | **Upsert by key columns.** Body must include every key column; the table must have at least one. Existing match → update, else create. |
| 33 | `POST /MasterData/ExternalCreateRow/{tableId}` | `{ "values": {...} }` | `{ id, tableId, values }` | Insert. Keys must be existing column names; values must match types. At least one entry. |
| 39 | `PUT /MasterData/ExternalUpdateRow/{rowId}` | `{ "values": {...} }` | `{}` | Partial: "Only the columns supplied are updated; omitted columns are left unchanged." |
| 34 | `DELETE /MasterData/ExternalDeleteRow/{rowId}` | | `{}` | |
| 38 | `POST /MasterData/ExternalSearchRows/{tableId}` | `{ "values": { "col": "v" } }` | `[{ id, tableId, values }]` | Rows matching all given values (AND). Whether the match is exact and case-sensitive is Unconfirmed: check the returned values yourself. |

(# = endpoint number in the External API Reference.)

### Upsert (example)

```http
POST https://dataexport.optipeople.dk/api/MasterData/ExternalCreateOrUpdateRow/aaaaaaaa-bbbb-cccc-dddd-000000000001
Authorization: Opti <OPTI_ACCESS_CODE>
Content-Type: application/json

{ "values": { "ItemNo": "4711-020", "Description": "Side panel 600 mm, oak", "Active": true } }
```

```json
{ "data": { "id": "aaaaaaaa-bbbb-cccc-dddd-000000000101", "tableId": "aaaaaaaa-bbbb-cccc-dddd-000000000001",
            "values": { "ItemNo": "4711-020", "Description": "Side panel 600 mm, oak", "Active": true } },
  "errors": [], "meta": {} }
```

Safe to repeat: sending the same body twice leaves one row (per the Reference; not yet seen in a production connector, so verify on a test list first). Whether the update part replaces the whole row or only the given columns is **Unconfirmed**: always send the full row you want.

### Search (example)

```http
POST https://dataexport.optipeople.dk/api/MasterData/ExternalSearchRows/aaaaaaaa-bbbb-cccc-dddd-000000000001
Authorization: Opti <OPTI_ACCESS_CODE>
Content-Type: application/json

{ "values": { "ItemNo": "4711-020" } }
```

---

## Ensure a list (idempotent)

Run this on start, before the first write, in **one** place (single-flight: one call at a time per process). It is what the scan-station connector's `ScanTable.EnsureAsync` and `OrderDocumentUpload.EnsureAsync` do. (Verified)

1. **Find.** `GET /api/MasterData/GetTables/{accountId}`; match `name` case-insensitively. If not found, call again with `?includeHidden=true` and match again. (The scan-station web portal reads both; the station only reads non-hidden, which is the gotcha below.)
2. **Create if missing.** `POST /api/MasterData/CreateTable/{accountId}` with `name`, `friendlyName`, `description`. Use `data.id`.
3. **Columns.** `GET /api/MasterData/GetColumns/{tableId}`. For each column you need whose `name` (case-insensitive) is not there: `POST /api/MasterData/AddColumn/{tableId}`. Never delete or change existing columns from a connector.
4. **Check types.** If an existing column has the wrong `dataType` (number or name), stop and report it. Do not write; a human must fix the list.
5. **Cache** the table id per account. Re-run Ensure when a row call returns **404** (the list was deleted), then retry that write once. (Verified)

**Hidden-list gotcha.** `GetTables` without `includeHidden=true` does not return a hidden list. A connector that only checks visible lists will create a **second list with the same name**, and from then on writes may go to either. Always check hidden lists before creating. If you find a hidden list with your name, use it, and tell a human it is hidden. Whether the server refuses a duplicate list name is Unconfirmed; assume it does not.

**Two writers.** Two processes running Ensure at the same moment can both create the list. Run Ensure in one process (or at install time). If `GetTables` ever returns two lists with your name, stop writing and alert a human. (Recommendation, Inferred.)

**Rights.** Creating lists and columns needs a user allowed to create master data. A read-only user gets **403** on writes (the scan-station connector's fake server models `CreateRow` → 403 for "a user who may read but not write"; Verified as a test model, exact role names Unconfirmed). If you cannot get such a user, ask an OptiPeople admin to create the list by hand with the exact column names, types and flags from your spec, and run only steps 1, 3-check and 5.

---

## Idempotency

Retries happen: timeouts after the server already stored the row, crashes between "sent" and "marked as sent". Plan for every write to arrive twice.

### With the External API: upsert

`ExternalCreateOrUpdateRow` with all key columns in the body. Nothing else needed.

### With the main API: client key + lookup on refusal (scan-station pattern, Verified)

1. Give each record a **stable client key** before you queue it: the source system's id (item number, ERP order id) or, for events, a UUID you generate once and store with the event (`ScanId` in the scan-station case).
2. The key column is `isKey: true, isUnique: true`.
3. `CreateRow`. On success, done.
4. On a **refusal** (HTTP 4xx other than 401/403/404/408/429, or HTTP 200 with `errors`), look the key up:
   - `GET GetRowsPaged/{tableId}?keyword=<key>&page=1&pageSize=20` and check for a row whose key value **equals** your key exactly (case-insensitive key name; `keyword` is a fuzzy, undocumented search).
   - If not found, read the newest pages without `keyword` (the scan-station connector reads rows from 1 minute before the event time) and look again.
   - Found → the row is already there; mark the record sent.
   - Not found → a real refusal; count it (see dead-letter rule in [connector-checklist.md](../guides/connector-checklist.md)).
5. To **update** existing data (master data that changes), do the lookup first: found → `UpdateRow` with the row `id`; not found → `CreateRow`. Keep a local map key → row id to skip the lookup next time, and drop the entry on a 404.

The scan-station connector's error classes (`OptiCloudException.cs`, Verified): **auth** = 401 (after one token refresh) or 403 → keep the record, retry later, alert; **rejected** = other 4xx, or 200 with `errors` → lookup, then count refusals; **404 on CreateRow** → Ensure again, retry once; **transient** = network, timeout, 408, 429, 5xx → retry with backoff.

---

## Files (Blob columns)

Facts from the live test on 2026-11-11 (Verified):

- `POST /api/MasterDataBlob/Upload/{tableId}` stores a file and answers `data: { name, contentType, reference }`; `reference` looks like `masterdata/<accountId>/<tableId>/<uuid>.pdf`.
- The upload alone makes **no row**. The same file uploaded twice gives two references.
- **A file uploaded but never put in a row stays forever. There is no endpoint to delete a file.**
- **Permanently deleting the list deletes all its files**, also behind temp links already handed out.
- Not tested: size limit (the scan-station connector caps at 50 MB itself), file types other than PDF, what deleting or updating one row does to its file.

So the order is always: **row first, upload second, `UpdateRow` third.**

1. `CreateRow` **without** the file, with the key and metadata (file name, size, hash). The unique key lets exactly one writer win if several machines try (scan-station case: several PCs, one `FileName`).
2. Upload:
   ```http
   POST /api/MasterDataBlob/Upload/aaaaaaaa-bbbb-cccc-dddd-000000000002
   Authorization: Bearer <access_token>
   Content-Type: multipart/form-data; boundary=----x

   ------x
   Content-Disposition: form-data; name="file"; filename="58721_20261022.pdf"
   Content-Type: application/pdf

   <bytes>
   ------x--
   ```
   ```json
   { "data": { "name": "58721_20261022.pdf", "contentType": "application/pdf",
               "reference": "masterdata/11111111-2222-3333-4444-555555555555/aaaaaaaa-bbbb-cccc-dddd-000000000002/bbbbbbbb-cccc-dddd-eeee-000000000001.pdf" },
     "errors": [], "meta": {} }
   ```
   **Persist the reference locally before step 3** (scan-station case: `document-uploads.json`). If the process dies now, the next run attaches the stored reference instead of uploading again.
3. Attach:
   ```http
   PUT /api/MasterData/UpdateRow/aaaaaaaa-bbbb-cccc-dddd-000000000201
   Authorization: Bearer <access_token>
   Content-Type: application/json

   { "values": { "File": { "name": "58721_20261022.pdf", "contentType": "application/pdf",
                           "reference": "masterdata/11111111-2222-3333-4444-555555555555/aaaaaaaa-bbbb-cccc-dddd-000000000002/bbbbbbbb-cccc-dddd-eeee-000000000001.pdf" },
                 "SizeBytes": 11533 } }
   ```
4. Read back: a Blob value comes as `{ contentType, name, reference }`, all `null` when there is no file. Download with `GET /api/MasterDataBlob/Get?path=<url-encoded reference>` and the Bearer token.

Rules: never upload a file you may not keep; validate it first (the scan-station connector checks `%PDF-` start and `%%EOF` end, size ≤ 50 MB, file not written in the last 2 minutes). Use a 60 s timeout for uploads. The External API cannot upload files.

---

## Reading back

- **Key casing.** Value keys may come back camelCased (`scanId` for `ScanId`). Match column names case-insensitively. (Verified)
- **`values` as a string.** Some endpoints return `values` as a JSON **string**. If it is a string, parse it. (Verified in `OptiCloudClient.Row`)
- **Types.** `dataType` may be a number or a name. Numbers may come back as strings in some reads; parse defensively.
- **Paging fields.** Read `totalPage` **or** `totalPages`. `page` starts at 1.
- **No date filter, no "changed since".** To get recent rows, read newest first (`Orderby=<DateTime column>&IsAscending=false`, 500 per page) and stop at the first row older than you need. Cap the pages (scan-station case: station 50, portal 600).
- **Sort is not guaranteed.** Whether `Orderby` on a value column is honoured is Unconfirmed. Detect unsorted pages (a later time after an earlier one); then read from the last page backwards, because rows mostly lie in insert order. (Verified pattern in `ScanTable.ReadSinceAsync` and portal `lib/paging.ts`)
- **`keyword`.** Free-text, fuzzy, undocumented. Use it only to narrow; always check for an exact match.
- **Volume.** The scan-station connector writes a few thousand rows a day to one list. Whether lists are meant for that volume is Unconfirmed. For high-volume event data, ask the backend owner first.

---

## Recommended designs for typical master data

General rules for every list:

- `name`: `<Customer or Source><Thing>` in PascalCase, e.g. `AcmeItems`. Stable forever: code finds the list by it.
- `description`: which connector writes it and "do not edit by hand" if that is true.
- One **key column** (`isKey`, `isUnique`, String). Composite identities get one synthetic key string.
- A `SourceUpdatedAt` (DateTime, UTC) column for master data, so you can skip unchanged records and read recent changes.
- Codes, ids and anything with leading zeros as **String**.
- Machine references as a String column holding the OptiCloud machine GUID (or a Lookup with `sqlTableName: "Machines"` if the customer wants the UI link).

### Products / items

List `AcmeItems`. Upsert on change from the ERP/PLM. See [items.md](items.md).

| name | dataType | flags | Example |
|---|---|---|---|
| ItemNo | 0 String | key, unique, required | `"4711-020"` |
| Description | 0 String | | `"Side panel 600 mm"` |
| ItemGroup | 0 String | | `"Panels"` |
| Unit | 0 String | | `"pcs"` |
| StdCycleSec | 1 Decimal | | `42.5` |
| ExpectedSpeedPerHour | 2 Int | | `85` |
| Active | 4 Bool | | `true` |
| Drawing | 8 Blob | | file |
| ErpLink | 7 Link | | `{ url, name }` |
| SourceUpdatedAt | 3 DateTime | | `"2026-11-24T14:03:00Z"` |

### Orders / ERP headers

List `AcmeOrders`. This is the customer-facing copy of the ERP order. To make OptiCloud **run** an order on a machine, also use the order channels ([orders-and-batches.md](orders-and-batches.md)) with the same order number, so lists and orders join on it.

| name | dataType | flags | Example |
|---|---|---|---|
| OrderNo | 0 String | key, unique, required | `"58556"` |
| ItemNo | 0 String | | `"4711-020"` |
| Customer | 0 String | | `"Customer A/S"` |
| Quantity | 1 Decimal | | `500` |
| DueDate | 3 DateTime | | `"2026-12-04T00:00:00Z"` |
| Status | 0 String | | `"Released"` |
| PlannedMachineId | 0 String | | OptiCloud machine GUID |
| OrderPdf | 8 Blob | | file |
| SourceUpdatedAt | 3 DateTime | | |

### BOM (bill of materials)

List `AcmeBom`. One row per BOM line. Replace a changed BOM by upserting all current lines and deleting lines that disappeared (read the parent's lines with `ExternalSearchRows { ParentItemNo }` or a paged read).

| name | dataType | flags | Example |
|---|---|---|---|
| LineKey | 0 String | key, unique, required | `"4711-020|1002-7|10"` (parent \| component \| position) |
| ParentItemNo | 0 String | | `"4711-020"` |
| ComponentItemNo | 0 String | | `"1002-7"` |
| Position | 2 Int | | `10` |
| QtyPer | 1 Decimal | | `2` |
| Unit | 0 String | | `"pcs"` |
| SourceUpdatedAt | 3 DateTime | | |

### Recipes / machine set-points

List `AcmeRecipes`. One row per recipe parameter keeps columns few and slot-safe; for a small fixed parameter set, one row per recipe with one column per parameter is easier to read.

| name | dataType | flags | Example |
|---|---|---|---|
| RecipeParamKey | 0 String | key, unique, required | `"R-120|oven_temp"` |
| RecipeId | 0 String | | `"R-120"` |
| ItemNo | 0 String | | `"4711-020"` |
| MachineId | 0 String | | OptiCloud machine GUID |
| Parameter | 0 String | | `"oven_temp"` |
| Value | 1 Decimal | | `182.5` |
| Unit | 0 String | | `"°C"` |
| Version | 2 Int | | `3` |
| SourceUpdatedAt | 3 DateTime | | |

### Scans / events

List `AcmeScans`. Insert-only. The key is a **UUID the client makes once** per event and stores with it, so a re-send is detected (the scan-station case's `StationScans`, see [scan-station-case.md](../reference/scan-station-case.md)). Event time comes from the client, so late sends after an outage are correct.

| name | dataType | flags | Example |
|---|---|---|---|
| EventId | 0 String | key, unique | `"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"` |
| EventTime | 3 DateTime | | `"2026-11-10T07:05:09Z"` (UTC, client clock) |
| Kind | 0 String | | `"ScanIn"` |
| Barcode | 0 String | | `"058556050103"` |
| OrderNo | 0 String | | `"58556"` |
| MachineId | 0 String | | OptiCloud machine GUID or `""` |
| Station | 0 String | | `"Station 10"` |
| DurationSec | 2 Int | | omit when unknown |
| Device | 0 String | | `"LINE1-PC01"` |

Do not use lists for machine state, part counters or telemetry: those go over IoT Hub so OEE works ([machine-states.md](machine-states.md), [counters.md](counters.md), [telemetry.md](telemetry.md)).

### Quality results

List `AcmeQuality`. One row per measurement or inspection. The External API blog names "quality results, scans or lookup tables" as intended uses (Verified, unconfirmed document).

| name | dataType | flags | Example |
|---|---|---|---|
| ResultId | 0 String | key, unique | source id or client UUID |
| MeasuredAt | 3 DateTime | | `"2026-11-25T07:41:12Z"` |
| OrderNo | 0 String | | `"58556"` |
| ItemNo | 0 String | | `"4711-020"` |
| MachineId | 0 String | | OptiCloud machine GUID |
| Characteristic | 0 String | | `"thickness_mm"` |
| Value | 1 Decimal | | `18.02` |
| LowerLimit | 1 Decimal | | `17.8` |
| UpperLimit | 1 Decimal | | `18.2` |
| Pass | 4 Bool | | `true` |
| Inspector | 0 String | | `"QA1"` |
| Report | 8 Blob | | file |

---

## Rules & gotchas

1. Check `errors` on every response, also on HTTP 200.
2. Find lists with **and** without `includeHidden=true` before creating one.
3. Never guess column names; read `name` from `GetColumns`. UI-made lists use kebab-case names.
4. Column type and name cannot change. Plan the schema before the first run.
5. Each data type has a limited number of column slots; deleted columns keep their slot until released.
6. Main API has no upsert. Use client key + lookup on refusal, or the External API upsert.
7. `keyword` search is fuzzy. Always verify an exact match.
8. Row first, upload second, `UpdateRow` third. Orphan files cannot be deleted.
9. Permanently deleting a list deletes its files.
10. Value keys may come back camelCased; `values` may be a JSON string; `totalPage` vs `totalPages`.
11. No date filter on reads; sort on value columns not guaranteed.
12. Use String for ids and codes; Int is 32-bit; send DateTime as UTC with `Z`.
13. 401/403 is the account's rights, never a bad record: keep the record and alert.

More in [gotchas.md](../guides/gotchas.md).

## How to verify

1. In the portal, open **Lists** in the customer account and find your list by friendly name. Check that columns, types and key flags match your spec.
2. Open a row you wrote and compare values. For a Blob column, open the file.
3. From code: `GetRowsPaged` (main) or `ExternalSearchRows` (External) on a key you sent; compare every value after normalising key case.
4. Send the same record twice and check there is still one row.
5. Confirm there is exactly one list with your `name` (`GetTables` with `includeHidden=true`).
6. See [verify-and-troubleshoot.md](../guides/verify-and-troubleshoot.md).

A runnable example of all four flows is in [`examples/typescript/master-data-upsert.ts`](../../examples/typescript/master-data-upsert.ts).

## Sources

- A customer project repo (scan-station integration), see [scan-station-case.md](../reference/scan-station-case.md):
  - station app `OptiCloudClient.cs` (envelope, row parsing, upload, paging), `ScanTable.cs` (ensure, add with lookup, defensive paging), `ScanEvent.cs`, `OrderDocumentUpload.cs`, `OptiCloudException.cs`, `Outbox.cs`
  - web portal `lib/sync/opticloud-service.ts` (hidden-list lookup), `lib/paging.ts`
  - design note on lists (live file test 2026-11-11, open questions)
- `optipeople.backoffice/src/app/core/models/master-data.models.ts`, `src/app/workspace/components/lists-workspace/list-table-create/list-table-create.component.ts`
- `optipeople.backoffice/src/app/core/service/external-api.service.ts`
- `optipeople.vola/docs/Optipeople_External_API.pdf` (External API Reference #32-#39), the OptiPeople swagger ([openapi/README.md](../../openapi/README.md))
- `optipeople.website/content/blog/opticloud-api-how-to-use-it-step-by-step.md`
