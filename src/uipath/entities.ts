import { Entities, QueryFilterOperator } from '@uipath/uipath-typescript/entities';
import type { EntityQueryFilter, EntityRecord } from '@uipath/uipath-typescript/entities';
import { loadConfig } from '../config';
import type { ArtifactKind, StageKind, StageStatus } from '../stages/types';
import { getSdk } from './client';

export interface EntityIds {
  project: string;
  stage: string;
  artifact: string;
  approval: string;
  llmRun: string;
}

export interface ProjectRecord {
  Id: string;
  name: string;
  ownerEmail: string;
  status: 'active' | 'archived';
  currentStageKind: StageKind;
  createdAt: string;
}

export interface StageRecord {
  Id: string;
  projectId: string;
  kind: StageKind;
  status: StageStatus;
  sequence: number;
  outputBucketPath?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface ArtifactRecord {
  Id: string;
  projectId: string;
  stageId?: string;
  kind: ArtifactKind;
  bucketPath: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ApprovalRecord {
  Id: string;
  stageId: string;
  taskId: number;
  decision: 'approved' | 'rejected' | 'pending';
  reviewerEmail?: string;
  comments?: string;
  decidedAt?: string;
}

export interface LLMRunRecord {
  Id: string;
  stageId: string;
  model: string;
  promptVersion: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  status: 'success' | 'error';
  errorMessage?: string;
}

let entitiesPromise: Promise<Entities> | null = null;

async function getEntities(): Promise<Entities> {
  if (!entitiesPromise) {
    entitiesPromise = (async () => new Entities(await getSdk()))();
  }
  return entitiesPromise;
}

async function insertOne<T extends EntityRecord>(
  entityId: string,
  row: Omit<T, 'Id'>,
): Promise<T> {
  const entities = await getEntities();
  const res = await entities.insertRecordsById(entityId, [row as Record<string, any>]);
  const inserted = res.successRecords?.[0] as EntityRecord | undefined;
  if (!inserted || typeof inserted.Id !== 'string') {
    const fail = res.failureRecords?.[0];
    throw new Error(
      `Insert into ${entityId} returned no record${fail ? `: ${JSON.stringify(fail)}` : ''}`,
    );
  }
  return inserted as T;
}

async function updateOne<T extends EntityRecord>(
  entityId: string,
  patch: Partial<T> & { Id: string },
): Promise<void> {
  const entities = await getEntities();
  const res = await entities.updateRecordsById(entityId, [patch as EntityRecord]);
  // updateRecordsById returns {successRecords, failureRecords} and does NOT
  // throw on per-record failure. Surface it or callers silently succeed.
  const fail = res.failureRecords?.[0];
  if (fail) {
    const detail = typeof fail === 'object' ? JSON.stringify(fail) : String(fail);
    throw new Error(`Update into ${entityId} failed: ${detail}`);
  }
  if ((res.successRecords?.length ?? 0) === 0) {
    throw new Error(`Update into ${entityId} returned no success records`);
  }
}

async function queryBy<T extends EntityRecord>(
  entityId: string,
  filters: EntityQueryFilter[],
): Promise<T[]> {
  const entities = await getEntities();
  const res = await entities.queryRecordsById(entityId, {
    filterGroup: { queryFilters: filters },
  });
  return (res.items ?? []) as T[];
}

async function listAll<T extends EntityRecord>(entityId: string): Promise<T[]> {
  const entities = await getEntities();
  const res = await entities.getAllRecords(entityId);
  return (res.items ?? []) as T[];
}

function eq(fieldName: string, value: string | number): EntityQueryFilter {
  return { fieldName, operator: QueryFilterOperator.Equals, value: String(value) };
}

export function makeEntityRepo(ids: EntityIds) {
  return {
    projects: {
      insert: (row: Omit<ProjectRecord, 'Id'>) => insertOne<ProjectRecord>(ids.project, row),
      update: (patch: Partial<ProjectRecord> & { Id: string }) => updateOne(ids.project, patch),
      byId: async (id: string): Promise<ProjectRecord | undefined> => {
        const rows = await queryBy<ProjectRecord>(ids.project, [eq('Id', id)]);
        return rows[0];
      },
      list: () => listAll<ProjectRecord>(ids.project),
      // Server-side filter: archived projects (the soft-delete state set by
      // deleteJob) are excluded at query time so the listJobs payload doesn't
      // pull them down only to discard them client-side.
      listActive: () => queryBy<ProjectRecord>(ids.project, [eq('status', 'active')]),
    },
    stages: {
      insert: (row: Omit<StageRecord, 'Id'>) => insertOne<StageRecord>(ids.stage, row),
      update: (patch: Partial<StageRecord> & { Id: string }) => updateOne(ids.stage, patch),
      byId: async (id: string): Promise<StageRecord | undefined> => {
        const rows = await queryBy<StageRecord>(ids.stage, [eq('Id', id)]);
        return rows[0];
      },
      forProject: (projectId: string) =>
        queryBy<StageRecord>(ids.stage, [eq('projectId', projectId)]),
      list: () => listAll<StageRecord>(ids.stage),
    },
    artifacts: {
      insert: (row: Omit<ArtifactRecord, 'Id'>) => insertOne<ArtifactRecord>(ids.artifact, row),
      forProject: (projectId: string) =>
        queryBy<ArtifactRecord>(ids.artifact, [eq('projectId', projectId)]),
      forStage: (stageId: string) =>
        queryBy<ArtifactRecord>(ids.artifact, [eq('stageId', stageId)]),
    },
    approvals: {
      insert: (row: Omit<ApprovalRecord, 'Id'>) => insertOne<ApprovalRecord>(ids.approval, row),
      update: (patch: Partial<ApprovalRecord> & { Id: string }) => updateOne(ids.approval, patch),
      forStage: (stageId: string) =>
        queryBy<ApprovalRecord>(ids.approval, [eq('stageId', stageId)]),
    },
    llmRuns: {
      insert: (row: Omit<LLMRunRecord, 'Id'>) => insertOne<LLMRunRecord>(ids.llmRun, row),
      forStage: (stageId: string) =>
        queryBy<LLMRunRecord>(ids.llmRun, [eq('stageId', stageId)]),
    },
  };
}

export type EntityRepo = ReturnType<typeof makeEntityRepo>;

let defaultRepo: EntityRepo | null = null;

export function getEntityRepo(): EntityRepo {
  if (!defaultRepo) {
    defaultRepo = makeEntityRepo(loadConfig().entityIds);
  }
  return defaultRepo;
}
