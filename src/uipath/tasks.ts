import { Tasks, TaskType, TaskPriority } from '@uipath/uipath-typescript/tasks';
import { loadConfig } from '../config';
import type { StageKind } from '../stages/types';
import { getSdk } from './client';

export interface AppTaskContext {
  folderId: number;
}

export function defaultAppTaskContext(): AppTaskContext {
  return { folderId: loadConfig().folderId };
}

export interface CreateApprovalTaskInput {
  projectId: string;
  projectName: string;
  stageId: string;
  stageKind: StageKind;
  stageLabel: string;
  artifactBucketPath: string;
  reviewerNameOrEmail?: string;
  priority?: TaskPriority;
}

export interface CompleteApprovalTaskInput {
  taskId: number;
  decision: 'approved' | 'rejected';
  comments?: string;
  reviewerEmail?: string;
}

export interface ApprovalTaskCreated {
  taskId: number;
  taskKey?: string;
}

let tasksPromise: Promise<Tasks> | null = null;

async function getTasks(): Promise<Tasks> {
  if (!tasksPromise) {
    tasksPromise = (async () => new Tasks(await getSdk()))();
  }
  return tasksPromise;
}

export async function createApprovalTask(
  ctx: AppTaskContext,
  input: CreateApprovalTaskInput,
): Promise<ApprovalTaskCreated> {
  const tasks = await getTasks();
  const created = await tasks.create(
    {
      title: `Review ${input.stageLabel} — ${input.projectName}`,
      priority: input.priority ?? TaskPriority.Medium,
      data: {
        projectId: input.projectId,
        stageId: input.stageId,
        stageKind: input.stageKind,
        artifactBucketPath: input.artifactBucketPath,
        deepLink: `/projects/${input.projectId}/review/${input.stageKind}`,
      },
    },
    ctx.folderId,
  );

  const taskId = (created as { id?: number }).id;
  if (typeof taskId !== 'number') {
    throw new Error('Task creation response missing id');
  }

  if (input.reviewerNameOrEmail) {
    await tasks.assign({ taskId, userNameOrEmail: input.reviewerNameOrEmail });
  }

  const result: ApprovalTaskCreated = { taskId };
  const taskKey = (created as { key?: string }).key;
  if (taskKey) result.taskKey = taskKey;
  return result;
}

export async function completeApprovalTask(
  ctx: AppTaskContext,
  input: CompleteApprovalTaskInput,
): Promise<void> {
  const tasks = await getTasks();
  await tasks.complete(
    {
      type: TaskType.App,
      taskId: input.taskId,
      action: input.decision,
      data: {
        decision: input.decision,
        ...(input.comments ? { comments: input.comments } : {}),
        ...(input.reviewerEmail ? { reviewerEmail: input.reviewerEmail } : {}),
        decidedAt: new Date().toISOString(),
      },
    },
    ctx.folderId,
  );
}
