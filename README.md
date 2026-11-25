# OptiPeople integrations

How to send data into **OptiCloud**, OptiPeople's manufacturing platform. Written for the AI agents (and the people) who build connectors from machines, gateways, ERP and MES systems to OptiPeople.

**AI agents: start with [AGENTS.md](AGENTS.md).**

## What's covered

| Data | Doc |
|---|---|
| Orders and batches | [docs/data/orders-and-batches.md](docs/data/orders-and-batches.md) |
| Items and products | [docs/data/items.md](docs/data/items.md) |
| Machines and devices | [docs/data/machines.md](docs/data/machines.md) |
| Machine states | [docs/data/machine-states.md](docs/data/machine-states.md) |
| Stop causes | [docs/data/stop-causes.md](docs/data/stop-causes.md) |
| Counters | [docs/data/counters.md](docs/data/counters.md) |
| Telemetry / process data | [docs/data/telemetry.md](docs/data/telemetry.md) |
| Master data in lists (the list module) | [docs/data/master-data-lists.md](docs/data/master-data-lists.md) |
| Operators and tasks | [docs/data/operators-and-tasks.md](docs/data/operators-and-tasks.md) |

## The ways in

| Channel | Use it for | Doc |
|---|---|---|
| Azure IoT Hub (MQTT, device SDK) | Time-stamped machine data | [docs/channels/iot-hub.md](docs/channels/iot-hub.md) |
| Main REST API with a service account | Lists, orders, tasks, lookups | [docs/channels/rest-api.md](docs/channels/rest-api.md), [docs/guides/service-account.md](docs/guides/service-account.md) |
| External API with an access code | Curated reads and writes | [docs/channels/external-api.md](docs/channels/external-api.md) |
| MCP server | AI agents, low volume | [docs/channels/mcp.md](docs/channels/mcp.md) |

The decision matrix is in [docs/overview.md](docs/overview.md).

## Layout

```
AGENTS.md            rules and reading order for AI agents
docs/overview.md     data model, channels, decision matrix
docs/channels/       one file per way in
docs/data/           one file per kind of data
docs/guides/         service account, checklist, verification, gotchas
docs/reference/      scan-station worked example, existing integrations, open questions, sources, glossary
schemas/iot-hub/     JSON Schemas for device messages
examples/            Python IoT Hub sender, TypeScript REST clients
openapi/             where to get the OptiPeople API swagger, and how to search it
```

## Status

First version, 2026-11-25. It was compiled from OptiPeople's own repos (gateways, the MQTT tester, a customer's scan-station connector, the QR service, OptiCore onboarding, demo jobs and scripts) and the published External API reference. Nothing here has been reviewed by the backend team yet. The claims they still need to confirm are in [docs/reference/open-questions.md](docs/reference/open-questions.md).

No secrets are stored here. Credentials are issued by OptiPeople per customer.
