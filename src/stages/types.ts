export const STAGE_ORDER = [
  'add',
  'asdd',
  'test_cases',
  'code_gen',
] as const;

export type StageKind = (typeof STAGE_ORDER)[number];

export type StageStatus =
  | 'pending'
  | 'running'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected';

export type ArtifactKind =
  | 'brd'
  | 'video'
  | 'transcript'
  | 'add_docx'
  | 'asdd_docx'
  | 'test_xlsx'
  | 'briefing'
  | 'bundle_zip';

interface ArtifactRef {
  id: string;
  kind: ArtifactKind;
  bucketPath: string;
  mimeType: string;
}

export interface PreviousStageOutput extends ArtifactRef {
  /** Parsed JSON from the stage's content.json in the bucket, if available. */
  contentJson?: Record<string, string>;
  /** Stitched markdown content (for human-readable context). */
  contentMd?: string;
}

export interface StageInput {
  projectId: string;
  stageId: string;
  artifacts: ArtifactRef[];
  previousOutputs: Partial<Record<StageKind, PreviousStageOutput>>;
}

interface StageOutput {
  artifact: ArtifactRef;
  summary?: string;
}

export type StageProgressEvent =
  | { type: 'section_started'; name: string; index: number; total: number }
  | { type: 'section_delta'; name: string; delta: string }
  | { type: 'section_completed'; name: string; index: number; total: number }
  | { type: 'done'; output: StageOutput }
  | { type: 'error'; message: string };

export interface StageContext {
  folderId: number;
  bucketId: number;
  /** Default LLM model for this stage (override per-stage). */
  model?: string;
  signal?: AbortSignal;
}

export interface StageDefinition {
  kind: StageKind;
  run(input: StageInput, ctx: StageContext): AsyncIterable<StageProgressEvent>;
}
