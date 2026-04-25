# Agentify Professional Services

UiPath Managed Coded App that turns process inputs (BRD/SOP, walkthrough video, transcript, meeting URL) into ready-to-build UiPath automation artifacts via an Agentic AI pipeline.

## Pipeline

```
Input  →  ADD  →  ASDD  →  Test Cases  →  Code Gen
         (PDD)            (functional + UAT)   (Studio handoff)
```

Each stage is browser-driven: an LLM call (UiPath LLM Gateway → Claude Opus by default) generates the stage's structured JSON + markdown output, the user reviews and approves it inline, then the next stage runs. Stages can also be restarted on failure.

## Stack

- **Vite + React 18 + TypeScript** SPA, no backend.
- **State persistence**: UiPath Data Fabric Entities (Project / Stage / Artifact / Approval / LLMRun).
- **Blob storage**: UiPath Storage Buckets (raw uploads, stage output JSON + Markdown, generated images).
- **LLM**: UiPath LLM Gateway, configurable model (defaults to `anthropic.claude-opus-4-7`).
- **Markdown rendering**: `streamdown` (which bundles `remark-gfm`, `rehype-sanitize`, `rehype-harden`).
- **Editing**: CodeMirror 6 + `@uiw/react-md-editor` (lazy-loaded).
- **Diagrams**: `mermaid` (lazy-loaded).
- **Export**: `docx` for Word, `exceljs` for Excel, `jszip` for the Studio bundle.
- **Source extraction**: `mammoth` (.docx), `pdfjs-dist` (.pdf), inline transcript/text.

The app talks to UiPath directly via the official `@uipath/uipath-typescript` SDK — no proxy backend, no `/api/*` routes.

## Architecture

The app is a single-page React bundle that the user's browser loads from UiPath Apps and that talks straight to the tenant's Data Fabric, Buckets, and LLM Gateway via the SDK. There is no application server in between.

```mermaid
flowchart LR
  User((User))

  subgraph Browser["Browser — Vite SPA"]
    direction TB
    Routes["Routes<br/>HomePage · JobsPage · JobDetailPage"]
    Stages["Stage Runners<br/>ADD → ASDD → Test Cases → Code Gen"]
    Adapter["Data Adapter<br/>cache + invalidation + polling"]
    SDK["@uipath/uipath-typescript SDK"]
    JobImage["JobImage<br/>image:// resolver"]

    Routes --> Adapter
    Stages --> Adapter
    Adapter --> SDK
    Routes --> JobImage
    JobImage --> SDK
  end

  subgraph UiPath["UiPath Cloud — managed tenant"]
    direction TB
    Apps["UiPath Apps<br/>hosts the bundle"]

    subgraph DataFabric["Data Fabric — Entities"]
      direction TB
      ProjectE["Project"]
      StageE["Stage"]
      ArtifactE["Artifact"]
      ApprovalE["Approval"]
      LLMRunE["LLMRun"]
    end

    subgraph Buckets["Storage Buckets"]
      direction TB
      Raw["projects/JOB/raw/<br/>uploaded source + extracted images"]
      Output["projects/JOB/stages/KIND/output/<br/>content.json + content.md"]
      Bundle["projects/JOB/stages/code_gen/bundle/<br/>Studio handoff zip"]
    end

    LLM["LLM Gateway<br/>anthropic.claude-opus-4-7"]
    end

  Studio["UiPath Studio<br/>uipath-studio:// deep link"]

  User -- loads --> Apps
  Apps -. serves bundle .-> Browser
  SDK <-- "Entities CRUD" --> DataFabric
  SDK <-- "uploadFile / getReadUri" --> Buckets
  Stages -- "chat completions" --> LLM
  Routes -- "Open in Studio" --> Studio

  classDef uipath fill:#FFE4D6,stroke:#FA4616,color:#172125
  classDef browser fill:#E6F2F8,stroke:#0E40A8,color:#172125
  class Apps,DataFabric,Buckets,LLM,ProjectE,StageE,ArtifactE,ApprovalE,LLMRunE,Raw,Output,Bundle uipath
  class Routes,Stages,Adapter,SDK,JobImage browser
```

### UiPath components used

| Component | What it stores / does | Where it shows up in code |
|---|---|---|
| **UiPath Apps** | Hosts the built SPA, injects tenant identity via meta tags so the SDK auto-authenticates without env vars in production. | `src/main.tsx`, `src/uipath/client.ts` |
| **Data Fabric — Entities** | Five entities (`Project`, `Stage`, `Artifact`, `Approval`, `LLMRun`) hold metadata + small previews. Job status is derived from the stage rows at read time. Provisioned by `npm run provision:entities`. | `src/uipath/entities.ts`, `scripts/provisionEntities.mjs` |
| **Storage Buckets** | Holds anything bigger than 10 KB (Data Fabric `MULTILINE_TEXT` cap): the raw uploaded BRD/transcript/video, extracted screenshots, the per-stage `content.json` + `content.md`, the Studio handoff zip. Path layout is `/projects/JOB/raw/...`, `/projects/JOB/stages/KIND/output/...`, `/projects/JOB/stages/code_gen/bundle/...`. | `src/uipath/buckets.ts` |
| **LLM Gateway** | Tenant-scoped chat-completions endpoint. Used by ADD, ASDD, and Test Cases stage runners (Code Gen short-circuits the LLM path and writes a static Studio handoff brief). Default model `anthropic.claude-opus-4-7`, overridable via `VITE_UIPATH_LLM_MODEL`. Each call is audited as an `LLMRun` row (model, prompt version, in/out tokens, latency). | `src/uipath/llmGateway.ts`, `src/stages/*.ts` |
| **UiPath Studio** | Endpoint of the Code Gen handoff. The SPA opens `uipath-studio://open?stage=...` and falls back to a "Download bundle" link if the protocol handler isn't registered. | `src/uipath/dataAdapter.ts` (`openStageInStudio`), `src/ui/components/StudioHandoffView.tsx` |

### Per-stage data flow (one slice of the pipeline)

```mermaid
sequenceDiagram
  autonumber
  participant U as User (Browser)
  participant SR as Stage Runner
  participant DF as Data Fabric
  participant B as Storage Bucket
  participant L as LLM Gateway

  U->>SR: Approve previous stage
  SR->>DF: Update Stage.status = "running"
  SR->>B: Read prior stage output (content.md / .json)
  SR->>L: Chat completions (system + user prompt)
  L-->>SR: Structured JSON + markdown
  SR->>B: Upload content.json + content.md
  SR->>DF: Update Stage row (outputBucketPath, contentMd preview, version++)
  Note right of SR: invalidate getStage / getJob / listJobs caches
  loop every 4s (visibility-aware)
    U->>DF: subscribeJobEvents tick → getJob
    U->>B: getStage → bucket download (skipped on (id,version) cache hit)
  end
  U-->>U: Re-render with new draft
  U->>SR: Approve / Reject
```

The "polling is the live feed" loop is a single `subscribeJobEvents` subscription per detail page — there's no SSE / WebSocket, and no parallel polling loops. See `src/uipath/dataAdapter.ts` `subscribeJobEvents`.

## Routes

- `/` — landing + upload form, plus live job stats and recent runs.
- `/jobs` — Kanban board of all in-flight runs (one column per pipeline stage).
- `/jobs/:id` — job detail / mission control: hero with progress, live preview / completed draft / Studio handoff, side activity rail, bottom editor drawer.

Routes are `React.lazy`'d so `/` doesn't pull in the heavy editor bundle.

## Local development

```bash
npm install
npm run dev          # Vite on port 3001 (configurable via VITE_UIPATH_REDIRECT_URI)
npm run typecheck
npm run build
```

### Environment

Copy or create `.env` at the repo root with the variables below (only `VITE_*` ones are bundled into the browser):

```
# Tenant
VITE_UIPATH_BASE_URL=https://cloud.uipath.com/
VITE_UIPATH_ORG_NAME=<org>
VITE_UIPATH_TENANT_NAME=<tenant>

# Auth (pick one for local dev — Option A is simplest)
# A) Personal Access Token
VITE_UIPATH_SECRET=<pat>
# B) External OAuth App
VITE_UIPATH_CLIENT_ID=<client-id>
VITE_UIPATH_REDIRECT_URI=http://localhost:3001
VITE_UIPATH_SCOPE="OR.Administration.Read OR.Assets.Read OR.Buckets.Read OR.Buckets.Write ..."

# Folder & bucket scoping
VITE_UIPATH_FOLDER_ID=<int>
VITE_UIPATH_BUCKET_ID=<int>

# Data Fabric entity IDs (created by `npm run provision:entities`)
VITE_UIPATH_ENTITY_PROJECT_ID=<guid>
VITE_UIPATH_ENTITY_STAGE_ID=<guid>
VITE_UIPATH_ENTITY_ARTIFACT_ID=<guid>
VITE_UIPATH_ENTITY_APPROVAL_ID=<guid>
VITE_UIPATH_ENTITY_LLMRUN_ID=<guid>

# LLM Gateway
VITE_UIPATH_LLM_GATEWAY_PATH=/agenthub_/llm/api/chat/completions?api-version=2024-08-01-preview
VITE_UIPATH_LLM_MODEL=anthropic.claude-opus-4-7

# Provisioning-only (NOT exposed to browser; required only for `npm run provision:*`)
UIPATH_SECRET=<pat-with-DataFabric.Schema.Write>
```

**Managed Coded App deployment**: leave the auth fields blank — the UiPath Apps platform injects identity via meta tags and the SDK picks them up. The Vite dev origin proxy + `installDevOriginRewrite` shim only matter for local dev (CORS workaround).

### One-time setup scripts

```bash
npm run provision:entities    # Create the 5 Data Fabric entities (Project/Stage/...)
npm run provision:fields      # Migrate field set on existing entities
npm run probe:entities        # Sanity-check entity reachability
npm run probe:bucket          # Sanity-check bucket reachability
npm run probe:llm             # Smoke-test the LLM Gateway
npm run probe:job <id>        # Inspect a single job's row state
npm run reset:stale <stageId> # Force a stuck "running" stage back to pending
```

These run with `node` directly (not Vite) and need a `UIPATH_SECRET` PAT (no `VITE_` prefix).

## Project layout

```
src/
  config.ts                 Env loader (auth, folder/bucket IDs, entity IDs)
  main.tsx                  React entry; installs dev-origin fetch rewrite + theme
  devOriginRewrite.ts       Dev-only shim: rewrite UiPath absolute URLs to vite proxy
  stages/                   Pipeline runners — one file per stage + engine + registry
  prompts/                  System + user prompts for each stage
  uipath/
    client.ts               SDK construction (PAT / OAuth / managed)
    entities.ts             Per-entity repos (insert/update/byId/list/listActive)
    buckets.ts              Storage bucket helpers + path-segment sanitization
    dataAdapter.ts          UI-shaped API surface (listJobs/getJob/getStage/...)
    llmGateway.ts           LLM call wrapper
    jsonParsing.ts          Resilient JSON extraction for LLM responses
  export/
    docx.ts                 Word export (uses templates/)
    xlsx.ts                 Excel export
    bundle.ts               Studio handoff ZIP
    sourceExtract.ts        BRD/PDF/transcript → text + image extraction
  ui/
    App.tsx                 Header + lazy routes + suspense boundary
    routes/
      HomePage.tsx          Landing + upload + live stats + recent runs
      JobsPage.tsx          Kanban board of all jobs
      JobDetailPage.tsx     Mission control workspace
    components/             Reusable UI: editors, kanban, drawers, JobImage,
                            StageRunStats (token/latency/wrap pills), ...
    lib/
      api.ts                Re-exports from uipath/dataAdapter (one-line shim)
      sse.ts                Re-exports subscribeJobEvents (was real SSE in reference app)
      placeholders.ts       Detect "[TBD]" / "_Not yet drafted._" issues
      sectionStitch.ts      Whole-doc ↔ per-section markdown round-trip
      stageLiveness.ts      BroadcastChannel ping for orphan-stage detection
      statusLabels.ts       Single source of truth for status pills + input-type labels
      dateFormat.ts         formatRelativeTime + formatDuration helpers
scripts/                    Node CLIs (provisioning, probing, e2e tests)
public/                     Static assets served as-is by Vite
```

## Architecture notes

- **Job-level state is derived**, not stored. `Project` rows in Data Fabric only hold metadata; `Stage` row statuses are aggregated at read time by `deriveJobStatus` in `dataAdapter.ts`.
- **Stage output > 10 KB lives in buckets**, not on the row. Data Fabric `MULTILINE_TEXT` caps at 10k chars; `outputBucketPath` on the stage row points at the bucket key for the JSON + a parallel Markdown file.
- **Archived projects are filtered server-side**. `deleteJob` flips `status` to `'archived'`; `fetchJobsFresh` queries with `[status='active']` so archived rows never come down to the browser.
- **Polling is the live feed**. There is no SSE/WS — `subscribeJobEvents` polls `getJob` every 4 s, diffs the stage statuses, and emits synthetic events. Visibility-aware (paused while the tab is hidden), in-flight-safe.
- **Caching layer**: `listJobs`, `getJob`, `getStage` all have TTL + in-flight dedupe at the data-adapter level. Mutations call `invalidateJobsCache` / `invalidateJobCache(id)` / `invalidateStageCache(id)` to keep the UI honest. Stage cache is keyed on `(stageId, version, status)` so bucket downloads only re-run when the stage actually moved.
- **Optimistic approve**. Approving a stage flips the local `Job` immediately and jumps the active stage to the next phase, then fires `approveStage` in the background. The `subscribeJobEvents` tick reconciles any drift; on failure the optimistic state is rolled back.
- **Image handling**: stages emit `image://JOB/FILE` references. The render pipeline rewrites these to `https://uipath-image.invalid/JOB/FILE` to bypass `rehype-sanitize`'s default schema (which only allows `http(s)` for `<img src>`), then a custom `<JobImage>` component override resolves the real bucket bytes to a `blob:` URL on render. Both the marker host and `image://` regex restrict the job-id segment to a UUID. The `blob:` cache is bounded (LRU, 200 entries) and revokes object URLs on eviction.
- **LLM run telemetry**: every chat completion is persisted as an `LLMRun` row (model, prompt version, in/out tokens, latency, status). The detail page surfaces totals via `<StageRunStats>` (cumulative `gen` time, throughput, call count, wrap time) on the Hero, the Test Cases editor, and the Studio Handoff panel. Code Gen has no LLMRun rows because that stage doesn't call the LLM.
- **Path sanitization**: `src/uipath/buckets.ts` rejects path segments containing `..`, `/`, `\`, or control characters before composing a bucket key. Spaces, parens, ampersands, etc. in real-world filenames pass through.
- **Upload size cap**: 100 MB enforced client-side in `UploadForm`.

## Deployment

The repo builds to a static SPA (`npm run build` → `dist/`). Upload `dist/` as a UiPath Apps "Coded App" bundle. The platform serves it same-origin with the UiPath tenant, so the dev-origin proxy shim becomes a no-op.

## License

UNLICENSED — internal Agentify Professional Services project.
