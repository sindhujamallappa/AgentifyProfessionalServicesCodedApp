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
  template: string;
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

/**
 * Custom template uploaded by COE. One row per uploaded template; only one
 * per `kind` may have isActive=true at a time (enforced at write-time, not
 * at the schema level — Data Fabric has no partial-uniqueness constraint).
 */
export interface TemplateRecord {
  Id: string;
  name: string;
  kind: 'add' | 'asdd' | 'test_cases';
  /** Soft-delete flag — mirrors Project.status. */
  status: 'active' | 'archived';
  /** True for the one template currently bound to its kind app-wide. */
  isActive: boolean;
  /** Bucket path of the original .docx / .xlsx binary. */
  bucketTemplatePath: string;
  /** Bucket path of the JSON TemplateDefinition (sibling of the binary). */
  bucketDefinitionPath: string;
  /** Telemetry tag — written to LLMRun.promptVersion. */
  promptVersion: string;
  createdAt: string;
  updatedAt: string;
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

// Hard-delete by id. Used by deleteJob's full purge path. Like updateOne,
// the SDK doesn't throw on per-record failure — we surface it.
const DELETE_RECORD_CHUNK_SIZE = 50;

async function deleteByIds(entityId: string, rowIds: string[]): Promise<void> {
  const uniqueIds = [...new Set(rowIds)].filter(Boolean);
  if (uniqueIds.length === 0) return;
  const entities = await getEntities();
  for (let i = 0; i < uniqueIds.length; i += DELETE_RECORD_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + DELETE_RECORD_CHUNK_SIZE);
    const res = await entities.deleteRecordsById(entityId, chunk);
    const fail = res.failureRecords?.[0];
    if (fail) {
      const detail = typeof fail === 'object' ? JSON.stringify(fail) : String(fail);
      throw new Error(`Delete from ${entityId} failed: ${detail}`);
    }
  }
}

async function listAll<T extends EntityRecord>(entityId: string): Promise<T[]> {
  const entities = await getEntities();
  const res = await entities.getAllRecords(entityId);
  return (res.items ?? []) as T[];
}

function eq(fieldName: string, value: string | number): EntityQueryFilter {
  return { fieldName, operator: QueryFilterOperator.Equals, value: String(value) };
}

function inList(fieldName: string, values: string[]): EntityQueryFilter {
  return { fieldName, operator: QueryFilterOperator.In, valueList: values };
}

const IN_FILTER_CHUNK_SIZE = 75;

async function queryByInChunks<T extends EntityRecord>(
  entityId: string,
  fieldName: string,
  values: string[],
): Promise<T[]> {
  const uniqueValues = [...new Set(values)].filter(Boolean);
  if (uniqueValues.length === 0) return [];

  const chunks: string[][] = [];
  for (let i = 0; i < uniqueValues.length; i += IN_FILTER_CHUNK_SIZE) {
    chunks.push(uniqueValues.slice(i, i + IN_FILTER_CHUNK_SIZE));
  }

  const rows = await Promise.all(
    chunks.map((chunk) => queryBy<T>(entityId, [inList(fieldName, chunk)])),
  );
  return rows.flat();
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
      // Server-side filter: archived projects (legacy soft-delete state)
      // are excluded at query time. New deletes are hard (see
      // dataAdapter.deleteJob) but old archived rows may still exist.
      listActive: () => queryBy<ProjectRecord>(ids.project, [eq('status', 'active')]),
      delete: (id: string) => deleteByIds(ids.project, [id]),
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
      forProjects: (projectIds: string[]) =>
        queryByInChunks<StageRecord>(ids.stage, 'projectId', projectIds),
      list: () => listAll<StageRecord>(ids.stage),
      deleteMany: (rowIds: string[]) => deleteByIds(ids.stage, rowIds),
    },
    artifacts: {
      insert: (row: Omit<ArtifactRecord, 'Id'>) => insertOne<ArtifactRecord>(ids.artifact, row),
      forProject: (projectId: string) =>
        queryBy<ArtifactRecord>(ids.artifact, [eq('projectId', projectId)]),
      forStage: (stageId: string) =>
        queryBy<ArtifactRecord>(ids.artifact, [eq('stageId', stageId)]),
      deleteMany: (rowIds: string[]) => deleteByIds(ids.artifact, rowIds),
    },
    approvals: {
      insert: (row: Omit<ApprovalRecord, 'Id'>) => insertOne<ApprovalRecord>(ids.approval, row),
      update: (patch: Partial<ApprovalRecord> & { Id: string }) => updateOne(ids.approval, patch),
      forStage: (stageId: string) =>
        queryBy<ApprovalRecord>(ids.approval, [eq('stageId', stageId)]),
      deleteMany: (rowIds: string[]) => deleteByIds(ids.approval, rowIds),
    },
    llmRuns: {
      insert: (row: Omit<LLMRunRecord, 'Id'>) => insertOne<LLMRunRecord>(ids.llmRun, row),
      forStage: (stageId: string) =>
        queryBy<LLMRunRecord>(ids.llmRun, [eq('stageId', stageId)]),
      deleteMany: (rowIds: string[]) => deleteByIds(ids.llmRun, rowIds),
    },
    templates: {
      insert: (row: Omit<TemplateRecord, 'Id'>) =>
        insertOne<TemplateRecord>(ids.template, row),
      update: (patch: Partial<TemplateRecord> & { Id: string }) =>
        updateOne(ids.template, patch),
      byId: async (id: string): Promise<TemplateRecord | undefined> => {
        const rows = await queryBy<TemplateRecord>(ids.template, [eq('Id', id)]);
        return rows[0];
      },
      /** All non-archived templates — list view for the Templates page. */
      listAvailable: () =>
        queryBy<TemplateRecord>(ids.template, [eq('status', 'active')]),
      /** All non-archived templates of one kind — per-tab list view. */
      listAvailableByKind: (kind: TemplateRecord['kind']) =>
        queryBy<TemplateRecord>(ids.template, [
          eq('status', 'active'),
          eq('kind', kind),
        ]),
      /** Currently bound template for one kind. Should be exactly 0 or 1 row;
       *  if more than one matches, callers pick the most-recently updated. */
      activeForKind: async (kind: TemplateRecord['kind']) => {
        const rows = await queryBy<TemplateRecord>(ids.template, [
          eq('status', 'active'),
          eq('kind', kind),
          eq('isActive', 'true'),
        ]);
        if (rows.length <= 1) return rows[0];
        // Defensive: shouldn't happen if callers go through setActive(),
        // but if it does, return the freshest and let setActive() sort it.
        return rows.sort((a, b) =>
          (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
        )[0];
      },
      delete: (id: string) => deleteByIds(ids.template, [id]),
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
