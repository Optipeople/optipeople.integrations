# Instructions for AI agents

You are probably here to build a connector that sends data from some system (a PLC, a gateway, an ERP, a MES, a scanner app, a spreadsheet) into OptiPeople's cloud platform, **OptiCloud**. This repo is your context. Read it before you write code.

## Read in this order

1. [docs/overview.md](docs/overview.md): the data model, the four channels and the decision matrix.
2. The doc for each data type you need, in [docs/data/](docs/data/).
3. The doc for each channel you will use, in [docs/channels/](docs/channels/).
4. [docs/guides/gotchas.md](docs/guides/gotchas.md): every sharp edge we know about.
5. [docs/guides/connector-checklist.md](docs/guides/connector-checklist.md): the steps, from gathering credentials to handover.

Working code: [examples/](examples/). JSON Schemas for device messages: [schemas/iot-hub/](schemas/iot-hub/). Where to get the API spec (swagger): [openapi/README.md](openapi/README.md).

## Rules

1. **Trust the confidence tags.** Claims are marked **Verified**, **Inferred** or **Unconfirmed**. Do not build on an Unconfirmed claim without testing it, and tell the human when you rely on an Inferred one. Open questions are in [docs/reference/open-questions.md](docs/reference/open-questions.md).
2. **Never write secrets into code or git.** Device keys, SAS tokens, access codes and passwords come from environment variables or a secret store. Use placeholders in examples.
3. **Use event time.** Send the time the event happened, in UTC ISO 8601 with `Z`. Only IoT Hub, External `SetMachinePartInformation`, MCP tools and list rows carry a client timestamp; most REST "manual" calls use server time.
4. **Configure names first.** Counter internal names, telemetry identifiers (lowercase) and stop-cause names must exist on the machine in OptiCloud. Nothing reports an unknown name: unknown telemetry identifiers are dropped (Inferred, one field log); an unknown stop-cause text is auto-created as a new, unplanned stop cause, matched case-insensitively and not trimmed (Verified live 2026-12-17, S1), so send only a fixed, trimmed set of names; what happens to unknown counter names (I1) is Unconfirmed, see [open-questions](docs/reference/open-questions.md).
5. **Check `errors` on every REST response.** HTTP 200 can carry an error.
6. **Be idempotent.** Know which calls are safe to repeat (see the gotchas). Counters are deltas, so a resend double-counts. Keep a persisted outbox and a "sent" watermark.
7. **Respect the rate limit.** At most 1 IoT Hub message per 5 seconds per device. Put several values in one message.
8. **Don't guess endpoints.** If it is not in these docs or in the OptiPeople swagger (see [openapi/README.md](openapi/README.md)), it probably does not exist. Never commit a copy of the swagger to a public repo.
9. **Writes to production change customers' OEE.** Test on a test machine or staging, and ask the human before you send data to a live customer machine.
10. **Ask OptiPeople, not the customer**, for device identities, access codes, service accounts and anything about how OptiCloud configures machines.

## Keeping this repo correct

If you learn something new while you build a connector (an answer to an open question, a new gotcha, a changed endpoint), update the relevant doc in a pull request. Change its confidence tag and add the source. Keep the "Last verified" date honest.
