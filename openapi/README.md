# The OptiPeople API swagger

> Where to get the OpenAPI document of the main API, what it can and cannot tell you, and how to search a copy.
> Last verified: 2026-11-25 · Confidence legend: **Verified** (seen in production code, a live test or official docs) · **Inferred** (consistent evidence, not confirmed by backend) · **Unconfirmed** (open question; see [open-questions.md](../docs/reference/open-questions.md))

## TL;DR for agents

- The main API (`https://api.optipeople.dk`) publishes its OpenAPI document ("OptiPeople API" v1, OpenAPI 3.0.x) at **`https://api.optipeople.dk/swagger/v1/swagger.json`**, with a UI at **`https://api.optipeople.dk/swagger`**.
- Both are **IP-restricted**: from outside OptiPeople's network they answer **403 Access denied** (Verified 2026-11-25; by IP, Inferred). **Ask OptiPeople** for access or for a current copy. Do not try to get around the restriction.
- **No copy is kept in this repo**, and you must not commit one to a public repo. Keep your copy local (for example outside the repo, or in a git-ignored folder).
- Trust it for **paths, methods, parameters and request bodies**. Do not trust it for response shapes: almost every response is the untyped envelope `{data, errors, meta}`.
- Enums are bare integers with no names. Names come from code and docs in this repo.
- `WorkOrder`, `WorkCenter` and `WorkOrderOperation` endpoints are **missing** from the 2026-11 version, though the backoffice uses them.
- It does not cover the External API (`dataexport.optipeople.dk`). The public alternative is the **External API reference PDF**: <https://storageprodoptipeople.blob.core.windows.net/application-resources/v1/Optipeople_External_API.pdf>. See [external-api.md](../docs/channels/external-api.md).

## Getting it

| What | Where |
|---|---|
| Swagger JSON | `https://api.optipeople.dk/swagger/v1/swagger.json` (IP-restricted) |
| Swagger UI | `https://api.optipeople.dk/swagger` (IP-restricted) |
| Staging and External API hosts | the same paths on `api-staging` and `dataexport` are also restricted (Verified 2026-11-25) |
| Without network access | ask OptiPeople for a current copy |
| Public, External API only | [Optipeople_External_API.pdf](https://storageprodoptipeople.blob.core.windows.net/application-resources/v1/Optipeople_External_API.pdf) |

When you get a copy, note its date: the spec is not versioned beyond `v1`, and endpoints appear between copies.

## What it is

Facts below are from the 2026-11-17 version (Verified). A newer copy may differ in counts.

| Property | Value |
|---|---|
| Title / version | `OptiPeople API` / `v1` |
| Format | OpenAPI 3.0.4, JSON |
| Server | `https://api.optipeople.dk` |
| Paths / operations / schemas | 790 / 793 / 555 |
| Tags (controllers) | 82 |
| Style | RPC, PascalCase: `/api/{Controller}/{Action}`, e.g. `/api/PartOrderNumber/Create` |
| Security | one global scheme `Bearer` (`type: http`, `scheme: bearer`, JWT). No per-operation security |

The same controllers also serve the External API on `dataexport.optipeople.dk` (e.g. `Machine/SetMachinePartInformation` is in both), but which endpoints accept the `Opti` access code is decided by the External API, not this spec.

## Limits

1. **No typed responses.** 743 operations return `ResponseViewModel` = `{ data: <any>, errors: [{title, message}], meta: <any> }`; 37 declare no response content. Shapes of `data` in this repo's docs come from production code and live tests.
2. **Enums are integers without names** (81 enum schemas). Example: `PartOrderNumberIdentifierType` is `[0,1,2]`; the meaning (0 Batch, 1 PartNo, 2 OrderNo) comes from a live test. See [glossary.md](../docs/reference/glossary.md).
3. **No summaries or descriptions** on any operation.
4. **Missing endpoints**: `WorkOrder/*`, `WorkCenter/*`, `WorkOrderOperation/*` (0 matches in the 2026-11 version) are used by the backoffice. Either newer than that version or feature-gated (Inferred). See [orders-and-batches.md](../docs/data/orders-and-batches.md).
5. **Nullable everywhere.** Most properties are `nullable: true`; that does not mean the server accepts null. Known case: `TaskBasicCreateViewModel.description` is nullable in the spec, but `null` gives HTTP 500.
6. **Fields sent by real clients may be absent.** Example: `deadline` on `CreateBasicTask`.
7. **Internal endpoints are listed too** (e.g. `DeviceMessage/ProcessEvent`). Being in the spec does not make an endpoint a supported integration path. Follow the channel decisions in [docs/overview.md](../docs/overview.md).
8. **Typos are real**: `SetMachinePartInfomationDTO`, `MachinePartInfomation`, `timeOfOccurence`, `asscociatedDeviceId`. Use the spelling in the spec.

## Searching a local copy

Save the copy you were given somewhere outside the repo and point `F` at it. With [jq](https://jqlang.github.io/jq/):

```bash
F=~/optipeople/optipeople-api.json   # your local copy, not committed

# All paths for a controller
jq -r '.paths | keys[] | select(test("^/api/PartOrderNumber/"))' $F

# Method, path and request body schema for paths matching a word
jq -r '.paths | to_entries[] | select(.key | test("SetOrder"; "i")) | .key as $p
       | .value | to_entries[] | "\(.key | ascii_upcase) \($p) \(.value.requestBody.content["application/json"].schema // "")"' $F

# Parameters of one operation
jq '.paths["/api/RealtimeDashboard/GetCurrentOrderActiveByMachineId"].get.parameters' $F

# A schema (request body type)
jq '.components.schemas.SetMachinePartInfomationDTO' $F

# Every enum and its values
jq -r '.components.schemas | to_entries[] | select(.value.enum) | "\(.key): \(.value.enum)"' $F

# Operations per tag
jq -r '[.paths[][] | .tags[0]] | group_by(.) | map("\(length) \(.[0])") | .[]' $F | sort -rn | head -20
```

Without jq (Node.js):

```bash
node -e "const s=require(process.argv[1]);
for (const [p,ops] of Object.entries(s.paths)) if (/MasterData/i.test(p))
  for (const m of Object.keys(ops)) console.log(m.toUpperCase(), p)" ~/optipeople/optipeople-api.json
```

Tip for agents: resolve `$ref` by name under `.components.schemas`. Request bodies are mostly `application/json`; OData variants are also listed and can be ignored.

## Sources

- The live swagger and UI, tried 2026-11-25 (403 from outside OptiPeople's network)
- The 2026-11-17 version of the swagger, read in full; older versions from 2026-05 and 2026-10 (749 paths in 2026-10) for comparison
- `optipeople.backoffice/src/app/core/service/work-order.service.ts` (endpoints missing from the 2026-11 version)
- Enum meanings from live tests recorded in a customer project repo (orders on machines)
