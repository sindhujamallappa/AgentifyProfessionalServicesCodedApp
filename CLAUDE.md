# CLAUDE.md

Context for AI assistants working on this repository. Read this first.

## What this app is

UiPath Managed Coded App for Professional Services. Vite + React + TypeScript SPA, no backend. Drives a 4-stage Agentic AI pipeline (ADD → ASDD → Test Cases → Code Gen) by talking directly to UiPath Data Service entities, Storage Buckets, and the LLM Gateway via the official `@uipath/uipath-typescript` SDK.

See `README.md` for the user-facing overview, env setup, and project layout.

## How to work in this repo

- `npm run typecheck` is the fast feedback loop — run it after any non-trivial change. CI is `tsc --noEmit`.
- `npm run dev` boots Vite on port 3001. Auth + entity IDs come from `.env` (see README).
- `npm run build` runs `tsc -b && vite build`; this is what UiPath Apps deploys.
- Node scripts under `scripts/*.mjs` include provisioning, template seeding, probes, stale-stage reset, and tenant smoke tests. They use `UIPATH_SECRET` (no `VITE_` prefix) -- different env var than the browser bundle.
- There is no test runner wired in for unit tests; `scripts/e2eTest.mjs` exercises the pipeline end-to-end against a real tenant.

## Style conventions

- **Terse comments only.** Explain *why* (non-obvious constraint, prior incident, surprising behavior). Never narrate *what* the code does — well-named identifiers cover that. Multi-paragraph block comments and `JSDoc` paragraphs are not the norm here; one-line "this is here because X" is.
- **Prefer `Edit` over `Write`** for existing files. Don't rewrite a 1000-line file because of a 5-line change.
- **Don't add features that weren't asked for.** No speculative refactors, no extra error handling for cases that can't happen, no backwards-compat shims when the change is local.
- **Validate at boundaries, trust internally.** External I/O (uploads, LLM responses, user input) gets validated; internal callers don't.
- **No emojis** in code or commit messages unless explicitly requested.

## Where things live

| Concern | File |
|---|---|
| Env / config loading | `src/config.ts` |
| Stage runners | `src/stages/{add,asdd,testCases,codeGen}.ts` + `engine.ts` |
| Stage prompts | `src/prompts/*.ts` |
| UiPath SDK wrappers | `src/uipath/{client,entities,buckets,llmGateway,jsonParsing}.ts` |
| UI ↔ data API | `src/uipath/dataAdapter.ts` (re-exported via `src/ui/lib/api.ts`) |
| Routes (lazy-loaded) | `src/ui/routes/{HomePage,JobsPage,JobDetailPage}.tsx` |
| Reusable components | `src/ui/components/` |
| Status / input-type labels | `src/ui/lib/statusLabels.ts` (`getStatusMeta`, `getInputTypeLabel`) — unify any new pill there, don't redefine inline |
| Time formatting | `src/ui/lib/dateFormat.ts` (`formatRelativeTime`, `formatDuration`) |
| LLM run telemetry pills | `src/ui/components/StageRunStats.tsx` (tokens · gen + tok/s · calls · wrapped); used in JobDetailPage Hero (inline copy), TestCaseEditor, StudioHandoffView |
| Theme tokens | `src/ui/globals.css` |
| Pipeline metadata | `src/ui/components/brand/lifecycle.ts` (single source of truth for stage labels/order) |

## Architecture quirks worth knowing up front

### Data is in UiPath, not in the app

- 5 Data Service entities: `Project`, `Stage`, `Artifact`, `LLMRun`, `Template`. IDs are GUIDs; they live in `.env`. `npm run provision:entities` creates or migrates them, including missing fields on existing entities. `npm run seed:templates` seeds active ADD, ASDD, and Test Cases defaults.
- Job-level status is **derived** from child stages by `deriveJobStatus` in `dataAdapter.ts`. There is no separate pipeline `status` field exposed at the job level. `Project.status: 'active' | 'archived'` is only a visibility flag for existing rows; active job lists read through `projects.listActive()`.
- `Stage.status` is limited to `pending`, `running`, `awaiting_approval`, `approved`, and `rejected`. Do not reintroduce the old `complete` status.
- `deleteJob` is a hard purge. It first deletes bucket files under `projects/{id}/`; if storage cleanup fails, it leaves Data Service rows so the user can retry. After bucket cleanup, it deletes `LLMRun`, `Artifact`, `Stage`, and `Project` rows. If child-row cleanup fails after storage cleanup, it still deletes the project row so active lists drop the job.
- Stage output > 10 KB goes to buckets (`MULTILINE_TEXT` caps at 10k chars). The row carries `outputBucketPath` + a `contentMd` preview; the full JSON + Markdown live at `/projects/{id}/stages/{kind}/output/`.
- `StageOutput` carries `token_usage`, `generation_ms` (sum of `latencyMs` across LLMRun rows), and `run_count` (number of LLMRun rows). `StageDetail` carries `started_at` / `completed_at` for wrap-time calculations. `StageRunStats` reads all of these.

### Caching layer in `dataAdapter.ts`

- `listJobs`, `getJob`, and `getStage` all have TTL + in-flight dedupe.
- `getStage` is keyed on `(stageId, version, status)` — same reference returned on cache hit so React's `setState` becomes a no-op and downstream renderers (Streamdown / DocumentEditor) don't re-mount.
- Mutations must invalidate: `invalidateJobsCache()`, `invalidateJobCache(id?)`, `invalidateStageCache(id?)`. See `saveStageOutput`, `approveStage`, `restartStage`, `deleteJob` for the pattern.
- Polling loops pass `{ force: true }` to bypass TTL while still benefiting from in-flight dedupe.
- `imageBlobUrlCache` is an LRU bounded at 200 entries; on eviction it calls `URL.revokeObjectURL` to release the underlying Blob. Use `imageBlobCacheTouch(path, url)` (not `Map.set` directly) when adding entries so the LRU stays consistent.

### Optimistic approve

`onApprove` in `JobDetailPage.tsx` does NOT await `approveStage` + `getJob` before moving the UI. It synchronously flips the current stage to `approved` in local `Job` state, jumps `activeStageId` to the next stage, and only *then* fires `approveStage` in the background. The polling subscription reconciles any drift on the next 4 s tick. On failure the optimistic `Job` is rolled back. **Don't reintroduce the awaited `getJob` after `approveStage`** — the visible multi-second pause was the original bug.

### Polling is the live feed

There is no SSE / WebSocket. `subscribeJobEvents` in `dataAdapter.ts`:

- Chained `setTimeout` (no overlap on slow networks).
- Visibility-aware — paused while the tab is hidden, kicked on `visibilitychange → visible`.
- In-flight `refetchPending` flag handles "user came back mid-fetch".
- Pushes the fresh `Job` through `onJob` so the UI doesn't need a parallel `getJob` poll. **Don't add a second polling loop on top of this** — that was the bug in the reference app this version fixed.

The home page and jobs page have their own polling loops (10 s and 5 s), with the same hygiene shape. Mirror that shape if you add another live view.

### Image rendering pipeline (this caused real pain — read carefully)

Stages emit screenshot references as `image://JOB/FILE` URLs in markdown. Rendering them through Streamdown breaks in two non-obvious ways:

1. **Streamdown's bundled `rehype-sanitize` strips non-`http(s)` `<img src>`**. `image://`, `blob:`, `data:` all get silently stripped, then `rehype-harden` replaces the bare `<img>` with `<span>[Image blocked: <alt>]</span>`. There is no console error.
2. **The UiPath bucket SDK is asymmetric on path leading slashes**. Upload accepts paths without a leading slash. Listing reports paths *with* a leading slash. `getReadUri` requires the form listing returns or it 404s silently.

Fix in this repo:

- `rewriteImageUrlsForRender(md)` in `src/uipath/dataAdapter.ts` rewrites `image://JOB/FILE` → `https://uipath-image.invalid/JOB/FILE` (sanitize-friendly) and promotes `[alt](image://…)` link syntax to `![alt](image://…)` image syntax. **Apply this at every Streamdown call site** (it's idempotent), not just inside async-resolve effects — Streamdown can render before the effect settles.
- `imageBucketPath` in `src/uipath/buckets.ts` always emits `/projects/...` with the leading slash.
- `JobImage` (`src/ui/components/JobImage.tsx`) is the `components.img` override on every Streamdown call. It decodes either `image://` or the marker host, hits the blob cache, falls back to `resolveJobImageUrl` for cache misses, and shows a small "Loading…" pill until the bucket fetch resolves. Both regexes constrain the job-id segment to a UUID and the filename to `[A-Za-z0-9._-]+`, so an LLM can't smuggle cross-project lookups through markdown.

If a screenshot doesn't render, check: (a) the markdown reaching Streamdown still has raw `image://` URLs (the rewrite isn't being called); (b) the bucket path you're requesting doesn't start with `/`; (c) the markdown uses `[alt](image://…)` link syntax that didn't get promoted; (d) the filename or job-id contains characters outside the allowed set (the JobImage regex rejects it silently).

### Bucket path sanitization

`src/uipath/buckets.ts:assertSafeSegment` runs on every user/LLM-derived path segment going into a bucket key. It rejects segments containing `..`, `/`, `\`, or control characters; everything else (spaces, parens, ampersands, unicode) passes through so real-world filenames like `UiBank BRD.docx` work. **Don't tighten the rule to a strict alphabet** — that breaks legitimate uploads. **Don't loosen it either** — these are the actual escape vectors.

### Code Gen does not call the LLM

`src/stages/codeGen.ts` short-circuits the LLM path and writes a static "Studio Handoff" briefing (steps + Autopilot prompt) directly to the bucket. There are no `LLMRun` rows for code_gen stages — so `<StageRunStats>` correctly hides the `gen` / `tok/s` / `calls` pills on that page. The `wrapped` pill still shows because it's purely from `started_at` / `completed_at` on the row.

### Routes are lazy

`App.tsx` uses `React.lazy` for the route modules. The home page no longer pulls in CodeMirror, streamdown, docx, exceljs, or jszip. If you add a new route that uses heavy deps, lazy-load it the same way.

The detail page also lazy-loads its heavy editors (`DocumentEditor`, `TestCaseEditor`, `CompletedDraftView`, `ImageGallery`) so they only download when an approved/review-ready stage actually has output to render. Keep the streaming-preview path eager — it's what users see during a run.

### LLM streaming preview (currently dormant)

`StreamingPreview` in `JobDetailPage.tsx` consumes `agent.token` events from `subscribeJobEvents`. The synthetic event source in `dataAdapter.ts` doesn't emit those today (only `agent.thinking` heartbeats), but the consumer is RAF-batched (token deltas accumulate in a ref, flush via `requestAnimationFrame`) so when the real token stream lands it won't trigger N React renders per second.

### Error UX is a banner, not a page replacement

Every page has the same shape: non-blocking banner with retry above the workspace. Initial-load failure (`!data && error`) is the only path that replaces the whole page. **Don't wipe the workspace on a transient polling failure** — the banner pattern preserves drawer state, scroll position, and editor contents.

## Memory directory

`/.claude/projects/<this-project>/memory/` has a `MEMORY.md` index plus per-topic files. Surprising/non-obvious findings (the Streamdown sanitize gotcha, the bucket leading-slash quirk) live there. Add to it when you discover something the next session shouldn't have to re-derive.

## What NOT to do

- Don't introduce a backend / `/api/` server. The reference app this was forked from had one; this version goes direct-to-UiPath.
- Don't reintroduce `AgentifyApproval`, `provision:fields`, `scripts/addEntityFields.mjs`, old `pdd`/`sdd` stage aliases, or the legacy `complete` stage status. Those were intentionally removed during cleanup.
- Don't add a second polling loop alongside `subscribeJobEvents`. The detail page used to have two parallel polls (3 s `refreshJob` + 4 s `subscribeJobEvents`); they've been merged. Adding a third undoes that.
- Don't change `getJob` / `getStage` to bypass the cache without thinking — polling loops rely on the cache to dedupe across components.
- Don't store stage output (>10 KB) on the entity row. Buckets are the destination; the row points at them.
- Don't try to make `image://` URLs work directly through Streamdown. The rewrite-to-marker-host approach is load-bearing.
- Don't reintroduce a CSP `<meta http-equiv>` tag in `index.html` without testing against real bucket signed URLs. UiPath bucket reads land on `*.blob.core.windows.net`; the previous attempt's `connect-src` blocked them and broke "Loading content…" everywhere. Also `frame-ancestors` is silently ignored when delivered via meta. CSP belongs on the host's response headers.
- Don't render LLM- or bucket-supplied HTML via `dangerouslySetInnerHTML`. The `content_html` field was removed from `StageOutput`; outputs are markdown + structured JSON only, rendered through Streamdown's sanitiser.
- Don't await `getJob` synchronously inside `onApprove` (or any other mutation handler) before flipping local state. The polling subscription is the truth source; mutation handlers should update local state optimistically and let the next tick reconcile.
- Don't bypass `assertSafeSegment` when composing bucket paths from LLM output. If you need a new path builder, route it through that helper.
- Don't redefine status pills, input-type labels, or relative-time formatters inline in components. Use `src/ui/lib/{statusLabels,dateFormat}.ts`. Inline copies will drift (the previous "Uploaded" vs "Queued" mismatch was exactly this).
