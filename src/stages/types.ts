export type StageKind = 'pdd' | 'sdd' | 'test_cases' | 'code_gen';

export const STAGE_ORDER: readonly StageKind[] = ['pdd', 'sdd', 'test_cases', 'code_gen'] as const;

export const STAGE_LABEL: Record<StageKind, string> = {
  pdd: 'ADD',
  sdd: 'ASDD',
  test_cases: 'Test Cases',
  code_gen: 'Code Generation',
};

export type StageStatus =
  | 'pending'
  | 'running'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'complete';

export type ArtifactKind =
  | 'brd'
  | 'video'
  | 'transcript'
  | 'meeting_url'
  | 'add_docx'
  | 'asdd_docx'
  | 'test_xlsx'
  | 'briefing'
  | 'bundle_zip';

export type OutputFormat = 'docx' | 'xlsx' | 'bundle';

export interface ArtifactRef {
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

export interface StageOutput {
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
  label: string;
  requiresApproval: boolean;
  outputFormat: OutputFormat;
  promptRef?: { module: string; version: string };
  run(input: StageInput, ctx: StageContext): AsyncIterable<StageProgressEvent>;
}
