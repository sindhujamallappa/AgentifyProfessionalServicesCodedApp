/**
 * Stage execution engine. Reads the stage + its project's artifacts from
 * Data Fabric / Buckets, dispatches to the registered handler for that stage
 * kind, and streams progress back. On ANY error, writes a descriptive
 * `error` to the Stage row and flips status to "rejected" (mapped to UI
 * "failed") so the UI surfaces it — never leaves the stage hanging in
 * "running" state.
 */
import { loadConfig } from '../config';
import { downloadText } from '../uipath/buckets';
import { getEntityRepo } from '../uipath/entities';
import { addStageDefinition } from './add';
import { asddStageDefinition } from './asdd';
import { codeGenStageDefinition } from './codeGen';
import { testCasesStageDefinition } from './testCases';
import { getStageDefinition, registerStage } from './registry';
import { normalizeStageKind, type PreviousStageOutput, type StageDefinition, type StageInput, type StageKind } from './types';

let registered = false;
function ensureRegistered(): void {
  if (registered) return;
  registerStage(addStageDefinition);
  registerStage(asddStageDefinition);
  registerStage(testCasesStageDefinition);
  registerStage(codeGenStageDefinition);
  registered = true;
}

async function failStage(stageId: string, msg: string): Promise<void> {
  const repo = getEntityRepo();
  try {
    await repo.stages.update({
      Id: stageId,
      status: 'rejected',
      completedAt: new Date().toISOString(),
      ...({ errorDesc: msg.slice(0, 2000) } as object),
    } as { Id: string });
  } catch (writeErr) {
    console.error('[runStage] failed to persist error state:', writeErr);
  }
}

export async function runStage(stageId: string): Promise<void> {
  console.log(`[runStage] start stageId=${stageId}`);
  // Guards for the entire run window:
  //   - beforeunload: prompt the user before they refresh/close the tab,
  //     since the LLM fetch dies with the tab and the response cannot be
  //     recovered (UiPath gateway is sync, no resumable session).
  //   - BroadcastChannel: reply to liveness pings from other tabs so they
  //     can tell this stage is being executed somewhere. See
  //     src/ui/lib/stageLiveness.ts.
  const beforeUnloadGuard = (e: BeforeUnloadEvent) => {
    e.preventDefault();
    e.returnValue = '';
  };
  let bc: BroadcastChannel | null = null;
  let onPing: ((e: MessageEvent) => void) | null = null;
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', beforeUnloadGuard);
    if (typeof BroadcastChannel !== 'undefined') {
      bc = new BroadcastChannel('agentify-stage-runs');
      onPing = (e: MessageEvent) => {
        const msg = e.data as { type?: string; stageId?: string } | null;
        if (msg?.type === 'who-runs' && msg.stageId === stageId) {
          bc?.postMessage({ type: 'i-run', stageId });
        }
      };
      bc.addEventListener('message', onPing);
    }
  }
  try {
    return await runStageInner(stageId);
  } finally {
    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', beforeUnloadGuard);
    }
    if (bc && onPing) {
      bc.removeEventListener('message', onPing);
      bc.close();
    }
  }
}

async function runStageInner(stageId: string): Promise<void> {
  ensureRegistered();
  const repo = getEntityRepo();
  const cfg = loadConfig();

  // ── 1. Find the stage directly ────────────────────────────────────────
  let stage: Awaited<ReturnType<typeof repo.stages.byId>> | undefined;
  try {
    stage = await repo.stages.byId(stageId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[runStage] lookup failed: ${msg}`, err);
    await failStage(stageId, `Stage lookup failed: ${msg}`);
    return;
  }
  if (!stage) {
    console.error(`[runStage] stage ${stageId} not found`);
    await failStage(stageId, `Stage ${stageId} not found`);
    return;
  }
  const projectId = stage.projectId;
  console.log(`[runStage] resolved stage kind=${stage.kind} in project=${projectId}`);

  const def: StageDefinition | undefined = getStageDefinition(stage.kind as StageKind);
  if (!def) {
    const msg = `No handler registered for stage kind "${stage.kind}"`;
    console.error(`[runStage] ${msg}`);
    await failStage(stageId, msg);
    return;
  }

  // ── 2. Build handler input ────────────────────────────────────────────
  let input: StageInput;
  try {
    const artifacts = await repo.artifacts.forProject(projectId);
    const sibling = await repo.stages.forProject(projectId);
    const previousOutputs: StageInput['previousOutputs'] = {};

    // Pull previously-generated content from each approved sibling stage's
    // bucket file. Opens a read URI per prior output — 2-3 fetches per run.
    for (const s of sibling) {
      if (s.Id === stageId) continue;
      const isApproved = s.status === 'approved' || s.status === 'complete';
      const hasContent = typeof s.outputBucketPath === 'string' && s.outputBucketPath.length > 0;
      if (!isApproved || !hasContent) continue;
      const entry: PreviousStageOutput = {
        id: s.Id,
        kind: 'brd',
        bucketPath: s.outputBucketPath!,
        mimeType: 'application/json',
      };
      try {
        const rawJson = await downloadText(
          { bucketId: cfg.bucketId, folderId: cfg.folderId },
          s.outputBucketPath!,
        );
        const parsedRaw: unknown = JSON.parse(rawJson);
        if (parsedRaw === null || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
          throw new Error(`expected object, got ${Array.isArray(parsedRaw) ? 'array' : typeof parsedRaw}`);
        }
        const parsed = parsedRaw as Record<string, unknown>;
        // Only surface the flat `{string: string}` shape to downstream
        // handlers; nested shapes (test_cases) come through unmodified via
        // the explicit type assertion at the consumer side.
        entry.contentJson = Object.fromEntries(
          Object.entries(parsed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]),
        );
      } catch (err) {
        console.warn(`[runStage] failed to parse previous output for ${s.kind}:`, err);
      }
      previousOutputs[s.kind as StageKind] = entry;
      const normalizedKind = normalizeStageKind(s.kind);
      if (normalizedKind) previousOutputs[normalizedKind] = entry;
    }

    input = {
      projectId,
      stageId,
      artifacts: artifacts
        .filter((a) => !a.stageId)
        .map((a) => ({ id: a.Id, kind: a.kind, bucketPath: a.bucketPath, mimeType: a.mimeType })),
      previousOutputs,
    };
    console.log(
      `[runStage] input: ${input.artifacts.length} raw artifact(s), ${Object.keys(previousOutputs).length} prior output(s)`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[runStage] building input failed: ${msg}`, err);
    await failStage(stageId, `Building stage input failed: ${msg}`);
    return;
  }

  // ── 3. Mark running + invoke handler ──────────────────────────────────
  try {
    await repo.stages.update({
      Id: stageId,
      status: 'running',
      startedAt: new Date().toISOString(),
    });
    console.log(`[runStage] handler start kind=${stage.kind}`);
    const iterator = def.run(input, {
      folderId: cfg.folderId,
      bucketId: cfg.bucketId,
    });
    for await (const evt of iterator) {
      console.log(`[runStage] event:`, evt.type, 'name' in evt ? evt.name : '');
      if (evt.type === 'error') {
        throw new Error(evt.message);
      }
    }
    console.log(`[runStage] handler completed for ${stageId}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[runStage] handler failed: ${msg}`, err);
    await failStage(stageId, msg);
    throw err;
  }
}
