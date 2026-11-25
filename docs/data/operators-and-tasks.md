# Operators, tasks and notifications

> How to sync operators, register operator scans, create and update tasks, and push machine notifications into OptiCloud.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../reference/open-questions.md))

## TL;DR for agents

- Operators: sync from HR/payroll with External API `POST /User/CreateOrUpdateOperators` (array, **upsert by `workerId`**). `machineIds` on update **replaces** the assignments.
- Operator scans (who is at which machine): main API `POST /api/OperatorScan/Create/{accountId}` with `operatorId`, `machineId`, `scanTime`. Create the table once first.
- Tasks: main API `POST /api/TaskConfiguration/CreateBasicTask`. **`description` must not be null** (send `""`), or the API answers 500. Not idempotent.
- Task instances: `PUT /api/TaskInstance/Update` is a **full replace**: read, change, send every field. `POST /api/TaskInstance/BatchUpdateStatus` changes status for many.
- Resolve `priorityId`, `statusId` and user ids with `TaskPriority/GetAll`, `TaskStatus/GetAll`, `User/GetAllByAccountIdLight`.
- Notifications to a customer-specific mobile app: External API `POST /incomacapp/api/MachineNotification/CreateByDeviceIoTHubId`; dismiss by topic.

## What it is in OptiCloud

| Concept | Notes |
|---|---|
| Operator | a user with role `OPERATOR`, `workerId`, `cardId` (key card) and assigned `machineIds`. Logs in at the operator panel with the card (Verified) |
| Operator scan | a timestamped "operator X at machine Y" record (Verified by spec) |
| Task configuration | a plan or template, or a "basic task" (one-off). Can have triggers by schedule or telemetry threshold, subtasks and custom fields (Verified) |
| Task instance | one occurrence of a task, with status, assignee, completed subtasks, custom fields, deadline and version history (Verified) |
| Task priority / status | per-account lookup lists (e.g. Medium, High, Critical) (Verified) |
| Machine notification | a push message to a customer-specific mobile app, keyed by device and topic (Verified) |

## Which channel can send it

| Data | Recommended | Alternatives |
|---|---|---|
| Operators | [External API](../channels/external-api.md) `CreateOrUpdateOperators` | `CreateOperators`, `UpdateOperators` (External API); main API has the same paths under `/api/User/` |
| Operator scans | [Main API](../channels/rest-api.md) `OperatorScan/Create` | — |
| Tasks | Main API `TaskConfiguration/CreateBasicTask` | full `TaskConfiguration/Create` for templates with triggers |
| Task status updates | Main API `TaskInstance/Update`, `BatchUpdateStatus` | — (External API is read-only for tasks, #40–44) |
| Notifications | External API `MachineNotification/CreateByDeviceIoTHubId` | — |

## Operators

### `POST /User/CreateOrUpdateOperators` (External API #46)

```http
POST https://dataexport.optipeople.dk/api/User/CreateOrUpdateOperators
Authorization: Opti <OPTI_ACCESS_CODE>
Content-Type: application/json

[
  { "name": "Anna Jensen", "workerId": "1042", "cardId": "04A1B2C3",
    "email": null, "phoneNumber": "+4512345678", "password": null,
    "sendCredentialsEmail": false,
    "machineIds": [ "11111111-2222-3333-4444-555555555555" ] }
]
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes | |
| `workerId` | string | yes | **the upsert key** within the account |
| `cardId` | string | no | key card id |
| `email` | string | no | only used on create |
| `phoneNumber` | string | no | international format, starting with `+` |
| `password` | string | no | only used on create |
| `sendCredentialsEmail` | bool | no | default false |
| `machineIds` | GUID[] | no | on update, **replaces** the existing assignments. Leave it out to keep them (Inferred) |

Response: the ids of operators **created** (not updated) (Verified, reference). Idempotent by `workerId` (Verified, reference).

Other operator endpoints (External API): `POST /User/CreateOperators` (create only), `PUT /User/UpdateOperators` (by `id`, else `workerId`; cannot change e-mail or password; replaces `machineIds`), `DELETE /User/DeleteOperator` (soft delete), `GET /User/GetOperators`.

### Operator scans (main API)

```http
GET  /api/OperatorScan/TableExists/{accountId}
POST /api/OperatorScan/CreateTable/{accountId}          (once, if it does not exist)

POST /api/OperatorScan/Create/{accountId}
{ "operatorId": "44444444-5555-6666-7777-888888888888",
  "machineId": "11111111-2222-3333-4444-555555555555",
  "scanTime": "2026-11-25T06:00:00Z" }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `operatorId` | GUID | yes | the operator's user id (from `GetOperators` or `GET /api/OperatorScan/GetWorkerByCardId/{accountId}/{cardId}`) |
| `machineId` | GUID | no | |
| `scanTime` | date-time | yes | client time, send UTC |

Read back: `GET /api/OperatorScan/GetAll/{accountId}`. No production user found; idempotency and duplicate handling are Unconfirmed. No repo uses it yet, so test on staging first.

## Tasks

### `POST /api/TaskConfiguration/CreateBasicTask`

Used in production by the QR service-request app (Verified).

```http
POST https://api.optipeople.dk/api/TaskConfiguration/CreateBasicTask
Authorization: Bearer <access_token>
Content-Type: application/json

{ "accountId": "22222222-3333-4444-5555-666666666666",
  "name": "Service: Site A · Saw 2",
  "description": "<p>Blade makes noise. Reported via QR.</p>",
  "priorityId": "55555555-6666-7777-8888-999999999999",
  "assignedTo": null,
  "machineId": "11111111-2222-3333-4444-555555555555",
  "isPlaceholder": false }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `accountId` | GUID | yes | from `GetCurrentUser` |
| `name` | string | yes | QR app cuts to 120 chars |
| `description` | string (HTML allowed) | yes | **must not be null**: `null` gives HTTP 500 (Verified). Use `""` if empty |
| `priorityId` | GUID | yes | from `GET /api/TaskPriority/GetAll?accountId=`; match by name |
| `assignedTo` | GUID or null | no | a user id from `GET /api/User/GetAllByAccountIdLight/{accountId}` |
| `machineId` | GUID or null | no | |
| `isPlaceholder` | bool | no | `false` |
| `deadline` | date-time or null | no | sent by the QR and task apps, but **not in the 2026-11-17 swagger** for this DTO (Unconfirmed whether it is honoured on create). `UpdateBasicTask` takes `id` and `deadline` |

- Response `data` shape is Unconfirmed; do not depend on it.
- **Not idempotent** (Inferred). Keep your own record of "task created for event X" and check it before creating. To find existing tasks, read `GET /TaskInstance/GetActiveTaskInstances` (External API #42) or the main-API equivalents.
- Full templates with triggers, schedules and subtasks: `POST /api/TaskConfiguration/Create` / `Update` (`TaskConfigurationFormViewModel`, large). Ask OptiPeople before you generate templates from code.

### Task instances

`PUT /api/TaskInstance/Update` — **full replace** (Verified, task app): send every current value, or fields you leave out are cleared.

```json
{ "id": "66666666-7777-8888-9999-aaaaaaaaaaaa",
  "assignedToId": "44444444-5555-6666-7777-888888888888",
  "statusId": "77777777-8888-9999-aaaa-bbbbbbbbbbbb",
  "completedSubTasks": [],
  "customFields": [],
  "deadline": null }
```

| Field | Type | Notes |
|---|---|---|
| `id` | GUID | task instance id |
| `assignedToId` | GUID or null | |
| `statusId` | GUID | from `GET /api/TaskStatus/GetAll?accountId=` |
| `completedSubTasks` | GUID[] | the full list of completed subtask ids |
| `customFields` | `[{ id, taskConfigurationCustomFieldId, label, type, typeSettings, value }]` | full list |
| `deadline` | date-time or null | |

`POST /api/TaskInstance/BatchUpdateStatus`:

```json
{ "accountId": "22222222-3333-4444-5555-666666666666",
  "statusId": "77777777-8888-9999-aaaa-bbbbbbbbbbbb",
  "taskInstanceIds": [ "66666666-7777-8888-9999-aaaaaaaaaaaa" ] }
```

There is no endpoint to attach a file to a task instance (Verified, task app).

### Task lookups

| Need | Endpoint |
|---|---|
| Priorities | `GET /api/TaskPriority/GetAll?accountId=` |
| Statuses | `GET /api/TaskStatus/GetAll?accountId=` |
| Users (assignees) | `GET /api/User/GetAllByAccountIdLight/{accountId}` |
| Machines | `GET /api/Machine/GetMachinesForAccountLight?accountId=` |
| Task configurations (External API) | `GET /TaskConfiguration/GetTaskConfigurations`, `GET /TaskConfiguration/GetTaskConfiguration` |
| Task instances (External API) | `GET /TaskInstance/GetActiveTaskInstances`, `GET /TaskInstance/GetCompletedTaskInstances` |

## Notifications (customer-specific app)

```http
POST https://dataexport.optipeople.dk/incomacapp/api/MachineNotification/CreateByDeviceIoTHubId
Authorization: Opti <OPTI_ACCESS_CODE>
Content-Type: application/json

{ "deviceIoTHubId": "<DEVICE_ID>", "topic": "temp-high",
  "title": "Kiln 2 temperature high", "body": "Dry bulb 92 °C above limit 85 °C", "severity": 1 }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `deviceIoTHubId` | string | yes | the IoT device id of the machine |
| `topic` | string | yes | groups notifications; used to dismiss |
| `title`, `body` | string | yes | push text |
| `severity` | int | yes | 0 Info, 1 Warning, 2 Error |
| `category` | int | no | in the swagger (0–4), not in the reference; meaning Unconfirmed |

`data` = new notification id. A push goes to every device of that app in the account. Dismiss with `POST /incomacapp/api/MachineNotification/DismissTopicByDeviceIoTHubId` `{ deviceIoTHubId, topic }`. Not idempotent: dismiss or de-duplicate by topic yourself.

## Rules & gotchas

1. `CreateOrUpdateOperators` keys on `workerId`. Make sure your source system's worker ids are stable and unique per account.
2. Sending `machineIds` replaces all assignments; send the complete list or leave it out.
3. `CreateBasicTask` with `description: null` → HTTP 500.
4. `TaskInstance/Update` is a full replace.
5. Task creation is not idempotent; keep a local "already created" record.
6. Check `errors[]` on every 2xx (see [rest-api.md](../channels/rest-api.md#response-envelope)).

## How to verify

- Operators: External API `GET /User/GetOperators`.
- Operator scans: `GET /api/OperatorScan/GetAll/{accountId}`.
- Tasks: External API `GET /TaskInstance/GetActiveTaskInstances`, or MCP `get_tasks`.
- Notifications: in the customer-specific app.

## Sources

- External API Reference PDF #40–49, #53–54; text copy `optipeople.vola/docs/api-doc.txt`
- The OptiPeople swagger ([openapi/README.md](../../openapi/README.md)) (`CreateOrUpdateOperator`, `UpdateOperator`, `CreateOperatorScanRequest`, `TaskBasicCreateViewModel`, `UpdateTaskInstanceViewModel`, `TaskInstanceBatchUpdate`, `CreateMachineNotificationRequest`)
- `optipeople.qr/src/lib/optipeople.ts`, `optipeople.qr/src/app/api/ticket/route.ts`
- `optipeople.task.app/docs/api-contract.md`
- App and domain notes in a customer project repo (kiln drying)
