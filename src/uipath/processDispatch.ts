/**
 * Phase 3 dispatch — kick off the published `video-add-agent` UiPath
 * Orchestrator process for a video ADD stage.
 *
 * Source repo for the agent: https://github.com/sindhujamallappa/VideoDecryption
 * Publishing instructions: see PUBLISH.md in that repo.
 *
 * Replaces the polling daemon (scripts/poll_daemon.py in the source repo)
 * for production use. The daemon stays in the source repo as a documented
 * fallback for dev / Orchestrator-down scenarios.
 *
 * Contract: this function takes the same context the daemon's
 * `build_input_dict` builds today and hands it to the Orchestrator
 * process via SDK `Processes.start`. The agent itself updates the
 * AgentifyStage row on completion (awaiting_approval / rejected) and
 * writes content.json + content.md to the bucket — same downstream as
 * the daemon path. `subscribeJobEvents` polling picks up the row
 * transition with no UI changes needed.
 *
 * The published process name + version must match what was used when
 * running `uipath publish` from the source repo. Override via
 * VITE_VIDEO_AGENT_PROCESS_NAME env var if a different name is
 * published on a given tenant.
 */
import { Processes } from '@uipath/uipath-typescript/processes';
import { loadConfig } from '../config';
import { getEntityRepo, type ArtifactRecord } from './entities';
import { getSdk } from './client';

const DEFAULT_PROCESS_NAME = 'video-add-agent';

function processName(): string {
  const override = import.meta.env.VITE_VIDEO_AGENT_PROCESS_NAME;
  return typeof override === 'string' && override.length > 0
    ? override
    : DEFAULT_PROCESS_NAME;
}

function pickVideoArtifact(rows: ArtifactRecord[]): ArtifactRecord | undefined {
  return rows.find(
    (a) => a.kind === 'video' || (a.mimeType ?? '').startsWith('video/'),
  );
}

function basename(path: string): string {
  const cleaned = path.replace(/\\/g, '/');
  const idx = cleaned.lastIndexOf('/');
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export interface DispatchVideoAgentArgs {
  projectId: string;
  stageId: string;
  startedAt: string;
}

export interface DispatchVideoAgentResult {
  jobKey: string;
  processName: string;
}

/**
 * Build the AgentInput payload (same shape `video_add_agent.models.input.AgentInput`
 * expects) and call Processes.start. Throws on missing prerequisites
 * (project, video artifact, active template) — caller is responsible
 * for translating throws into a stage `rejected` update.
 */
export async function dispatchVideoAgent(
  args: DispatchVideoAgentArgs,
): Promise<DispatchVideoAgentResult> {
  const cfg = loadConfig();
  const repo = getEntityRepo();

  const [project, artifacts] = await Promise.all([
    repo.projects.byId(args.projectId),
    repo.artifacts.forProject(args.projectId),
  ]);
  if (!project) {
    throw new Error(`dispatchVideoAgent: project ${args.projectId} not found`);
  }
  const artifact = pickVideoArtifact(artifacts);
  if (!artifact) {
    throw new Error(
      `dispatchVideoAgent: no video artifact for project ${args.projectId}`,
    );
  }

  // Lazy import to avoid the dataAdapter <-> processDispatch module cycle.
  // dataAdapter.firstStageKickoff is the only caller and already lives in
  // that file; static-importing loadActiveTemplate here would re-introduce
  // the cycle at evaluation time.
  const { loadActiveTemplate } = await import('./dataAdapter');
  const active = await loadActiveTemplate('add');
  if (!active) {
    throw new Error(
      'dispatchVideoAgent: no active AgentifyTemplate row for kind=add',
    );
  }

  const inputPayload = {
    projectId: args.projectId,
    stageId: args.stageId,
    projectName: project.name ?? args.projectId,
    inputType: 'video' as const,
    sourceFilename: basename(artifact.bucketPath) || 'video.mp4',
    videoArtifact: {
      id: artifact.Id,
      kind: 'video' as const,
      bucketPath: artifact.bucketPath,
      mimeType: artifact.mimeType ?? 'video/mp4',
      sizeBytes: artifact.sizeBytes ?? 0,
    },
    bucketContext: { bucketId: cfg.bucketId, folderId: cfg.folderId },
    activeAddTemplate: {
      templateId: active.record.Id,
      promptVersion: active.record.promptVersion ?? '',
      // Python schema is `definition: str` (parsed inside the agent).
      // Re-stringify the parsed object — same content, possibly different
      // whitespace from the bucket original; the agent's
      // `model_validate_json` is whitespace-insensitive.
      definition: JSON.stringify(active.definition),
    },
  };

  const sdk = await getSdk();
  const processes = new Processes(sdk);
  const jobs = await processes.start(
    {
      processName: processName(),
      inputArguments: JSON.stringify(inputPayload),
    },
    cfg.folderId,
  );

  const jobKey = jobs[0]?.key;
  if (!jobKey) {
    throw new Error(
      `dispatchVideoAgent: Processes.start returned no jobs for ${processName()} in folder ${cfg.folderId}`,
    );
  }
  return { jobKey, processName: processName() };
}
