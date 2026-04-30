# Agentify Professional Services Coded App

Browser-only UiPath Coded App for generating delivery artifacts from process
inputs. The app uploads a BRD/SOP or transcript, runs a template-driven LLM
pipeline, lets the user review/edit/approve each stage, and exports Word,
Excel, and Studio handoff artifacts.

There is no application server in this repo. The deployed SPA runs in the
user's browser and talks directly to UiPath Data Service, Storage Buckets, and
LLM Gateway through the UiPath TypeScript SDK plus `fetch`.

## Pipeline

```text
Upload source -> ADD -> ASDD -> Test Cases -> Code Generation
                 docx    docx     xlsx         Studio handoff bundle
```

Stage behavior:

- `ADD`: reads the uploaded BRD/SOP/transcript, loads the active ADD template,
  classifies the source into one of five automation archetypes (Core RPA,
  RPA + Agent, RPA + IXP, RPA + IXP + Agentic, Full Agentic), token-plans the
  call(s), runs single- or multi-chunk generation in parallel, sanitises any
  generated tables, stores generated JSON and Markdown, and waits for user
  approval.
- `ASDD`: requires approved ADD, loads the active ASDD template, injects UiPath
  skill catalog and solution-pattern rules, runs the same archetype-aware
  token-planned generation as ADD, sanitises tables, and waits for approval.
- `Test Cases`: requires approved ADD and ASDD plus an active Test Cases Excel
  template. It generates structured test case JSON in a single capped call,
  sanitises the rendered markdown tables, and exports to `.xlsx`.
- `Code Generation`: no LLM call. It writes a concise Studio handoff prompt and
  packages ADD.docx, ASDD.docx, TestCases.xlsx, briefing.md, and project.json.

Approving a stage starts the next stage in the browser. If the browser tab is
closed or refreshed during generation, the running stage can become orphaned;
the UI detects stale running stages and lets the user restart them.

## Runtime Architecture

```mermaid
flowchart LR
  User((User))

  subgraph Browser["Browser - React Coded App"]
    UI["Routes and Review UI"]
    Stages["Stage runners"]
    Adapter["Data adapter cache"]
    SDK["@uipath/uipath-typescript SDK"]
    Exports["DOCX/XLSX/ZIP exporters"]
  end

  subgraph UiPath["UiPath Cloud"]
    Apps["UiPath Apps hosting"]
    DS["Data Service entities"]
    Bucket["Storage Bucket"]
    LLM["LLM Gateway"]
    Studio["UiPath Studio"]
  end

  User --> Apps
  Apps --> Browser
  UI --> Adapter
  Stages --> Adapter
  Adapter --> SDK
  SDK <--> DS
  SDK <--> Bucket
  Stages --> LLM
  UI --> Exports
  Exports <--> Bucket
  UI --> Studio
```

Important runtime points:

- Managed deployment uses UiPath Apps injected meta tags for SDK auth.
- Local dev uses `.env` values and OAuth/PAT auth.
- Data Service and Bucket calls use the SDK route.
- LLM Gateway uses a separate logical tenant route in production when
  configured by `VITE_UIPATH_LLM_*`. This avoids the deployed Apps
  `api/GUID/GUID/agenthub_` route that can return `403 Forbidden`.

## UiPath Resources

### Data Service Entities

The app expects five entity IDs in `.env`:

| Entity | Purpose |
| --- | --- |
| `Project` | One row per job. Stores project name, owner, source metadata, active/archive state, current stage. |
| `Stage` | One row per pipeline stage. Stores kind, sequence, status, output bucket path, preview, version, timestamps, and error text. |
| `Artifact` | Raw uploaded files and stage-related binary artifacts. |
| `LLMRun` | One row per LLM request with model, prompt version, token counts, latency, and status. |
| `Template` | Uploaded ADD/ASDD/Test Cases templates and their `definition.json` metadata. |

Job status is derived from child stage rows at read time. The project row is
not the source of truth for pipeline progress.

Current persisted stage statuses are `pending`, `running`,
`awaiting_approval`, `approved`, and `rejected`. The UI maps
`awaiting_approval` to the review state and `rejected` to the failed state.

### Storage Bucket Layout

Large content is stored in the configured bucket because Data Service text
fields are limited.

```text
projects/{projectId}/raw/{artifactId}/{filename}
projects/{projectId}/raw/image-{n}/screenshot-{nn}.{ext}
projects/{projectId}/stages/{kind}/output/content.json
projects/{projectId}/stages/{kind}/output/content.md
projects/{projectId}/stages/code_gen/bundle/{filename}.zip
/templates/{templateId}/template.docx
/templates/{templateId}/template.xlsx
/templates/{templateId}/definition.json
```

Bucket path segments are guarded against traversal, slashes, and control
characters in `src/uipath/buckets.ts`.

## Templates

ADD, ASDD, and Test Cases generation is template-driven. New job creation is
blocked unless all three template kinds have an active template.

Template lifecycle:

- Admin uploads a template from `/templates`.
- ADD and ASDD templates must be `.docx` files with Word Heading 1/2/3 anchors.
- Test Cases templates must be `.xlsx` files with a sheet named
  `UAT Test Cases`.
- Upload creates a `Template` entity row and two bucket files: the binary
  template and `definition.json`.
- Admin marks one template active per kind.
- ADD/ASDD template editor lets admins mark blocks as static or dynamic and
  write per-block rules.
- Test Cases Excel upload is supported for export, but block-level Excel
  authoring is not implemented yet.

`definition.json` controls prompt construction:

- section headings and order
- static blocks to preserve from the template
- dynamic prose/table/diagram blocks to send to the LLM
- reference content from the original template
- block rules, table columns, fixed columns, and prompt version

Dynamic table output is guarded after LLM generation so row counts and locked
column values can be preserved when the template rules require it.

`npm run seed:templates` seeds bundled active defaults for ADD, ASDD, and Test
Cases. It is idempotent and skips a template kind that already has an active
template.

## Source Inputs

The upload form currently supports:

- BRD/SOP `.docx`
- BRD/SOP `.pdf`
- Transcript `.txt` / `.md`
- Video/audio files are accepted as artifacts by the UI, but there is no
  browser-side transcription pipeline in this repo. For generation quality,
  upload a transcript when the source is a recorded walkthrough.

Source extraction runs in the browser:

- `.docx`: text via `mammoth`, images via `jszip` document relationship parsing
- `.pdf`: text and rendered page images via `pdfjs-dist`
- text/markdown: direct text read

Extracted images are uploaded to the bucket and referenced as
`image://{projectId}/{filename}`. The review UI resolves those references to
authenticated `blob:` URLs. ADD generation only attaches images to the
Keystroke Steps block.

## LLM Gateway

LLM calls are centralized in `src/uipath/llmGateway.ts`.

Request shape:

- endpoint: `/agenthub_/llm/api/chat/completions?api-version=2024-08-01-preview`
- auth: bearer token from the UiPath SDK
- folder header: `X-UIPATH-OrganizationUnitId`
- model header: `X-UiPath-LlmGateway-NormalizedApi-ModelName`
- timeout header: `X-UIPATH-LLMGateway-TimeoutSeconds: 300` (gateway max)
- default model: `anthropic.claude-opus-4-7`
- per-call output cap: `MAX_PER_CALL_OUTPUT_TOKENS = 24,000`
  (`src/uipath/tokenBudget.ts`) sent as `max_tokens`. Empirically Opus 4.7
  generates ~100 tok/sec, so 24k caps wall clock around 240s — leaves ~60s
  margin under the 300s gateway window.

### Call planning (token-aware chunking)

ADD and ASDD route every generation through `planAddCalls` in
`src/uipath/tokenBudget.ts`:

- Estimates each block's output tokens (prose `block.maxChars / 4`, table
  `rows × cols × 30`, diagram 500, plus 150 overhead).
- If total output ≤ 24k tokens **and** total per-call ≤ 124k tokens
  (`MODEL_CONTEXT_TOKENS - SAFETY_BUFFER_TOKENS`), runs a **single LLM call**.
- Otherwise bin-packs blocks into the **minimum** number of chunks where each
  chunk's output budget fits 24k, balanced (`packBalanced`) so wall clock
  (= `max(chunk latencies)` since chunks run in `Promise.all`) is minimised.
- Keystroke block stays whole — it's the only block allowed to bind images.

Console logs the plan as
`[add] plan: kind=… sourceTokens=… blocks=… chunks=…` and per-chunk
estimates as
`[add] chunk i/N (… (k blocks)): systemLen=… userLen=… estTokens=…`.

### Automation archetype classification

ADD and ASDD frame the document around one of five archetypes:
`core_rpa`, `rpa_plus_agent`, `rpa_plus_ixp`, `rpa_plus_ixp_agentic`,
`full_agentic`. Out-of-scope sections render as
`Not applicable for {label} solutions.` rather than the generic SME
placeholder.

- **Single-call path** classifies inline — the LLM emits `automation_scope`
  as the first JSON key and self-frames every block.
- **Multi-chunk path** runs a small pre-flight classifier
  (`classifyAutomationScope` in `src/prompts/automationScope.ts`,
  `temperature: 0`, `maxTokens: 200`) so every chunk uses the same archetype
  and the document stays internally consistent.

Both paths log the result and write an `LLMRun` row with
`promptVersion = '<base>-classifier'` (multi-chunk) or `<base>-single`
(single-call).

### Telemetry

Each chunk and the classifier each emit one `LLMRun` row as soon as the
response returns. Per-stage `StageRunStats` reads the rolled-up counts
(tokens, generation time, calls, wrapped wall clock) for the hero pills.
Test Cases is one LLM call. Code Gen is zero.

### Markdown table sanitization

Every dynamic_table output runs through
`sanitizeMarkdownTableStructure` (`src/templates/dynamicTableGuard.ts`)
before the rule-gated `guardDynamicTableMarkdown`. The sanitiser fixes
malformed separator rows, trailing empty columns, and cell-count
mismatches by detecting the canonical column count via majority vote and
rewriting every row. The system prompt also includes a
`## Markdown table rules` block per chunk telling the LLM the contract
upfront. Both layers run for ADD, ASDD, and the rendered Test Cases
markdown.

### Local vs Deployed LLM Route

Local dev can use the same values for SDK and LLM:

```env
VITE_UIPATH_BASE_URL=https://staging.uipath.com/
VITE_UIPATH_ORG_NAME=ps_india
VITE_UIPATH_TENANT_NAME=ProfServ
```

Managed Coded App deployment injects SDK meta tags like:

```text
uipath:base-url=https://staging.api.uipath.com
uipath:org-name={orgGuid}
uipath:tenant-name={tenantGuid}
```

That route is valid for many SDK calls, but LLM Gateway may require the logical
cloud route. Configure these optional values so deployed LLM calls use the
logical route while SDK auth still uses managed meta tags:

```env
VITE_UIPATH_LLM_BASE_URL=https://staging.uipath.com/
VITE_UIPATH_LLM_ORG_NAME=ps_india
VITE_UIPATH_LLM_TENANT_NAME=ProfServ
```

If the `VITE_UIPATH_LLM_*` values are absent, they fall back to
`VITE_UIPATH_BASE_URL`, `VITE_UIPATH_ORG_NAME`, and
`VITE_UIPATH_TENANT_NAME`.

## Review, Preview, and Export

Review stages render generated output from bucket `content.md` and
`content.json`.

- ADD and ASDD use the uploaded Word template when exporting.
- Test Cases uses the active uploaded Excel workbook when available.
- Preview renders generated Word output in a modal with `docx-preview`.
- Placeholders such as `To be completed by SME` are highlighted in the UI and
  Word export.
- Markdown bullets are preserved as bullets in Word where the template block is
  prose; heading numbering remains template-driven.
- The Studio handoff bundle is generated in the browser with `jszip`.

Export entry points are hash routes intercepted by
`src/ui/exportClickInterceptor.ts`, for example:

```text
#/export/docx/{stageId}
#/export/xlsx/{stageId}
#/export/zip/{stageId}
```

## Local Development

```bash
npm install
npm run dev
npm run typecheck
npm run build
```

Vite runs on the port from `VITE_UIPATH_REDIRECT_URI`; default is `3001`.
`src/devOriginRewrite.ts` rewrites UiPath absolute URLs to the Vite proxy only
in dev mode to avoid browser CORS issues.

### Environment

Create `.env` in the repo root. Only `VITE_*` values are bundled into the
browser.

```env
# Tenant / SDK route for local dev
VITE_UIPATH_BASE_URL=https://staging.uipath.com/
VITE_UIPATH_ORG_NAME=<org>
VITE_UIPATH_TENANT_NAME=<tenant>

# Local auth option A: PAT/bearer token
VITE_UIPATH_SECRET=<token>

# Local auth option B: OAuth external app
VITE_UIPATH_CLIENT_ID=<client-id>
VITE_UIPATH_REDIRECT_URI=http://localhost:3001
VITE_UIPATH_SCOPE=OR.Administration.Read OR.Assets.Read OR.Buckets.Read OR.Buckets.Write OR.Execution.Read OR.Folders OR.Jobs OR.Queues.Read OR.Tasks PIMS Traces.Api DataFabric.Data.Read DataFabric.Data.Write DataFabric.Schema.Read ConversationalAgents

# Folder and bucket
VITE_UIPATH_FOLDER_ID=<folder-id>
VITE_UIPATH_BUCKET_ID=<bucket-id>

# Data Service entity IDs
VITE_UIPATH_ENTITY_PROJECT_ID=<guid>
VITE_UIPATH_ENTITY_STAGE_ID=<guid>
VITE_UIPATH_ENTITY_ARTIFACT_ID=<guid>
VITE_UIPATH_ENTITY_LLMRUN_ID=<guid>
VITE_UIPATH_ENTITY_TEMPLATE_ID=<guid>

# LLM Gateway
VITE_UIPATH_LLM_BASE_URL=<logical-cloud-base-url>
VITE_UIPATH_LLM_ORG_NAME=<logical-org-name>
VITE_UIPATH_LLM_TENANT_NAME=<logical-tenant-name>
VITE_UIPATH_LLM_GATEWAY_PATH=/agenthub_/llm/api/chat/completions?api-version=2024-08-01-preview
VITE_UIPATH_LLM_MODEL=anthropic.claude-opus-4-7
VITE_UIPATH_LLM_MAX_OUTPUT_TOKENS=128000

# Node scripts only. Do not expose as VITE_*.
UIPATH_SECRET=<pat-with-required-admin-scopes>
```

For managed deployment, leave browser auth secrets out of the bundle. UiPath
Apps injects client ID, scope, base URL, org, tenant, and redirect URI.

## Scripts

```bash
npm run provision:entities    # Create/migrate the five Data Service entity schemas
npm run seed:templates        # Seed active ADD, ASDD, and Test Cases templates
npm run diagnose:binding      # Diagnose template -> output binding
npm run probe:entities        # Check entity access
npm run probe:bucket          # Check bucket access
npm run probe:llm             # Smoke-test LLM Gateway
npm run probe:job <id>        # Inspect one job
npm run test:e2e              # Browserless tenant smoke test
npm run test:docx             # DOCX export smoke test
npm run test:images           # Source image extraction smoke test
npm run reset:stale <stageId> # Reset stuck running stage
```

Provisioning and probe scripts run in Node, not Vite. They use `UIPATH_SECRET`
and the same tenant/entity/bucket IDs from `.env`.

`provision:entities` also adds missing fields to existing entities. The old
separate field-migration script was removed during cleanup.

## Deployment

Build, package, publish, then deploy/upgrade through the UiPath CLI:

```bash
npm run typecheck
npm run build
uip codedapp pack dist -n agentifydelivery --version <version> --description "agentifydelivery"
uip codedapp publish -n agentifydelivery --version <version> --type Web
uip codedapp deploy -n agentifydelivery
```

The deploy command may prompt for a folder. The current app has been deployed
to the `Keyul` folder in staging.

## Project Layout

```text
src/
  config.ts                 Runtime env loader
  main.tsx                  React entrypoint, prints `[boot] build=<sha>` line
  devOriginRewrite.ts       Dev-only fetch rewrite for Vite proxy
  auth/                     Admin-role and current-user helpers
  stages/                   ADD, ASDD, Test Cases, Code Gen runners
  prompts/                  Prompt builders, ADD/ASDD/Test Case prompts,
                            archetype classifier (`automationScope.ts`),
                            UiPath skill catalog
  templates/                TemplateDefinition model, DOCX parsing helpers,
                            structural + rule-gated table guards
  uipath/
    client.ts               SDK construction: PAT, OAuth, managed meta tags
    entities.ts             Data Service repository layer
    buckets.ts              Storage bucket helpers and path builders
    dataAdapter.ts          UI-facing job/stage/template API
    llmGateway.ts           LLM Gateway fetch wrapper (300s timeout header)
    tokenBudget.ts          Per-call token estimator + bin-packing planner
    jsonParsing.ts          LLM JSON repair/extraction
  export/
    sourceExtract.ts        DOCX/PDF/text extraction and image extraction
    docx.ts                 Template-aware Word export and preview source
    xlsx.ts                 Test Cases Excel export
    bundle.ts               Studio handoff ZIP export
    stageDocxInput.ts       Stage output -> export input mapping
  ui/
    App.tsx                 Header and lazy routes
    routes/                 Home, Jobs, Job Detail, Templates, Template Editor
    components/             Editors, previews, dialogs, gallery, kanban, handoff view
    lib/                    UI shims, formatting, liveness, placeholder helpers
scripts/                    Provision, seed, probe, and smoke-test CLIs
public/                     Static assets
```

## Operational Notes

- The app is browser-driven. Long-running LLM calls stop if the active tab is
  closed or reloaded.
- `subscribeJobEvents` is polling, not SSE/WebSocket. It polls stage state and
  emits synthetic UI events.
- Stage output cache keys include stage ID, version, and status so bucket
  content is reloaded only when a stage changes.
- `deleteJob` removes project bucket files first, then child entity rows, then
  the project row.
- Active template cache is short-lived and invalidated on upload, activation,
  archive, delete, and definition update.
- Code Gen intentionally stores only handoff instructions and prompt. ADD,
  ASDD, and Test Cases content stays in the exported documents and bundle.
- The deployed bundle stamps `[boot] build=<git short SHA> time=<ISO>` to the
  console on page load via `vite.config.ts` `define`. Use it to confirm the
  app you opened is the bundle you just built.
- Cloudflare may return `524` if a single LLM response exceeds the gateway
  window. The planner caps each call at 24k output tokens and the gateway
  carries `X-UIPATH-LLMGateway-TimeoutSeconds: 300`. If 524s reappear, lower
  `MAX_PER_CALL_OUTPUT_TOKENS` in `src/uipath/tokenBudget.ts` rather than
  retrying — `chatComplete` does not retry on 524.

## License

UNLICENSED - internal Agentify Professional Services project.
