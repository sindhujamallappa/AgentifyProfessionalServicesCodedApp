/**
 * Adapter that exposes the `Job / StageDetail / StageOutput / AgentEvent` API
 * the ported components consume, backed by UiPath Data Fabric entities and
 * Storage Buckets. Replaces lib/api.ts and lib/sse.ts from the reference app.
 *
 * Design notes:
 *   - Project ↔ AgentifyProject entity. project.Id is the job id.
 *   - Stage ↔ AgentifyStage entity. stage.Id is the stage id.
 *   - StageOutput is synthesized from AgentifyStage.contentMd / contentJson
 *     plus aggregated AgentifyLLMRun token totals — no separate entity.
 *   - Job-level status is derived from child stages, not stored on Project.
 *   - Image extraction is not implemented (no server side); image helpers
 *     are pass-throughs. Export URLs are generated on demand in the UI.
 *   - AgentEvent streaming is stubbed; restore once a streaming source is
 *     wired (UiPath Conversational Agent WS or polling on Stage rows).
 */
import {
  type BucketContext,
  codeGenBundlePath,
  defaultBucketContext,
  deleteBucketFile,
  deleteProjectFiles,
  downloadArtifact,
  downloadText,
  getDownloadUrl,
  imageBucketPath,
  legacyStageContentMdPath,
  listProjectImages,
  rawArtifactPath,
  stageContentJsonPath,
  stageContentMdPath,
  stageOutputPath,
  uploadArtifact,
  uploadText,
} from './buckets';
import {
  getEntityRepo,
  type ArtifactRecord,
  type LLMRunRecord,
  type ProjectRecord,
  type StageRecord,
  type TemplateRecord,
} from './entities';
import { getCurrentUserEmail } from '../auth/role';
import type { TemplateDefinition, TemplateKind } from '../templates/types';
import type { ParsedDocxSection } from '../templates/parseDocxBlocks';
import { parseDocxBlocks } from '../templates/parseDocxBlocks';
import { buildDefaultDefinition } from '../templates/defaultDefinition';
import { STAGE_ORDER, type StageKind } from '../stages/types';

// ─── API types (mirror lib/api.ts in the reference) ────────────────────────

export type JobStatus = 'uploaded' | 'running' | 'awaiting_review' | 'approved' | 'failed';
export type UIStageStatus = 'pending' | 'running' | 'awaiting_review' | 'approved' | 'failed';
export type InputType = 'doc' | 'pdf' | 'video' | 'transcript' | 'meeting_url' | 'pdd_doc';
type UploadFileInputType = 'pdd_doc' | 'video' | 'transcript';

export interface StageSummary {
  id: string;
  kind: string;
  order: number;
  status: UIStageStatus;
  error?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface Job {
  id: string;
  input_type: InputType;
  project_name?: string | null;
  source_filename?: string | null;
  source_url?: string | null;
  status: JobStatus;
  error?: string | null;
  created_at: string;
  updated_at: string;
  stages: StageSummary[];
}

export interface StageOutput {
  id: string;
  stage_id: string;
  content_json: Record<string, unknown>;
  content_md: string;
  token_usage?: { input_tokens: number; output_tokens: number; total_tokens: number } | null;
  // Sum of `latencyMs` across all LLMRun records for this stage. Captures
  // how long the model spent generating; for stages that make multiple
  // calls (section-by-section), this is the cumulative wall time.
  generation_ms?: number | null;
  // Number of LLMRun records merged into the totals above.
  run_count?: number;
  version: number;
  approved_at?: string | null;
}

export interface StageDetail {
  id: string;
  job_id: string;
  kind: string;
  order: number;
  status: UIStageStatus;
  error?: string | null;
  output?: StageOutput | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface HealthInfo {
  status: string;
  llm_provider: string;
  model_display: string;
}

export interface OpenInStudioResult {
  status: 'ok' | 'error' | 'missing_cli';
  hint: string;
  stdout: string;
  stderr: string;
  project_dir?: string;
}

export interface AutopilotResult {
  status: 'ok' | 'error';
  hint: string;
  chars_sent?: number;
}

export type AgentEvent = {
  seq: number;
  type: string;
  stage_id: string;
  stage_kind?: string;
  payload: Record<string, unknown>;
  created_at: string;
};

// ─── status mapping ────────────────────────────────────────────────────────

function toUIStageStatus(status: StageRecord['status']): UIStageStatus {
  switch (status) {
    case 'pending':
      return 'pending';
    case 'running':
      return 'running';
    case 'awaiting_approval':
      return 'awaiting_review';
    case 'approved':
    case 'complete':
      return 'approved';
    case 'rejected':
      return 'failed';
    default:
      return 'pending';
  }
}

function deriveJobStatus(stages: StageSummary[]): JobStatus {
  if (stages.some((s) => s.status === 'running')) return 'running';
  if (stages.some((s) => s.status === 'failed')) return 'failed';
  if (stages.some((s) => s.status === 'awaiting_review')) return 'awaiting_review';
  if (stages.length > 0 && stages.every((s) => s.status === 'approved')) return 'approved';
  // Any approved stage means work has begun — treat the job as in-progress
  // even if no stage is actively running this instant (e.g., the user just
  // approved one and the next stage row hasn't flipped to 'running' yet).
  // Without this, partially-approved jobs were reported as "Queued".
  if (stages.some((s) => s.status === 'approved')) return 'running';
  return 'uploaded';
}

// Browser-driven stages have no server-side runner. If a tab is refreshed,
// closed, or HMR fires mid-run, the stage is left in "running" state with
// no way to recover short of a manual restart. We surface that as a clear
// "stale" signal in the UI after this cutoff so users can click Restart.
const STALE_RUNNING_THRESHOLD_MS = 10 * 60 * 1000; // 10 minutes

function toStageSummary(s: StageRecord): StageSummary {
  const rawStatus = toUIStageStatus(s.status);
  let status = rawStatus;
  let error = (s as StageRecord & { errorDesc?: string }).errorDesc ?? null;
  if (rawStatus === 'running' && s.startedAt) {
    const startedAtMs = Date.parse(s.startedAt);
    if (
      Number.isFinite(startedAtMs) &&
      Date.now() - startedAtMs > STALE_RUNNING_THRESHOLD_MS
    ) {
      status = 'failed';
      if (!error) {
        error =
          'Stage orphaned: browser task did not complete (tab closed, refreshed, or HMR reload mid-run). Click Restart to re-run.';
      }
    }
  }
  return {
    id: s.Id,
    kind: s.kind,
    order: s.sequence,
    status,
    error,
    started_at: s.startedAt ?? null,
    completed_at: s.completedAt ?? null,
  };
}

function toStageDetail(s: StageRecord, output: StageOutput | null): StageDetail {
  return {
    id: s.Id,
    job_id: s.projectId,
    kind: s.kind,
    order: s.sequence,
    status: toUIStageStatus(s.status),
    error: (s as StageRecord & { errorDesc?: string }).errorDesc ?? null,
    output,
    started_at: s.startedAt ?? null,
    completed_at: s.completedAt ?? null,
  };
}

function toJob(project: ProjectRecord, stages: StageRecord[]): Job {
  const p = project as ProjectRecord & {
    inputType?: string;
    sourceFilename?: string;
    sourceUrl?: string;
    updatedAt?: string;
    errorDesc?: string;
  };
  const stageSummaries = stages
    .slice()
    .sort((a, b) => a.sequence - b.sequence)
    .map(toStageSummary);
  return {
    id: project.Id,
    input_type: normalizeInputType(p.inputType, p.sourceFilename) ?? 'doc',
    project_name: project.name,
    source_filename: p.sourceFilename ?? null,
    source_url: p.sourceUrl ?? null,
    status: deriveJobStatus(stageSummaries),
    error: p.errorDesc ?? null,
    created_at: project.createdAt,
    updated_at: p.updatedAt ?? project.createdAt,
    stages: stageSummaries,
  };
}

// ─── reads ─────────────────────────────────────────────────────────────────

// Module-level cache for listJobs. Survives route navigation within a
// session (but not a full page refresh). Lets repeat mounts of "/" or
// "/jobs" paint instantly from cache while polling + mutations keep the
// cache honest.
const JOBS_CACHE_TTL_MS = 30_000;
let jobsCache: { value: Job[]; at: number } | null = null;
let jobsInFlight: Promise<Job[]> | null = null;

export function invalidateJobsCache(): void {
  jobsCache = null;
}

async function fetchJobsFresh(): Promise<Job[]> {
  const repo = getEntityRepo();
  // Server-side filters on both entities keep the dashboard payload bounded:
  // first fetch active projects, then fetch only the stages whose projectId is
  // in that active-project set. This avoids scanning every historical stage
  // row on each Home/Jobs polling tick.
  const projects = await repo.projects.listActive();
  if (projects.length === 0) return [];
  const allStages = await repo.stages.forProjects(projects.map((p) => p.Id));
  const activeIds = new Set(projects.map((p) => p.Id));
  const stagesByProject = new Map<string, StageRecord[]>();
  for (const s of allStages) {
    if (!activeIds.has(s.projectId)) continue;
    const list = stagesByProject.get(s.projectId);
    if (list) list.push(s);
    else stagesByProject.set(s.projectId, [s]);
  }
  const jobs = projects.map((p) => toJob(p, stagesByProject.get(p.Id) ?? []));
  jobs.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return jobs;
}

export async function listJobs(opts?: { force?: boolean }): Promise<Job[]> {
  // Serve a warm cache unless the caller explicitly asked for fresh data
  // (polling loops pass force=true so the 10s tick always gets the truth).
  if (!opts?.force && jobsCache && Date.now() - jobsCache.at < JOBS_CACHE_TTL_MS) {
    return jobsCache.value;
  }
  // Dedupe overlapping callers — StrictMode double-mount, two pages mounting
  // at once, etc. — onto a single network request.
  if (jobsInFlight) return jobsInFlight;
  jobsInFlight = fetchJobsFresh()
    .then((value) => {
      jobsCache = { value, at: Date.now() };
      return value;
    })
    .finally(() => {
      jobsInFlight = null;
    });
  return jobsInFlight;
}

// Per-job cache + in-flight dedupe. Two callers asking for the same job
// inside the TTL window share the result; two simultaneous callers share
// the same network request. Polling loops pass {force:true} to bypass the
// TTL but still ride the in-flight dedupe.
const JOB_CACHE_TTL_MS = 2_000;
type JobCacheEntry = { value: Job; at: number };
const jobCache = new Map<string, JobCacheEntry>();
const jobInFlight = new Map<string, Promise<Job>>();

export function invalidateJobCache(id?: string): void {
  if (id !== undefined) jobCache.delete(id);
  else jobCache.clear();
}

async function fetchJobFresh(id: string): Promise<Job> {
  const repo = getEntityRepo();
  const [project, stages] = await Promise.all([
    repo.projects.byId(id),
    repo.stages.forProject(id),
  ]);
  if (!project) throw new Error(`Job ${id} not found`);
  return toJob(project, stages);
}

export async function getJob(id: string, opts?: { force?: boolean }): Promise<Job> {
  if (!opts?.force) {
    const cached = jobCache.get(id);
    if (cached && Date.now() - cached.at < JOB_CACHE_TTL_MS) {
      return cached.value;
    }
  }
  const existing = jobInFlight.get(id);
  if (existing) return existing;
  const promise = fetchJobFresh(id)
    .then((value) => {
      jobCache.set(id, { value, at: Date.now() });
      return value;
    })
    .finally(() => {
      jobInFlight.delete(id);
    });
  jobInFlight.set(id, promise);
  return promise;
}

async function buildStageOutput(stage: StageRecord): Promise<StageOutput | null> {
  const s = stage as StageRecord & {
    contentMd?: string;
    contentJson?: string;
    version?: number;
    approvedAt?: string;
    status: StageRecord['status'];
  };

  // Running stages never return their previous output — we want the UI to
  // render the "regenerating" / "waiting for agent" state instead of the
  // stale draft until the new content lands.
  if (s.status === 'running') return null;

  // Full content lives in the bucket (MULTILINE_TEXT caps at 10k chars).
  // contentMd on the row is just a preview; contentJson is never stored
  // on the row. outputBucketPath is the JSON's bucket path.
  const ctx = defaultBucketContext();
  let parsedJson: Record<string, unknown> = {};
  let fullMd = '';
  let haveOutput = false;

  if (s.outputBucketPath) {
    try {
      const raw = await downloadText(ctx, s.outputBucketPath);
      parsedJson = JSON.parse(raw) as Record<string, unknown>;
      haveOutput = true;
    } catch (err) {
      console.warn(`[buildStageOutput] failed to load JSON from bucket: ${err}`);
    }
    const mdPaths = [
      stageContentMdPath(stage.projectId, stage.kind),
      legacyStageContentMdPath(stage.projectId, stage.kind),
    ].filter((path): path is string => Boolean(path));
    for (const mdPath of mdPaths) {
      try {
        fullMd = await downloadText(ctx, mdPath);
        haveOutput = true;
        break;
      } catch {
        // Try legacy pdd/sdd markdown paths for existing jobs before falling
        // back to the preview stored on the row.
      }
    }
    if (!fullMd) {
      fullMd = s.contentMd ?? '';
    }
  } else if (s.contentMd || s.contentJson) {
    // Legacy rows that predate the bucket migration.
    fullMd = s.contentMd ?? '';
    if (s.contentJson) {
      try {
        parsedJson = JSON.parse(s.contentJson) as Record<string, unknown>;
      } catch {
        parsedJson = {};
      }
    }
    haveOutput = true;
  }

  if (!haveOutput) return null;

  const runs = await getEntityRepo().llmRuns.forStage(stage.Id);
  let tokenUsage: StageOutput['token_usage'] = null;
  let generationMs: number | null = null;
  if (runs.length > 0) {
    const input = runs.reduce((n, r: LLMRunRecord) => n + (r.inputTokens || 0), 0);
    const output = runs.reduce((n, r: LLMRunRecord) => n + (r.outputTokens || 0), 0);
    tokenUsage = { input_tokens: input, output_tokens: output, total_tokens: input + output };
    generationMs = runs.reduce((n, r: LLMRunRecord) => n + (r.latencyMs || 0), 0);
  }

  return {
    id: stage.Id,
    stage_id: stage.Id,
    content_json: parsedJson,
    content_md: fullMd,
    version: s.version ?? 1,
    approved_at: s.approvedAt ?? null,
    token_usage: tokenUsage,
    generation_ms: generationMs,
    run_count: runs.length,
  };
}

// Per-stage cache keyed on (version, status). The cheap entity byId still
// runs every call so we always observe row transitions, but the expensive
// bucket downloads (JSON + Markdown) only fire when the stage actually
// moved. Returns the same StageDetail reference on a cache hit, so React
// state updates are a no-op and downstream renderers (Streamdown, editors)
// don't re-mount.
type StageCacheEntry = {
  value: StageDetail;
  version: number;
  status: StageRecord['status'];
};
const stageCache = new Map<string, StageCacheEntry>();
const stageInFlight = new Map<string, Promise<StageDetail>>();

export function invalidateStageCache(id?: string): void {
  if (id !== undefined) {
    stageCache.delete(id);
    stageInFlight.delete(id);
  } else {
    stageCache.clear();
    stageInFlight.clear();
  }
}

async function fetchStageFresh(id: string): Promise<StageDetail> {
  const repo = getEntityRepo();
  const stage = await repo.stages.byId(id);
  if (!stage) throw new Error(`Stage ${id} not found`);
  const s = stage as StageRecord & { version?: number };
  const cached = stageCache.get(id);
  if (
    cached &&
    cached.version === (s.version ?? 1) &&
    cached.status === s.status
  ) {
    return cached.value;
  }
  const output = await buildStageOutput(stage);
  const detail = toStageDetail(stage, output);
  stageCache.set(id, {
    value: detail,
    version: s.version ?? 1,
    status: s.status,
  });
  return detail;
}

export async function getStage(id: string): Promise<StageDetail> {
  const existing = stageInFlight.get(id);
  if (existing) return existing;
  const promise = fetchStageFresh(id).finally(() => {
    stageInFlight.delete(id);
  });
  stageInFlight.set(id, promise);
  return promise;
}

// ─── writes ────────────────────────────────────────────────────────────────

function nowIso(): string {
  return new Date().toISOString();
}

function uniqueRecordIds<T extends { Id?: string | null }>(rows: T[]): string[] {
  const ids = rows
    .map((row) => row.Id)
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  return [...new Set(ids)];
}

async function currentOwnerEmail(): Promise<string> {
  return (await getCurrentUserEmail()) ?? 'unknown@agentify.local';
}

function inputTypeForFile(inputType: UploadFileInputType, file: File): InputType {
  if (inputType !== 'pdd_doc') return inputType;
  const name = file.name.toLowerCase();
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  return 'doc';
}

function normalizeInputType(
  value: string | null | undefined,
  sourceFilename?: string | null,
): InputType | null {
  if (value === 'pdd_doc') {
    return sourceFilename?.toLowerCase().endsWith('.pdf') ? 'pdf' : 'doc';
  }
  if (
    value === 'doc' ||
    value === 'pdf' ||
    value === 'video' ||
    value === 'transcript' ||
    value === 'meeting_url'
  ) {
    return value;
  }
  return null;
}

async function createInitialStages(projectId: string): Promise<StageRecord[]> {
  const repo = getEntityRepo();
  // Parallel inserts: each row carries its `sequence` number, so insertion
  // order is irrelevant. Replaces 4 sequential RTs with one batch.
  const inserted = await Promise.all(
    STAGE_ORDER.map((kind, i) =>
      repo.stages.insert({
        projectId,
        kind,
        status: 'pending',
        sequence: i,
        ...({ version: 1 } as Partial<StageRecord>),
      }),
    ),
  );
  return inserted.sort((a, b) => a.sequence - b.sequence);
}

export async function uploadFile(
  inputType: UploadFileInputType,
  file: File,
  projectName: string,
): Promise<{ job_id: string; job: Job }> {
  const repo = getEntityRepo();
  const createdAt = nowIso();
  const ownerEmail = await currentOwnerEmail();
  const storedInputType = inputTypeForFile(inputType, file);
  const project = await repo.projects.insert({
    name: projectName,
    ownerEmail,
    status: 'active',
    currentStageKind: 'add',
    createdAt,
    ...({
      inputType: storedInputType,
      sourceFilename: file.name,
      updatedAt: createdAt,
    } as Partial<ProjectRecord>),
  });

  const artifactKey = crypto.randomUUID();
  const path = rawArtifactPath(project.Id, artifactKey, file.name);
  // Once project.Id is known, the artifact entity row, the bucket bytes
  // upload, and the 4 stage inserts are independent — fan out so we wait
  // on the slowest, not their sum.
  const [, , stages] = await Promise.all([
    repo.artifacts.insert({
      projectId: project.Id,
      kind: inputTypeToArtifactKind(storedInputType),
      bucketPath: path,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
    }),
    uploadArtifact(defaultBucketContext(), path, file),
    createInitialStages(project.Id),
  ]);

  // Kick off ADD in the background so the upload button returns fast and
  // the user lands on the detail page immediately. Polling picks up the
  // running → awaiting_review transition when the LLM completes.
  const kickoff = await firstStageKickoff(stages);

  // Warm jobCache + return a synthesized Job so the detail page paints
  // without a round-trip. Polling overwrites within one POLL_INTERVAL_MS.
  const patched = stages.map((s) =>
    kickoff && s.Id === kickoff.stageId
      ? ({ ...s, status: 'running', startedAt: kickoff.startedAt } as StageRecord)
      : s,
  );
  const job = toJob(project, patched);
  jobCache.set(project.Id, { value: job, at: Date.now() });

  invalidateJobsCache();
  return { job_id: project.Id, job };
}

/**
 * Kick the first stage's LLM run right after upload. Caller passes the
 * just-inserted stages so we don't pay a redundant `forProject` round-trip.
 * The status → running update is awaited so the optimistic Job reflects
 * the running state; the LLM itself runs in the background.
 */
async function firstStageKickoff(
  stages: StageRecord[],
): Promise<{ stageId: string; startedAt: string } | null> {
  try {
    const first = stages.find((s) => s.sequence === 0);
    if (!first) return null;
    const repo = getEntityRepo();
    const startedAt = nowIso();
    await repo.stages.update({
      Id: first.Id,
      status: 'running',
      startedAt,
    });
    const stageId = first.Id;
    void (async () => {
      try {
        const { runStage } = await import('../stages/engine');
        await runStage(stageId);
      } catch (err) {
        console.error('[firstStageKickoff] runStage failed:', err);
      }
    })();
    return { stageId, startedAt };
  } catch (err) {
    console.error('[firstStageKickoff] setup failed:', err);
    return null;
  }
}

export async function uploadUrl(
  url: string,
  projectName: string,
): Promise<{ job_id: string; job: Job }> {
  const repo = getEntityRepo();
  const createdAt = nowIso();
  const ownerEmail = await currentOwnerEmail();
  const project = await repo.projects.insert({
    name: projectName,
    ownerEmail,
    status: 'active',
    currentStageKind: 'add',
    createdAt,
    ...({
      inputType: 'meeting_url',
      sourceUrl: url,
      updatedAt: createdAt,
    } as Partial<ProjectRecord>),
  });
  const stages = await createInitialStages(project.Id);
  const kickoff = await firstStageKickoff(stages);
  const patched = stages.map((s) =>
    kickoff && s.Id === kickoff.stageId
      ? ({ ...s, status: 'running', startedAt: kickoff.startedAt } as StageRecord)
      : s,
  );
  const job = toJob(project, patched);
  jobCache.set(project.Id, { value: job, at: Date.now() });
  invalidateJobsCache();
  return { job_id: project.Id, job };
}

export async function saveStageOutput(
  id: string,
  content_json: Record<string, unknown>,
): Promise<StageOutput> {
  const repo = getEntityRepo();
  // Autosave should not pay the full getStage() cost. That path downloads
  // bucket content and queries LLMRun telemetry, which is useful for rendering
  // but too heavy for every section edit. The row has enough metadata to write
  // the new bucket objects and bump the version.
  const stage = await repo.stages.byId(id);
  if (!stage) throw new Error(`Stage ${id} not found`);
  const s = stage as StageRecord & {
    contentMd?: string;
    version?: number;
    approvedAt?: string;
  };
  const embeddedMd = typeof content_json._md === 'string' ? content_json._md : undefined;
  const json = { ...content_json };
  delete json._md;

  const kind = stage.kind as StageKind;
  const projectId = stage.projectId;
  const ctx = defaultBucketContext();
  const jsonPath = stageContentJsonPath(projectId, kind);
  const mdPath = stageContentMdPath(projectId, kind);
  const nextVersion = (s.version ?? 1) + 1;

  const uploads: Promise<void>[] = [
    uploadText(ctx, jsonPath, JSON.stringify(json), 'application/json'),
  ];
  if (embeddedMd !== undefined) {
    uploads.push(uploadText(ctx, mdPath, embeddedMd, 'text/markdown'));
  }
  await Promise.all(uploads);

  await repo.stages.update({
    Id: id,
    outputBucketPath: jsonPath,
    ...({
      ...(embeddedMd !== undefined ? { contentMd: embeddedMd.slice(0, 9_500) } : {}),
      version: nextVersion,
    } as Partial<StageRecord>),
  });

  invalidateJobsCache();
  invalidateStageCache(id);
  invalidateJobCache(projectId);
  return {
    id,
    stage_id: id,
    content_json: json,
    content_md: embeddedMd ?? s.contentMd ?? '',
    version: nextVersion,
    approved_at: s.approvedAt ?? null,
    token_usage: null,
    generation_ms: null,
    run_count: 0,
  };
}

export async function approveStage(id: string): Promise<StageDetail> {
  const repo = getEntityRepo();
  // Only fetch enough to know the order / job_id. Skip bucket downloads.
  const stage = await repo.stages.byId(id);
  if (!stage) throw new Error(`Stage ${id} not found`);
  const now = nowIso();

  await repo.stages.update({
    Id: id,
    status: 'approved',
    completedAt: now,
    ...({ approvedAt: now } as Partial<StageRecord>),
  });
  invalidateJobsCache();
  invalidateStageCache(id);
  invalidateJobCache(stage.projectId);

  const nextIdx = stage.sequence + 1;
  if (nextIdx < STAGE_ORDER.length) {
    // Background: look up the next stage, flip to running, kick LLM.
    void (async () => {
      try {
        const projectStages = await repo.stages.forProject(stage.projectId);
        const next = projectStages.find((s) => s.sequence === nextIdx);
        if (!next) return;
        await repo.stages.update({ Id: next.Id, status: 'running', startedAt: nowIso() });
        await repo.projects.update({
          Id: stage.projectId,
          currentStageKind: next.kind as StageKind,
        });
        invalidateJobsCache();
        invalidateStageCache(next.Id);
        invalidateJobCache(stage.projectId);
        const { runStage } = await import('../stages/engine');
        await runStage(next.Id);
      } catch (err) {
        console.error('[approveStage] advance failed:', err);
      }
    })();
  }

  return {
    id,
    job_id: stage.projectId,
    kind: stage.kind,
    order: stage.sequence,
    status: 'approved',
    error: null,
    output: null,
  };
}

export async function restartStage(id: string): Promise<void> {
  const repo = getEntityRepo();
  const startedAt = nowIso();

  const stage = await repo.stages.byId(id);
  if (!stage) throw new Error(`Stage ${id} not found`);

  // Commit the visible state change before returning. Reject/retry should
  // move the page off the old review draft immediately; the expensive LLM
  // run still continues in the background after this point.
  await repo.stages.update({
    Id: id,
    status: 'running',
    startedAt,
    outputBucketPath: '',
    ...({
      errorDesc: '',
      contentMd: '',
      approvedAt: null,
    } as Partial<StageRecord>),
  });
  invalidateJobsCache();
  invalidateStageCache(id);
  invalidateJobCache(stage.projectId);

  void (async () => {
    try {
      const { runStage } = await import('../stages/engine');
      await runStage(id);
    } catch (err) {
      console.error('[restartStage] failed:', err);
    }
  })();
}

// Delete a project and everything under it: child entity rows
// (LLMRun + Approval + Artifact + Stage) and every blob under
// projects/{id}/. If the full child purge cannot complete for an older run,
// remove the project row so the UI still drops it from active job lists.
export async function deleteJob(id: string): Promise<void> {
  const repo = getEntityRepo();
  let stageIds: string[] = [];

  // 1. Bucket purge is required before entity rows are removed. If storage
  //    cleanup fails, keep the Data Fabric rows so the user can retry instead
  //    of orphaning bucket files with no job record pointing to them.
  try {
    const result = await deleteProjectFiles(defaultBucketContext(), id);
    if (result.failed > 0) {
      throw new Error(
        `bucket cleanup partial: deleted ${result.deleted}, failed ${result.failed}`,
      );
    }
  } catch (err) {
    throw new Error(
      `Storage bucket cleanup failed for job ${id}: ${err instanceof Error ? err.message : err}`,
    );
  }

  try {
    // 2. Walk the entity graph and remove children. Artifact rows can be
    //    returned by both forStage() and forProject(), so de-dupe before delete.
    const stages = await repo.stages.forProject(id);
    stageIds = uniqueRecordIds(stages);
    const [llmRunRows, approvalRows, stageArtifactRows, projectArtifactRows] =
      await Promise.all([
        stageIds.length > 0
          ? Promise.all(stageIds.map((sid) => repo.llmRuns.forStage(sid))).then((groups) =>
              groups.flat(),
            )
          : Promise.resolve([] as LLMRunRecord[]),
        stageIds.length > 0
          ? Promise.all(stageIds.map((sid) => repo.approvals.forStage(sid))).then((groups) =>
              groups.flat(),
            )
          : Promise.resolve([]),
        stageIds.length > 0
          ? Promise.all(stageIds.map((sid) => repo.artifacts.forStage(sid))).then((groups) =>
              groups.flat(),
            )
          : Promise.resolve([] as ArtifactRecord[]),
        repo.artifacts.forProject(id),
      ]);

    await Promise.all([
      repo.llmRuns.deleteMany(uniqueRecordIds(llmRunRows)),
      repo.approvals.deleteMany(uniqueRecordIds(approvalRows)),
      repo.artifacts.deleteMany(uniqueRecordIds([...stageArtifactRows, ...projectArtifactRows])),
    ]);

    if (stageIds.length > 0) {
      await repo.stages.deleteMany(stageIds);
    }

    // 3. Finally, the project itself.
    await repo.projects.delete(id);
  } catch (err) {
    console.warn('[deleteJob] full purge failed; deleting project row only:', err);
    try {
      await repo.projects.delete(id);
    } catch (projectDeleteErr) {
      const stillExists = await repo.projects.byId(id).catch(() => undefined);
      if (stillExists) throw projectDeleteErr;
    }
  } finally {
    invalidateJobsCache();
    invalidateJobCache(id);
    for (const sid of stageIds) invalidateStageCache(sid);
  }
}

export async function cloneJob(id: string): Promise<{ job_id: string }> {
  const original = await getJob(id);
  const repo = getEntityRepo();
  const createdAt = nowIso();
  const ownerEmail = await currentOwnerEmail();
  const project = await repo.projects.insert({
    name: `${original.project_name ?? 'Project'} (copy)`,
    ownerEmail,
    status: 'active',
    currentStageKind: 'add',
    createdAt,
    ...({
      inputType: normalizeInputType(original.input_type) ?? 'doc',
      sourceFilename: original.source_filename ?? undefined,
      sourceUrl: original.source_url ?? undefined,
      updatedAt: createdAt,
    } as Partial<ProjectRecord>),
  });
  await createInitialStages(project.Id);
  invalidateJobsCache();
  return { job_id: project.Id };
}

// ─── health ────────────────────────────────────────────────────────────────

export async function fetchHealth(): Promise<HealthInfo> {
  return {
    status: 'ok',
    llm_provider: 'UiPath LLM Gateway',
    model_display: (import.meta.env.VITE_UIPATH_LLM_MODEL as string) ?? 'claude-sonnet-4',
  };
}

// ─── exports / downloads ───────────────────────────────────────────────────

export function stageDocxUrl(id: string): string {
  return `#/export/docx/${id}`;
}
export function stageXlsxUrl(id: string): string {
  return `#/export/xlsx/${id}`;
}
export function stageZipUrl(id: string): string {
  return `#/export/zip/${id}`;
}

// ─── Studio handoff — stubbed for MVP, deep link wired later ───────────────

export async function openStageInStudio(id: string): Promise<OpenInStudioResult> {
  // Browser Coded App: try the uipath-studio:// protocol handler. We can't
  // reliably detect whether the scheme is registered (most browsers only
  // let you fall back via a catch-block after attempting navigation), so we
  // fire the URL and report an optimistic "ok" + hint the user on how to
  // confirm. The StudioHandoffView renders a "Download bundle" fallback
  // whenever status !== "ok", so if the protocol handler isn't registered
  // the user is not stuck.
  const deepLink = `uipath-studio://open?stage=${encodeURIComponent(id)}`;
  try {
    if (typeof window !== 'undefined') {
      window.location.href = deepLink;
    }
    return {
      status: 'ok',
      hint:
        'Launched uipath-studio://. If Studio did not open, your OS may not have the protocol handler registered — use "Download bundle" below and open the folder in Studio manually.',
      stdout: deepLink,
      stderr: '',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: 'error',
      hint: `Could not invoke Studio protocol handler: ${msg}`,
      stdout: '',
      stderr: msg,
    };
  }
}

export async function sendStageToAutopilot(_id: string): Promise<AutopilotResult> {
  return {
    status: 'error',
    hint: 'Autopilot clipboard handoff runs inside Studio; not available from the browser.',
  };
}

// ─── image helpers ─────────────────────────────────────────────────────────

// Returns the image:// URL stored in markdown (used for copy-to-clipboard).
export function jobImageUrl(jobId: string, filename: string): string {
  return `image://${jobId}/${filename}`;
}

// LRU cache of bucket path → blob: object URL to avoid re-fetching within a
// session. Bounded so a long-running session with many jobs doesn't pin
// hundreds of MB of decoded images in memory; on eviction we revoke the
// object URL to release the underlying Blob.
const IMAGE_BLOB_CACHE_MAX = 200;
const imageBlobUrlCache = new Map<string, string>();

function imageBlobCacheTouch(path: string, url: string): void {
  // Map iteration order is insertion order; re-set to move to "most recent".
  if (imageBlobUrlCache.has(path)) imageBlobUrlCache.delete(path);
  imageBlobUrlCache.set(path, url);
  while (imageBlobUrlCache.size > IMAGE_BLOB_CACHE_MAX) {
    const oldest = imageBlobUrlCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    const evicted = imageBlobUrlCache.get(oldest);
    imageBlobUrlCache.delete(oldest);
    if (evicted) URL.revokeObjectURL(evicted);
  }
}

// Fetches an image via the SDK (handles auth) and returns a blob: URL the browser
// can use directly in <img> tags without CORS or auth-header issues.
async function getImageBlobUrl(ctx: BucketContext, path: string): Promise<string> {
  const existing = imageBlobUrlCache.get(path);
  if (existing) {
    imageBlobCacheTouch(path, existing);
    return existing;
  }
  const blob = await downloadArtifact(ctx, path);
  const url = URL.createObjectURL(blob);
  imageBlobCacheTouch(path, url);
  return url;
}

// Resolves a single image filename to a blob: URL for use in <img> src.
export async function resolveJobImageUrl(jobId: string, filename: string): Promise<string> {
  const path = imageBucketPath(jobId, filename);
  return getImageBlobUrl(defaultBucketContext(), path);
}

// Synchronous lookup into the same cache `resolveImageUrls` populates.
// Used by markdown urlTransform handlers — when the async resolver has
// already fetched an image, this returns its blob: URL without a network
// hop, so renderers don't have to rely on the markdown text being pre-
// swapped (and don't fall back to dead `/api/...` paths the way the old
// reference-app rewrite did).
export function lookupImageBlobUrl(jobId: string, filename: string): string | null {
  const path = imageBucketPath(jobId, filename);
  return imageBlobUrlCache.get(path) ?? null;
}

// Streamdown's bundled rehype-sanitize uses the default schema which only
// allows `src` with http/https protocols — `image://...` and even `blob:`
// get stripped, so rehype-harden then sees an <img> with no src and
// replaces it with a "[Image blocked]" span. We can't reconfigure their
// schema without rebuilding the whole rehype pipeline, so the workaround
// is to rewrite the markdown text BEFORE Streamdown sees it: swap
// `image://JOB/FILE` for an opaque `https://...invalid/JOB/FILE`. Sanitize
// then allows the URL through, harden's wildcard prefix accepts http/https,
// and the `components.img` override (JobImage) recognises the marker host
// and resolves the real bucket image.
export const IMAGE_MARKER_HOST = 'uipath-image.invalid';
const IMAGE_RAW_PATTERN = /image:\/\/([^/\s)"']+)\/([^\s)"']+)/g;
// Matches a markdown link `[alt](image://JOB/FILE)` regardless of whether
// the URL has been rewritten to the marker yet. The leading `!` test in
// the replacer skips already-imagified syntax.
const IMAGE_LINK_PATTERN =
  /\[([^\]]*)\]\(image:\/\/([^/\s)"']+)\/([^\s)"']+)\)/g;

export function rewriteImageUrlsForRender(md: string): string {
  if (!md || !md.includes('image://')) return md;
  // Step 1: promote any `[alt](image://…)` link syntax to `![alt](image://…)`
  // image syntax. The LLM occasionally emits screenshot references as links,
  // which markdown would render as a clickable `<a href="image://…">` —
  // bypassing our JobImage component override entirely. image:// is our
  // internal screenshot scheme, so it should always be an inline image.
  const imagified = md.replace(
    IMAGE_LINK_PATTERN,
    (match, alt, jobId, file, offset: number, source: string) => {
      if (offset > 0 && source[offset - 1] === '!') return match; // already an image
      return `![${alt}](image://${jobId}/${file})`;
    },
  );
  // Step 2: rewrite image://JOB/FILE → https://uipath-image.invalid/JOB/FILE
  // so Streamdown's bundled rehype-sanitize allows the src through. The
  // JobImage component decodes the marker host and pulls the real bytes
  // from the bucket cache.
  return imagified.replace(
    IMAGE_RAW_PATTERN,
    (_match, jobId, file) => `https://${IMAGE_MARKER_HOST}/${jobId}/${file}`,
  );
}

// Substitutes `image://JOB/FILE` URLs in the markdown with the marker
// host URL Streamdown's sanitize plugin will accept, AND warms the blob:
// cache as a side effect so JobImage's first render is a sync cache hit.
//
// Why not return blob: URLs directly in the text? Streamdown bundles
// rehype-sanitize with the default schema, which only allows `src` with
// http/https — `blob:` and `image://` both get stripped, and rehype-harden
// (running after sanitize) then replaces the bare <img> with an
// "[Image blocked]" span. Rewriting to the marker host bypasses sanitize;
// JobImage decodes the marker and pulls the blob from the cache populated
// here.
async function resolveImageUrls(text: string): Promise<string> {
  if (!text || !text.includes('image://')) return text ?? '';
  const matches = [...text.matchAll(IMAGE_RAW_PATTERN)];
  if (matches.length === 0) return text;
  const ctx = defaultBucketContext();
  await Promise.all(matches.map(async ([, jobId, filename]) => {
    const path = imageBucketPath(jobId, filename);
    if (imageBlobUrlCache.has(path)) return;
    try {
      await getImageBlobUrl(ctx, path);
    } catch (err) {
      console.error('[image] failed to resolve', `image://${jobId}/${filename}`, err);
    }
  }));
  return rewriteImageUrlsForRender(text);
}

export async function resolveImageUrlsInMarkdownAsync(md: string): Promise<string> {
  return resolveImageUrls(md);
}

export async function resolveImageUrlsInHtmlAsync(html: string): Promise<string> {
  return resolveImageUrls(html);
}

// Kept for backward compatibility — callers that cannot easily go async.
export function resolveImageUrlsInMarkdown(md: string): string {
  return md ?? '';
}

export function resolveImageUrlsInHtml(html: string): string {
  return html ?? '';
}

export async function listJobImages(jobId: string): Promise<string[]> {
  try {
    const images = await listProjectImages(defaultBucketContext(), jobId);
    console.log('[image] listJobImages', jobId, '→', images);
    return images;
  } catch (err) {
    console.error('[image] listJobImages failed', jobId, err);
    return [];
  }
}

// ─── stub the job-level event stream ───────────────────────────────────────

/**
 * Polling fallback for the reference app's SSE stream. Every POLL_INTERVAL_MS
 * we fetch the job, diff the stage set, and emit synthetic AgentEvents for
 * any status transitions since the last tick. The fetched Job is also
 * pushed through `options.onJob` so the UI doesn't need its own parallel
 * `getJob` poll — this is the single source of truth for detail-page data.
 *
 *   - chained setTimeout (no overlap on slow networks)
 *   - paused while the tab is hidden, kicked on visibilitychange → visible
 *   - in-flight protection: a visibility return mid-fetch queues a follow-up
 *
 * Swap for a real WebSocket / UiPath event stream when that's wired.
 */
const POLL_INTERVAL_MS = 4_000;

export function subscribeJobEvents(
  jobId: string,
  onEvent: (e: AgentEvent) => void,
  options?: {
    onJob?: (j: Job) => void;
    onError?: (err: unknown) => void;
  },
): () => void {
  let stopped = false;
  let seq = 0;
  let lastByStage: Record<string, { status: UIStageStatus; startedAt?: number }> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let refetchPending = false;

  const isHidden = () =>
    typeof document !== 'undefined' && document.hidden;

  const schedule = () => {
    if (stopped || timer !== null || isHidden()) return;
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, POLL_INTERVAL_MS);
  };

  const tick = async () => {
    if (stopped) return;
    if (inFlight) {
      refetchPending = true;
      return;
    }
    if (isHidden()) return;
    inFlight = true;
    try {
      const job = await getJob(jobId, { force: true });
      if (stopped) return;
      options?.onJob?.(job);
      const nextByStage: Record<string, { status: UIStageStatus; startedAt?: number }> = {};
      for (const s of job.stages) {
        const prev = lastByStage[s.id];
        const startedAt =
          s.status === 'running'
            ? (prev?.startedAt ??
              (s.started_at ? Date.parse(s.started_at) : Date.now()))
            : undefined;
        nextByStage[s.id] = startedAt !== undefined ? { status: s.status, startedAt } : { status: s.status };
      }

      for (const [stageId, nextState] of Object.entries(nextByStage)) {
        const prev = lastByStage[stageId];
        const statusChanged = !prev || prev.status !== nextState.status;
        const stage = job.stages.find((s) => s.id === stageId);

        if (statusChanged) {
          if (nextState.status === 'running') {
            emit('stage.started', stageId, stage?.kind, {
              kind: stage?.kind,
            });
          } else if (nextState.status === 'awaiting_review') {
            emit('stage.completed', stageId, stage?.kind, {});
          } else if (nextState.status === 'approved') {
            emit('stage.approved', stageId, stage?.kind, {});
          } else if (nextState.status === 'failed') {
            emit('stage.failed', stageId, stage?.kind, {
              error: stage?.error ?? '',
            });
          }
        }

        // Heartbeat: while still running, emit an `agent.thinking` row.
        // No UI consumes this today (the live activity drawer was removed),
        // but keeping it cheaply preserves the stream shape for any future
        // consumer wired into onEvent.
        if (nextState.status === 'running' && nextState.startedAt !== undefined) {
          const elapsed = Math.max(0, Math.round((Date.now() - nextState.startedAt) / 1000));
          emit('agent.thinking', stageId, stage?.kind, {
            text: thinkingText(stage?.kind, elapsed),
          });
        }
      }
      lastByStage = nextByStage;
    } catch (err) {
      if (!stopped) options?.onError?.(err);
    } finally {
      inFlight = false;
      if (stopped) return;
      if (refetchPending) {
        refetchPending = false;
        void tick();
      } else {
        schedule();
      }
    }
  };

  const emit = (
    type: string,
    stageId: string,
    stageKind: string | undefined,
    payload: Record<string, unknown>,
  ): void => {
    onEvent({
      seq: ++seq,
      type,
      stage_id: stageId,
      ...(stageKind ? { stage_kind: stageKind } : {}),
      payload,
      created_at: new Date().toISOString(),
    });
  };

  const onVisible = () => {
    if (stopped || isHidden()) return;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    void tick();
  };

  // If the cache is warm (e.g., uploadFile just populated it), paint
  // synchronously and defer the first network tick by one poll interval.
  // Cold cache (direct URL load, refresh) keeps the immediate-tick path.
  const cached = jobCache.get(jobId);
  if (cached && Date.now() - cached.at < JOB_CACHE_TTL_MS) {
    options?.onJob?.(cached.value);
    for (const s of cached.value.stages) {
      lastByStage[s.id] =
        s.status === 'running'
          ? {
              status: s.status,
              startedAt: s.started_at ? Date.parse(s.started_at) : Date.now(),
            }
          : { status: s.status };
    }
    schedule();
  } else {
    void tick();
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisible);
  }

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisible);
    }
  };
}

function thinkingText(stageKind: string | undefined, elapsedSec: number): string {
  const label = (() => {
    switch (stageKind) {
      case 'add':
      case 'pdd':
        return 'Drafting the Agent Design Document (ADD)';
      case 'asdd':
      case 'sdd':
        return 'Drafting the Agentic Solution Design Document (ASDD)';
      case 'test_cases':
        return 'Generating positive / negative test cases and UAT plan';
      case 'code_gen':
        return 'Composing Build Automation Briefing for UiPath Studio';
      default:
        return 'Generating stage output';
    }
  })();

  // Rough step progression so the text changes as time passes. Opus runs
  // commonly take 30–90s; show cues the reviewer will recognise.
  let step: string;
  if (elapsedSec < 5) step = 'Loading source from bucket…';
  else if (elapsedSec < 10) step = 'Extracting text (mammoth / pdfjs)…';
  else if (elapsedSec < 20) step = 'Sending prompt to UiPath LLM Gateway…';
  else step = 'Waiting for model response (Claude Opus is generating sections)…';

  return `${label} — ${step}  (${elapsedSec}s elapsed)`;
}

// ─── helpers ───────────────────────────────────────────────────────────────

function inputTypeToArtifactKind(t: InputType | UploadFileInputType): ArtifactRecord['kind'] {
  if (t === 'pdd_doc' || t === 'doc' || t === 'pdf') return 'brd';
  if (t === 'video') return 'video';
  if (t === 'transcript') return 'transcript';
  return 'meeting_url';
}

// ─── templates ─────────────────────────────────────────────────────────────

export interface ActiveTemplate {
  record: TemplateRecord;
  definition: TemplateDefinition;
}

export interface TemplateUploadInput {
  name: string;
  kind: TemplateKind;
  /** Raw binary bytes (from a File / Blob the user uploaded). */
  binary: Blob;
  /** TemplateDefinition to persist alongside the binary. */
  definition: TemplateDefinition;
  /** True to mark this row active immediately (and demote any existing
   *  active for the same kind). */
  setActive?: boolean;
}

const TEMPLATE_BINARY_NAMES: Record<TemplateKind, string> = {
  add: 'template.docx',
  asdd: 'template.docx',
  test_cases: 'template.xlsx',
};

/**
 * List all non-archived templates of a kind. Active row (if any) is
 * always returned alongside available ones — UI surfaces it via the
 * `isActive` flag on each row.
 */
export async function listTemplatesByKind(
  kind: TemplateKind,
): Promise<TemplateRecord[]> {
  const repo = getEntityRepo();
  const rows = await repo.templates.listAvailableByKind(kind);
  return rows.sort((a, b) =>
    (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
  );
}

/**
 * Mark a template active for its kind. Demotes any other active template of
 * the same kind in the process. Cannot activate an archived row — caller
 * must unarchive first (UI hides the action; this is a defensive guard).
 */
export async function setActiveTemplate(templateId: string): Promise<void> {
  const repo = getEntityRepo();
  const target = await repo.templates.byId(templateId);
  if (!target) throw new Error(`Template ${templateId} not found`);
  if (target.status !== 'active') {
    throw new Error(`Cannot activate archived template ${templateId} — restore first`);
  }
  if (target.isActive) {
    invalidateTemplateCache(target.kind);
    return;
  }
  // Demote any current active row(s) for this kind FIRST so we don't briefly
  // have two active rows. Multiple shouldn't exist but the listAvailableByKind
  // returns them all defensively.
  const others = await repo.templates.listAvailableByKind(target.kind);
  await Promise.all(
    others
      .filter((r) => r.isActive && r.Id !== target.Id)
      .map((r) =>
        repo.templates.update({ Id: r.Id, isActive: false, updatedAt: new Date().toISOString() }),
      ),
  );
  await repo.templates.update({
    Id: target.Id,
    isActive: true,
    updatedAt: new Date().toISOString(),
  });
  invalidateTemplateCache(target.kind);
}

/**
 * Demote a template — flips `isActive` to false without changing `status`.
 * After this no template is bound for that kind, so the home-page guard
 * blocks new job creation until an admin activates one again. Useful when
 * you have a single template and want to take it offline (you couldn't
 * archive or delete the active row otherwise — those actions refuse to
 * touch active templates).
 */
export async function deactivateTemplate(templateId: string): Promise<void> {
  const repo = getEntityRepo();
  const target = await repo.templates.byId(templateId);
  if (!target) throw new Error(`Template ${templateId} not found`);
  if (!target.isActive) {
    invalidateTemplateCache(target.kind);
    return;
  }
  await repo.templates.update({
    Id: target.Id,
    isActive: false,
    updatedAt: new Date().toISOString(),
  });
  invalidateTemplateCache(target.kind);
}

/**
 * Soft-delete: status → archived. Active templates are demoted at the same
 * time (an archived row should never be the active one).
 */
export async function archiveTemplate(templateId: string): Promise<void> {
  const repo = getEntityRepo();
  const target = await repo.templates.byId(templateId);
  if (!target) throw new Error(`Template ${templateId} not found`);
  await repo.templates.update({
    Id: target.Id,
    status: 'archived',
    isActive: false,
    updatedAt: new Date().toISOString(),
  });
  invalidateTemplateCache(target.kind);
}

/**
 * Hard-delete a template. Removes the entity row AND both files from the
 * bucket (`template.docx` / `template.xlsx` + `definition.json`). Refuses
 * to delete the currently-active template — the caller must activate
 * another row for that kind first, otherwise the next stage run will throw.
 *
 * Bucket-side cleanup is best-effort: we log per-file failures but still
 * remove the entity row. The orphaned files (if any) take ~340KB each and
 * are no longer referenced — they're harmless leakage that an admin can
 * clean up manually via `probe:bucket` if needed.
 */
export async function deleteTemplateHard(templateId: string): Promise<void> {
  const repo = getEntityRepo();
  const target = await repo.templates.byId(templateId);
  if (!target) throw new Error(`Template ${templateId} not found`);
  if (target.isActive) {
    throw new Error(
      'Cannot delete the active template — set a different template active first.',
    );
  }
  const ctx = defaultBucketContext();
  await Promise.all([
    deleteBucketFile(ctx, target.bucketTemplatePath).catch((err) => {
      console.warn('[deleteTemplate] binary delete failed', err);
    }),
    deleteBucketFile(ctx, target.bucketDefinitionPath).catch((err) => {
      console.warn('[deleteTemplate] definition delete failed', err);
    }),
  ]);
  await repo.templates.delete(templateId);
  invalidateTemplateCache(target.kind);
}

/**
 * Restore an archived template. Does NOT auto-activate — the user must
 * explicitly mark it active again.
 */
export async function restoreTemplate(templateId: string): Promise<void> {
  const repo = getEntityRepo();
  const target = await repo.templates.byId(templateId);
  if (!target) throw new Error(`Template ${templateId} not found`);
  await repo.templates.update({
    Id: target.Id,
    status: 'active',
    updatedAt: new Date().toISOString(),
  });
  invalidateTemplateCache(target.kind);
}

/**
 * Upload a new template (binary + definition) and create a Template entity
 * row. Returns the new templateId. The bucket layout is:
 *   /templates/{Id}/template.{docx|xlsx}
 *   /templates/{Id}/definition.json
 *
 * If `setActive` is true, the new row is marked active for its kind and
 * any existing active is demoted.
 */
export async function uploadTemplate(
  input: TemplateUploadInput,
): Promise<string> {
  const templateId = crypto.randomUUID();
  const ctx = defaultBucketContext();
  const binaryName = TEMPLATE_BINARY_NAMES[input.kind];
  const binaryPath = `/templates/${templateId}/${binaryName}`;
  const definitionPath = `/templates/${templateId}/definition.json`;

  await uploadArtifact(ctx, binaryPath, input.binary);
  await uploadText(
    ctx,
    definitionPath,
    JSON.stringify(input.definition, null, 2),
    'application/json',
  );

  const repo = getEntityRepo();
  const now = new Date().toISOString();
  const inserted = await repo.templates.insert({
    name: input.name,
    kind: input.kind,
    status: 'active',
    isActive: false, // flipped below if setActive
    bucketTemplatePath: binaryPath,
    bucketDefinitionPath: definitionPath,
    promptVersion: input.definition.promptVersion,
    createdAt: now,
    updatedAt: now,
  });
  if (input.setActive) {
    await setActiveTemplate(inserted.Id);
  } else {
    invalidateTemplateCache(input.kind);
  }
  return inserted.Id;
}

/**
 * Replace the definition.json of an existing template (no new row created).
 * Bumps `updatedAt` + `promptVersion`. Used by the authoring UI when COE
 * tweaks block rules without re-uploading the binary.
 */
export async function updateTemplateDefinition(
  templateId: string,
  definition: TemplateDefinition,
): Promise<void> {
  const repo = getEntityRepo();
  const target = await repo.templates.byId(templateId);
  if (!target) throw new Error(`Template ${templateId} not found`);
  await uploadText(
    defaultBucketContext(),
    target.bucketDefinitionPath,
    JSON.stringify(definition, null, 2),
    'application/json',
  );
  await repo.templates.update({
    Id: target.Id,
    promptVersion: definition.promptVersion,
    updatedAt: new Date().toISOString(),
  });
  invalidateTemplateCache(target.kind);
}

/**
 * Fetch a specific template by id along with its definition.json.
 * Used by the per-template authoring page; bypasses the active-only cache.
 */
export async function loadTemplate(
  templateId: string,
): Promise<{ record: TemplateRecord; definition: TemplateDefinition } | null> {
  const repo = getEntityRepo();
  const record = await repo.templates.byId(templateId);
  if (!record) return null;
  const definitionJson = await downloadText(
    defaultBucketContext(),
    record.bucketDefinitionPath,
  );
  const definition = JSON.parse(definitionJson) as TemplateDefinition;
  return { record, definition };
}

async function rebuildMissingTemplateDefinition(
  kind: TemplateKind,
  record: TemplateRecord,
  cause: unknown,
): Promise<TemplateDefinition | null> {
  if (kind === 'test_cases') return null;
  console.warn(
    `[loadActiveTemplate] definition.json missing or empty for active ${kind} template; ` +
      `rebuilding from ${record.bucketTemplatePath}`,
    cause,
  );
  const ctx = defaultBucketContext();
  const binary = await downloadArtifact(ctx, record.bucketTemplatePath);
  const parsedSections = await parseDocxBlocks(binary);
  const definition = buildDefaultDefinition({
    name: record.name,
    kind,
    sections: parsedSections,
  });
  await uploadText(
    ctx,
    record.bucketDefinitionPath,
    JSON.stringify(definition, null, 2),
    'application/json',
  );
  try {
    await getEntityRepo().templates.update({
      Id: record.Id,
      promptVersion: definition.promptVersion,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('[loadActiveTemplate] repaired definition but template row update failed', err);
  }
  return definition;
}

/**
 * In-memory cache for `loadActiveTemplate`. The COE rarely changes the active
 * template, but every stage run + every export reads it, so caching the row
 * + parsed definition.json saves dozens of round-trips per session.
 *
 * The entity row is checked on every call and the bucket JSON is reused only
 * when the active row's identity + updatedAt still match. This keeps reject /
 * retry deterministic after another tab or admin session edits a template.
 */
const TEMPLATE_CACHE_TTL_MS = 60_000;
type TemplateCacheEntry = { value: ActiveTemplate; fetchedAt: number };
const activeTemplateCache = new Map<TemplateKind, TemplateCacheEntry>();

export function invalidateTemplateCache(kind?: TemplateKind): void {
  if (kind) activeTemplateCache.delete(kind);
  else activeTemplateCache.clear();
  if (kind) parsedTemplateCache.delete(kind);
  else parsedTemplateCache.clear();
}

// Cache for parseDocxBlocks(template.docx). The review-stage editor uses the
// parsed sections to source static block content, so it pairs with
// loadActiveTemplate. Same TTL keeps the two in sync.
type ParsedTemplateEntry = {
  recordId: string;
  parsedSections: ParsedDocxSection[];
  fetchedAt: number;
};
const parsedTemplateCache = new Map<TemplateKind, ParsedTemplateEntry>();

/**
 * Load the currently bound template for a given kind. Reads the entity row,
 * downloads the definition.json from the bucket, and parses it.
 *
 * Returns `null` when no active template exists — callers (stage runners,
 * job creation) should surface a "please contact admin to configure
 * templates" message rather than fall back to hardcoded behaviour.
 */
export async function loadActiveTemplate(
  kind: TemplateKind,
  opts: { force?: boolean } = {},
): Promise<ActiveTemplate | null> {
  const repo = getEntityRepo();
  const record = await repo.templates.activeForKind(kind);
  if (!record) {
    activeTemplateCache.delete(kind);
    return null;
  }

  if (!opts.force) {
    const cached = activeTemplateCache.get(kind);
    const cacheFresh = cached && Date.now() - cached.fetchedAt < TEMPLATE_CACHE_TTL_MS;
    const sameActiveRow =
      cached?.value.record.Id === record.Id &&
      cached.value.record.updatedAt === record.updatedAt &&
      cached.value.record.bucketDefinitionPath === record.bucketDefinitionPath;
    if (cacheFresh && sameActiveRow) {
      const value: ActiveTemplate = { record, definition: cached.value.definition };
      activeTemplateCache.set(kind, { value, fetchedAt: Date.now() });
      return value;
    }
  }

  let definition: TemplateDefinition;
  try {
    const definitionJson = await downloadText(defaultBucketContext(), record.bucketDefinitionPath);
    definition = JSON.parse(definitionJson) as TemplateDefinition;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isDownloadFailure =
      message.includes('Failed to download') ||
      message.includes('Load failed') ||
      message.includes('NetworkError') ||
      message.includes('fetch') ||
      message.includes('404') ||
      message.toLowerCase().includes('not found');
    if (isDownloadFailure) {
      try {
        const rebuilt = await rebuildMissingTemplateDefinition(kind, record, err);
        if (rebuilt) {
          definition = rebuilt;
        } else {
          throw err;
        }
      } catch (repairErr) {
        throw new Error(
          `Failed to download definition.json for active ${kind} template ` +
            `(${record.Id}, ${record.bucketDefinitionPath}): ${message}. ` +
            `Automatic repair failed: ${
              repairErr instanceof Error ? repairErr.message : repairErr
            }`,
        );
      }
    } else {
      throw new Error(
        `definition.json for ${kind} template ${record.Id} is not valid JSON: ${message}`,
      );
    }
  }
  if (definition.schemaVersion !== 1) {
    throw new Error(
      `Unsupported TemplateDefinition.schemaVersion=${definition.schemaVersion} for ${kind} template ${record.Id}`,
    );
  }
  if (kind !== 'test_cases' && definition.sections.length === 0) {
    const rebuilt = await rebuildMissingTemplateDefinition(
      kind,
      record,
      new Error('definition has no sections'),
    );
    if (rebuilt) definition = rebuilt;
  }
  const value: ActiveTemplate = { record, definition };
  activeTemplateCache.set(kind, { value, fetchedAt: Date.now() });
  return value;
}

/**
 * Load the active template AND the parsed sections of its source docx. The
 * review-stage editor uses the parsed sections as the source of truth for
 * static block content (paragraph text and table rows that the COE didn't
 * mark as dynamic) so reviewers see the same static boilerplate the export
 * will emit, end-to-end with the LLM-authored dynamic blocks.
 */
export async function loadActiveTemplateWithParsed(
  kind: TemplateKind,
  opts: { force?: boolean } = {},
): Promise<{ active: ActiveTemplate; parsedSections: ParsedDocxSection[] } | null> {
  const active = await loadActiveTemplate(kind, opts);
  if (!active) return null;

  const cached = parsedTemplateCache.get(kind);
  if (
    !opts.force &&
    cached &&
    cached.recordId === active.record.Id &&
    Date.now() - cached.fetchedAt < TEMPLATE_CACHE_TTL_MS
  ) {
    return { active, parsedSections: cached.parsedSections };
  }

  let parsedSections: ParsedDocxSection[] = [];
  try {
    const blob = await downloadArtifact(defaultBucketContext(), active.record.bucketTemplatePath);
    parsedSections = await parseDocxBlocks(blob);
  } catch (err) {
    console.warn(
      `[loadActiveTemplateWithParsed] failed to parse template binary for ${kind} ` +
        `(${active.record.Id}, ${active.record.bucketTemplatePath}):`,
      err,
    );
    // Fall through with empty parsedSections — the editor still renders
    // dynamic content; static cards just show a "template binary
    // unavailable" placeholder.
  }
  parsedTemplateCache.set(kind, {
    recordId: active.record.Id,
    parsedSections,
    fetchedAt: Date.now(),
  });
  return { active, parsedSections };
}

// Re-exports so `@/lib/api` and `@/lib/sse` wrapper modules stay 1-line.
export { codeGenBundlePath, stageOutputPath, downloadArtifact, getDownloadUrl };
