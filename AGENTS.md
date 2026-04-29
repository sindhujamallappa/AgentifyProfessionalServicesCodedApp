# AGENTS.md

Guidance for Codex and other coding agents working in this repository.

Read `CLAUDE.md` first for detailed architecture notes and repo-specific
pitfalls. Read `README.md` for the user-facing setup, runtime flow, and UiPath
resource map.

## Working Rules

- This is a browser-only UiPath Coded App. Do not add backend `/api` routes or
  server-side components.
- Prefer the existing React, Vite, TypeScript, UiPath SDK, bucket, and Data
  Service patterns already in the repo.
- Use `rg` for search and `apply_patch` for manual edits.
- Do not revert user changes in the working tree.
- Validate non-trivial changes with `npm run typecheck`, `npm run build`, and
  `npx knip` when relevant.
- Do not run tenant-mutating scripts such as `npm run provision:entities` or
  `npm run seed:templates` unless the user explicitly asks.

## Current Shape

- Pipeline stages are ADD, ASDD, Test Cases, and Code Generation.
- Required Data Service entities are `Project`, `Stage`, `Artifact`, `LLMRun`,
  and `Template`.
- Required active template kinds are `add`, `asdd`, and `test_cases`.
- Current stage statuses are `pending`, `running`, `awaiting_approval`,
  `approved`, and `rejected`.
- Generated stage output larger than the row preview belongs in the configured
  Storage Bucket under `projects/{projectId}/stages/{kind}/output/`.

## Cleanup Decisions To Preserve

- Do not reintroduce the removed `AgentifyApproval` entity.
- Do not reintroduce `provision:fields` or `scripts/addEntityFields.mjs`; field
  migration is handled by `npm run provision:entities`.
- Do not reintroduce old `pdd`/`sdd` stage compatibility paths. The remaining
  `pdd_doc` input type is only the BRD/SOP upload tab label and is still used.
- Do not reintroduce the legacy `complete` stage status.
- Do not bring back unused markdown editor/theme dependencies unless a current
  feature needs them.

