# Skills

`opti-integration/` is the Claude skill OptiPeople uses org-wide when building or
debugging integrations into OptiCloud. Its `SKILL.md` holds the workflow and the
field lessons; the docs themselves stay in this repo.

Build the uploadable package (copies `AGENTS.md`, `docs/`, `schemas/` and
`examples/` into the skill as `references/`, then zips it):

    node skills/build.mjs     # -> skills/dist/opti-integration.skill

Upload `opti-integration.skill` where the organisation manages its skills
(claude.ai → organisation settings → skills). Rebuild and re-upload whenever
the docs change, so the snapshot in the skill stays current.
