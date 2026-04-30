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
| LLM call planner (token-aware chunking) | `src/uipath/tokenBudget.ts` (`planAddCalls`, `MAX_PER_CALL_OUTPUT_TOKENS`, `MAX_PER_CALL_TOKENS`) |
| Automation archetype detection + scope blocks | `src/prompts/automationScope.ts` (`classifyAutomationScope`, `buildAutomationScopeBlock`, `buildInlineAutomationScopeBlock`, `AUTOMATION_SCOPE_KEY`) |
| Template parsing / authoring model | `src/templates/{parseDocxBlocks,defaultDefinition,dynamicTableGuard,types}.ts` |
| Markdown table sanitizer (structural) | `src/templates/dynamicTableGuard.ts` (`sanitizeMarkdownTableStructure` — always-on, no rule gate) |
| UiPath SDK wrappers | `src/uipath/{client,entities,buckets,llmGateway,jsonParsing}.ts` |
| LLM JSON repair | `src/uipath/jsonParsing.ts` (`safeParseJson` — handles fences + truncation; key regex matches `[a-z0-9_]+`; see quirk below) |
| Build stamp injection | `vite.config.ts` defines `__BUILD_ID__` (git short SHA) + `__BUILD_TIME__` (ISO); logged on boot in `src/main.tsx` |
| UI ↔ data API | `src/uipath/dataAdapter.ts` (re-exported via `src/ui/lib/api.ts`) |
| Routes (lazy-loaded) | `src/ui/routes/{HomePage,JobsPage,JobDetailPage,TemplatesPage,TemplateEditorPage}.tsx` |
| Reusable components | `src/ui/components/` |
| Jobs Kanban view | `src/ui/components/KanbanBoard.tsx` (4 lifecycle columns, used inside `JobsPage.tsx`) |
| Header dropdowns | `src/ui/components/HeaderMenus.tsx` (`SystemStatusMenu`, `ActivityMenu`, `SettingsMenu`) |
| Template authoring UI | `src/ui/components/templates/{BlockEditor,TemplateCard,UploadTemplateDialog}.tsx` |
| Export entry points | `src/export/{docx,xlsx,bundle,sourceExtract,stageDocxInput}.ts` (lazy-imported by interceptor) |
| Hash-route export | `src/ui/exportClickInterceptor.ts` (`#/export/{docx\|xlsx\|zip}/{stageId}`) |
| Admin gating | `src/auth/role.ts` (`isAdminUser` — allowlist via `VITE_ADMIN_EMAILS`) |
| Mermaid theme tokens | `src/shared/mermaid.ts` (UiPath brand colors for diagrams) |
| Soft-deleted section marker | `src/shared/sectionDeletion.ts` (`DELETED_SECTION_MARKER`) |
| Status / input-type labels | `src/ui/lib/statusLabels.ts` (`getStatusMeta`, `getInputTypeLabel`) — unify any new pill there, don't redefine inline |
| Time formatting | `src/ui/lib/dateFormat.ts` (`formatRelativeTime`, `formatDuration`) |
| Placeholder / gap detection | `src/ui/lib/placeholders.ts` (`countPlaceholders`, etc. — drives `IssueBadge`) |
| Stage liveness probe | `src/ui/lib/stageLiveness.ts` (paired with BroadcastChannel reply in `engine.ts`) |
| Pending-delete coordination | `src/ui/lib/pendingJobDeletes.ts` (cross-component spinner + failure store) |
| Confirm dialogs | `src/ui/lib/confirms.ts` (`confirmDeleteJob` — single wording across entry points) |
| Dev-only fetch shim | `src/devOriginRewrite.ts` (rewrites UiPath URLs to Vite proxy in dev) |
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

### LLM call planning is token-aware, not block-count-aware

ADD and ASDD route every generation through `planAddCalls` in `src/uipath/tokenBudget.ts`. The planner:

- Estimates each block's output tokens (prose: `block.maxChars / 4`; table: `rows × cols × 30`; diagram: 500) plus 150 overhead.
- Decides single-call vs multi-chunk by comparing total estimated output to `MAX_PER_CALL_OUTPUT_TOKENS` (24,000).
- For multi-chunk: balanced bin-packing (`packBalanced`) — minimum chunks that fit the cap, sized roughly equally so wall-clock = max(chunk latencies) is minimized. Falls back to `packBestFit` only on pathological inputs (single block too big for any bin).
- Keystroke block is never split across chunks — it owns image binding (`add.ts:findKeystrokeBlock`).

Don't reintroduce midpoint chunk splits (`first half / second half` shape). That was the old behaviour; it produced lopsided chunks and pushed one chunk past Cloudflare's 100s window. Current console log shape is `[add] plan: kind=multi  sourceTokens=…  blocks=…  chunks=…`.

### Per-call output cap and gateway timeout

UiPath gateway accepts up to 300s of generation time when the request carries `X-UIPATH-LLMGateway-TimeoutSeconds: 300` (added in `src/uipath/llmGateway.ts`). At Opus 4.7's observed ~100 tok/sec generation rate, that admits roughly 27k output tokens worst-case. We cap lower (`MAX_PER_CALL_OUTPUT_TOKENS = 24_000`) for ~60s margin.

Every chunk LLM call passes `maxTokens: MAX_PER_CALL_OUTPUT_TOKENS`. **Don't drop the explicit `maxTokens` on `chatComplete`** — the gateway default is `loadConfig().llm.maxOutputTokens` (128,000), which lets verbose chunks overrun the 300s window and 524 from Cloudflare. The 524 path is **not** retried by `chatComplete` (only 500 with `HttpClient.Timeout` body and transient network errors are).

Reproduced in: ADD (`src/stages/add.ts`), ASDD (`src/stages/asdd.ts`), Test Cases (`src/stages/testCases.ts`).

### Automation archetype framing

Five automation archetypes are recognised: `core_rpa`, `rpa_plus_agent`, `rpa_plus_ixp`, `rpa_plus_ixp_agentic`, `full_agentic`. The framing affects how out-of-scope sections render — they emit `Not applicable for {label} solutions.` (a real, user-facing answer) instead of the generic `To be completed by SME.` placeholder.

Two paths in `src/prompts/automationScope.ts`:

- **Single-call path:** `buildInlineAutomationScopeBlock()` adds a "classify and self-frame" block to the system prompt, and `AUTOMATION_SCOPE_KEY` ("automation_scope") is prepended to the JSON schema as the first key the LLM must emit. The merge step in `add.ts` / `asdd.ts` captures it for telemetry then `delete merged[AUTOMATION_SCOPE_KEY]` so it never renders as a section.
- **Multi-chunk path:** `classifyAutomationScope({ sourceExcerpt, folderId, model })` runs as a small pre-flight LLM call (`temperature: 0`, `maxTokens: 200`) returning one of the five enum values. Both chunks then receive `automationScope: <scope>` in `BuildSystemPromptOpts`, which renders the explicit `## Automation Scope` block uniformly. This guarantees both chunks frame the document identically — without the pre-flight, chunks could disagree (chunk 1 sees agent-leaning intro text, chunk 2 sees keystroke-leaning later text).

The classifier is fail-soft: parse failure or unrecognised value logs a warning, writes a `status: 'error'` `LLMRun` row, and proceeds without archetype framing. **Don't make the classifier blocking** — ADD/ASDD must always be able to complete.

Universal sections (AS-IS / TO-BE process maps, application list, requirements, environment, exception handling, sign-off, RACI, glossary, assumptions, overview prose) are always in scope regardless of archetype. The scope block explicitly enumerates them and tells the LLM never to mark them "Not applicable" — early versions over-triggered "Not applicable" on AS-IS / TO-BE for `full_agentic` BRDs because process maps were in the out-of-scope list. **Don't reintroduce "process maps that imply step-by-step deterministic execution" to the `full_agentic` out-of-scope list** — it broke universal sections.

`promptVersion` in `LLMRun` rows is suffixed `-classifier`, `-single`, or `-chunk{N}` so cost / latency are visible per call type.

### Markdown table sanitization is always-on

`sanitizeMarkdownTableStructure(markdown)` in `src/templates/dynamicTableGuard.ts` runs unconditionally on every dynamic_table block before the rule-gated `guardDynamicTableMarkdown` (which only fires for `fixedFirstColumn` / "preserve rows" tables). The sanitizer fixes three observed LLM mistakes:

1. Separator rows like `| --- - |` (extra dashes / spaces inside cells).
2. Header rows ending in trailing empty `| |` (extra column nobody asked for).
3. Cell-count mismatch between header / separator / data rows.

Strategy: detect the separator row, take the **mode** of cell counts across all rows in the table, rewrite the separator as `| --- | --- | … |`, then trim/pad every row to the canonical column count. Test Cases also runs the sanitizer on its hand-rolled markdown output (`testCases.ts:renderTestCasesMarkdown` → `sanitizeMarkdownTableStructure`). **Don't skip the sanitizer call for "trusted" outputs** — even hand-built tables can ship malformed if a cell value smuggles in a stray pipe.

The system prompt also tells the LLM the contract upfront: `buildMarkdownTableBlock` in `src/prompts/builder.ts` emits a `## Markdown table rules` block whenever any dynamic_table is present in the chunk. Two layers (prompt + sanitizer) means even when the LLM ignores the prompt, the rendered table is still valid GFM.

### `safeParseJson` regex matches digit-bearing keys

The default template's auto-generated keys are `block_1`, `block_47`, etc. (`src/templates/defaultDefinition.ts:102,132,144`). The regex fallback in `safeParseJson` matches `[a-z0-9_]+` — **don't narrow it back to `[a-z_]+`**. Without digits, the fallback misses every `block_N` key and dumps the entire LLM output into `fallbackFirstKey`, leaving every dynamic block empty in the editor.

Related: ADD's single-call path passes `parseKeys = [...chunk.outputKeys, AUTOMATION_SCOPE_KEY]` to `safeParseJson` so the fallback's "stuff into first key" branch lands on a real content block, **not** the to-be-deleted `automation_scope` key.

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

### Stage liveness — BroadcastChannel handshake

`runStage` in `src/stages/engine.ts` does two things while a stage is in-flight: (a) installs a `beforeunload` guard so closing the tab prompts (the LLM fetch dies with the tab and there is no resumable session on the gateway side); (b) opens a `BroadcastChannel('agentify-stage-runs')` and replies `i-run` to any `who-runs` ping for the matching stageId. `pingStageLive` in `src/ui/lib/stageLiveness.ts` is the other half — it pings and waits 1.5 s. Silence ⇒ no tab is running this stage ⇒ the row's `running` status is stale and the UI offers a "Restart" path. Fail-open on browsers without `BroadcastChannel` (better to miss an orphan than spam false-positive banners). **Don't remove the `i-run` reply path or the `beforeunload` guard** — they're load-bearing for the orphan-detection UX.

### Hash-route exports

Export links throughout the app are plain anchors of the form `<a href="#/export/docx/{stageId}" download>`. `installExportClickInterceptor` (mounted in `main.tsx`) catches them at document level, calls `preventDefault`, looks up the stage via `getStage`, dynamic-imports the right exporter (`export/docx`, `export/xlsx`, or `export/bundle`), and triggers the download. **This is why heavy export modules don't end up in the home-page bundle** — the interceptor lazy-imports them on click. If you add a new export format, add a branch here and lazy-import; don't import the exporter eagerly.

### Template authoring + dynamic-table guard

Templates are first parsed with `parseDocxBlocks` into `ParsedDocxBlock[]` (paragraphs, tables, diagrams grouped under headings). `defaultDefinition.ts` builds an initial `TemplateDefinition` (schemaVersion 1 — see `src/templates/types.ts`); admins refine it in `BlockEditor.tsx`, marking blocks as static, dynamic prose, dynamic table, or dynamic diagram and writing per-block rules. `dynamicTableGuard.ts:guardDynamicTableMarkdown` is the post-LLM normalizer: for a generated table, it merges the LLM's rows back against the template's reference table when the rules say so. Guard fires only when the block has `fixedFirstColumn` set OR the rules text matches one of: `\blocked\b`, `preserve … (rows|items|values)`, `keep … (rows|items|values)`, `do not (add|delete|remove|reorder|rename|rewrite|merge) … (rows|items|values)`. Generic dynamic tables (e.g., "Applications Used") are intentionally NOT guarded — the LLM may add or drop rows there. **Don't change the guard trigger to "always on"** — it will overwrite legitimately-edited rows.

### Admin gating is config-driven

`isAdminUser()` in `src/auth/role.ts` reads the JWT email claim (tries `email` → `preferred_username` → `upn` → `unique_name`, falls back to email-shaped `name`) and checks it against `VITE_ADMIN_EMAILS` (comma/whitespace/semicolon separated). Result is cached for 60 s. Empty allowlist ⇒ no admins. The check currently gates the React layer only (Templates upload/activate/archive buttons, read-only editor). `dataAdapter` itself does NOT re-check, so the SDK's own folder/scope ACLs are the runtime safety net — keep that in mind if you're considering a feature that exposes destructive operations to non-admin users.

### LLM JSON parsing is tolerant by design

`safeParseJson` in `src/uipath/jsonParsing.ts` is the canonical entry point for LLM responses that should be `{[key]: string}`. Order: strip ```` ```json ```` fences → strict `JSON.parse` → regex-extract every `"key": "value"` pair (still tolerates trailing truncation) → last-resort: stuff the raw text into the first key so the user sees what came back. Pass the `keys` array so missing keys default to `''`. **Don't replace this with `JSON.parse` directly** — gateway responses get truncated mid-string when the model hits `max_tokens`, and we need the partial-recovery path to keep the editor usable.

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
- Don't bypass `safeParseJson` for LLM responses. Direct `JSON.parse` blows up on truncated/fenced output, and the partial-recovery branch is what keeps the editor lit when the model hits `max_tokens`.
- Don't widen `dynamicTableGuard`'s trigger to fire on every dynamic table. The rule-gate (`fixedFirstColumn` + `locked|preserve|keep|do not …` rule patterns) is intentional — generic tables like "Applications Used" must be free to add/drop rows.
- Don't add a new export format by importing the exporter eagerly. Add a branch to `exportClickInterceptor.ts` and dynamic-import — that's how `export/docx` (78 KB) stays out of the home-page bundle.
- Don't drop the `BroadcastChannel('agentify-stage-runs')` reply or the `beforeunload` guard inside `runStage`. `stageLiveness.pingStageLive` depends on the reply to detect orphaned `running` rows; the unload prompt is the only thing keeping users from accidentally killing a live LLM call.
- Don't add export anchors that don't match the `#/export/{format}/{stageId}` shape — the interceptor splits on `/` and silently no-ops on anything else.
- Don't reintroduce midpoint chunking (`chunkOutputKeys` "first half / second half") in any stage runner. `planAddCalls` in `src/uipath/tokenBudget.ts` is the canonical chunker.
- Don't omit `maxTokens` when calling `chatComplete`. Every stage that talks to the LLM passes `MAX_PER_CALL_OUTPUT_TOKENS` so the model stops generating before Cloudflare's window closes.
- Don't reintroduce `MAX_SOURCE_CHARS` / `MAX_PROMPT_CHARS` / `MAX_ADD_CONTEXT_CHARS` style fixed character caps in stage runners. Source flows through the planner and is sized against the model's per-call token budget.
- Don't make the automation-scope classifier blocking. Wrap it in try/catch and proceed with `automationScope = undefined` on any failure.
- Don't skip `sanitizeMarkdownTableStructure` for any dynamic_table output (or for hand-rolled markdown that contains tables). Even trusted callers can produce malformed GFM when a cell value carries a stray pipe.
- Don't strip `X-UIPATH-LLMGateway-TimeoutSeconds: 300` from `buildHeaders` in `llmGateway.ts`. Without it the gateway falls back to a much shorter default.
- Don't widen `safeParseJson`'s key regex past `[a-z0-9_]+` casually — uppercase / hyphenated keys would need new escaping logic in the recovery path.
