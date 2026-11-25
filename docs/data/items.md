# Items and products

> What "items" (products, articles, parts) means for a connector, and where to put item data in OptiCloud.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- OptiCloud has **no first-class item ingest** that a connector should use. There is no "create item" endpoint in the main swagger or the External API. (Verified by spec search)
- **Recommended:** keep the item/product master in a **master-data list** (for example `AcmeItems`, key `ItemNo`) and upsert it from the ERP/PLM. See [master-data-lists.md](master-data-lists.md#products--items).
- On the **order**, carry the item number as an order custom field (for example `Item`), so a running order shows which item it makes. See [orders-and-batches.md](orders-and-batches.md).
- `ItemScan` exists (`/api/ItemScan/*`) but **does not fit event data**: it needs an Items-table row per item, takes no client time and has no direction. It also needs `ItemScan/CreateTables` once. Do not build on it without the backend owner. (Verified: evaluated for the [scan-station case](../reference/scan-station-case.md))
- "Units" in OptiCloud mean **produced parts** (part counters), not item master data. Do not confuse them. See [counters.md](counters.md).
- Do not model each physical piece (serial number, element barcode) as an item. Track pieces as **event rows** in a list (scans) or as **orders**. (Verified: scan-station design)

---

## What it is in OptiCloud

The word "item" means different things in different places:

| Term in OptiCloud | What it is | Where |
|---|---|---|
| Part order number / unit information | The **order** running on a machine. "Part"/"unit" here means order. | [orders-and-batches.md](orders-and-batches.md) |
| Part counter / units produced | Count of produced and rejected parts on a machine. | [counters.md](counters.md) |
| Items table (ItemScan) | An account table of products/articles that `ItemScan` points into. Created by `POST /api/ItemScan/CreateTables/{accountId}` (Inferred). Used by a dashboard "Item scanner" widget. | This page |
| Master-data list | Generic customer tables. | [master-data-lists.md](master-data-lists.md) |

There is no item field on a machine, no item catalogue in the order model, and no item import on the External API. Item data therefore lives where the connector puts it.

## Which channel can send it

| Option | Channel | Use when | Recommendation |
|---|---|---|---|
| **A. Items list** | Main API `MasterData/*` to create the list; External API `ExternalCreateOrUpdateRow` or main API `CreateRow`/`UpdateRow` for rows | You want the item master (number, name, group, standard time, drawings) visible and reportable in OptiCloud | **Recommended.** |
| **B. Order custom fields** | External API `SetMachinePartInformation` (`customFields` `{name, value}`), `ExternalSetPartOrder` (`customFields` `{label, text}`), IoT Hub `BatchSetting` (`customFields` `{n, v}`) | You only need to know which item an order makes | Use **together with A**: item number on the order, details in the list. |
| **C. ItemScan** | Main API `ItemScan/*` | A product-confirmation step at a machine ("which item is loaded now"), agreed with OptiPeople | **Not recommended** for connectors (see below). |
| D. Per-piece rows | Main API / External API, a scans/events list | You track individual pieces or serial numbers | Use an events list, not items. See [master-data-lists.md](master-data-lists.md#scans--events). |

### A. Items list (recommended)

Create a list once, then upsert on change. Full design, column table and examples: [master-data-lists.md → Products / items](master-data-lists.md#products--items).

Minimal upsert with the External API:

```http
POST https://dataexport.optipeople.dk/api/MasterData/ExternalCreateOrUpdateRow/<TABLE_ID>
Authorization: Opti <OPTI_ACCESS_CODE>
Content-Type: application/json

{ "values": { "ItemNo": "4711-020", "Description": "Side panel 600 mm", "ItemGroup": "Panels",
              "Unit": "pcs", "StdCycleSec": 42.5, "Active": true, "SourceUpdatedAt": "2026-11-24T14:03:00Z" } }
```

Same with the main API (service account, no upsert): look the item up by `ItemNo`, then `UpdateRow` the row id, or `CreateRow` when not found. Code: [`examples/typescript/master-data-upsert.ts`](../../examples/typescript/master-data-upsert.ts).

Sync rules:

- Key = the ERP item number, as String (keeps leading zeros).
- Send only changed items. Keep `SourceUpdatedAt` and a local hash per item.
- Items removed in the ERP: set `Active = false` rather than deleting, so old orders still resolve.
- Full re-sync at most once a day; delta sync as often as the ERP allows.

### B. Item number on the order

When the connector starts an order, add the item as a custom field. Examples (field names per channel differ; see [gotchas.md](../guides/gotchas.md)):

```json
{ "partInformationName": "58556", "machineId": "22222222-3333-4444-5555-666666666666",
  "timeOfOccurence": "2026-11-25T06:00:00Z",
  "customFields": [ { "name": "Item", "value": "4711-020" } ] }
```
(External API `POST /Machine/SetMachinePartInformation`.)

```json
{ "factoryId": "33333333-4444-5555-6666-777777777777", "partOrderNumber": "58556",
  "customFields": [ { "label": "Item", "text": "4711-020" } ] }
```
(`POST /PartOrderNumber/ExternalSetPartOrder`, upserts fields by label, Verified.)

Custom fields used with `BatchSetting` / MCP `send_order` must be **configured on the machine** first (Verified in tool description).

### C. Why not ItemScan

Endpoints (swagger, Verified):

| Method, path | Body |
|---|---|
| `GET /api/ItemScan/TablesExist/{accountId}` | |
| `POST /api/ItemScan/CreateTables/{accountId}` | |
| `POST /api/ItemScan/Create/{accountId}` | `{ "itemId": "<uuid>", "machineId": "<uuid or null>", "sourceId": "<string or null>" }` |
| `POST /api/ItemScan/Clear/{accountId}/{machineId}?sourceId=` | |
| `GET /api/ItemScan/GetLatestForCurrentOrder/{accountId}/{machineId}` | |
| `GET /api/ItemScan/GetAll/{accountId}` | |

Why it does not fit connector data (the scan-station connector evaluated it first, Verified):

1. `itemId` is the id of a row in the account's **Items table**. Every item, or every physical piece, would have to become an Items row first, and the row id resolved before each scan.
2. **No client time.** The server stamps arrival. A scan sent late (after a network outage) gets the wrong time.
3. **No direction or kind** (in/out, pass/fail).
4. It needs `CreateTables` once per account, which creates tables the connector does not own.
5. It looks built for the dashboard "Item scanner" widget ("which item is loaded on this machine now"). No production client calls it.

If a customer explicitly wants the Item scanner widget, ask the backend owner how the Items table is filled and how `sourceId` is meant to be used before writing code.

## Rules & gotchas

- No item endpoint exists; do not invent one (`/api/external/items` and similar paths do not exist).
- Use String for item numbers.
- Order custom-field shapes differ by endpoint: `{name, value}`, `{label, text}`, `{n, v}`.
- Do not create one OptiCloud order per item; an order is a production run on a machine.
- Part counters count units of the running order; they do not carry an item number.

## How to verify

1. Portal → **Lists** → your items list: check row count against the ERP and spot-check a few items.
2. Upsert the same item twice: still one row.
3. Start an order with the item custom field and check the field on the order in the portal.

## Sources

- A customer project repo (scan-station integration): design note "Why a master-data table, not ItemScan"
- The OptiPeople swagger ([openapi/README.md](../../openapi/README.md)) (`ItemScan/*`, `MasterData/*`)
- `optipeople.vola/docs/Optipeople_External_API.pdf` (#11, #30, #32)
- The same repo: station app `OptiCloudClient.cs` (`SetOrderFieldsAsync`)
- `optipeople.website/content/blog/opticloud-mqtt-json-schema.md` (BatchSetting `customFields`)
