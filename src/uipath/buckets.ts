import { Buckets } from '@uipath/uipath-typescript/buckets';
import { loadConfig } from '../config';
import type { StageKind } from '../stages/types';
import { getAuthToken, getBaseUrl, getOrgTenantPath, getSdk } from './client';

export interface BucketContext {
  bucketId: number;
  folderId: number;
}

export function defaultBucketContext(): BucketContext {
  const cfg = loadConfig();
  return { bucketId: cfg.bucketId, folderId: cfg.folderId };
}

let bucketsPromise: Promise<Buckets> | null = null;

async function getBuckets(): Promise<Buckets> {
  if (!bucketsPromise) {
    bucketsPromise = (async () => new Buckets(await getSdk()))();
  }
  return bucketsPromise;
}

// Path segments arriving here can be LLM- or user-derived (artifact filenames,
// project IDs from URL params). We only block what would actually escape the
// intended bucket prefix — path separators, traversal, and control chars.
// Real filenames legitimately contain spaces, parens, ampersands, etc., so
// don't reject those.
function assertSafeSegment(segment: string, kind: string): void {
  if (!segment) throw new Error(`Empty ${kind} path segment`);
  if (
    segment.includes('..') ||
    segment.includes('/') ||
    segment.includes('\\') ||
    /[\x00-\x1F\x7F]/.test(segment)
  ) {
    throw new Error(`Unsafe ${kind} path segment: ${segment}`);
  }
}

type StageBucketKind = StageKind | 'add' | 'asdd';

function stageBucketSegment(kind: StageBucketKind): string {
  if (kind === 'pdd') return 'add';
  if (kind === 'sdd') return 'asdd';
  return kind;
}

function legacyStageBucketSegment(kind: StageBucketKind): string | null {
  if (kind === 'pdd' || kind === 'add') return 'pdd';
  if (kind === 'sdd' || kind === 'asdd') return 'sdd';
  return null;
}

export function rawArtifactPath(projectId: string, artifactId: string, filename: string): string {
  assertSafeSegment(projectId, 'projectId');
  assertSafeSegment(artifactId, 'artifactId');
  assertSafeSegment(filename, 'filename');
  return `projects/${projectId}/raw/${artifactId}/${filename}`;
}

export function stageOutputPath(projectId: string, kind: StageBucketKind, filename: string): string {
  assertSafeSegment(projectId, 'projectId');
  assertSafeSegment(filename, 'filename');
  return `projects/${projectId}/stages/${stageBucketSegment(kind)}/output/${filename}`;
}

export function codeGenBundlePath(projectId: string, filename: string): string {
  assertSafeSegment(projectId, 'projectId');
  assertSafeSegment(filename, 'filename');
  return `projects/${projectId}/stages/code_gen/bundle/${filename}`;
}

/**
 * Bucket path for COE-uploaded templates. The folder layout is:
 *   /templates/{templateId}/template.docx     ← original Word/Excel binary
 *   /templates/{templateId}/definition.json   ← TemplateDefinition JSON
 *
 * Both files share the same templateId so downloads + invalidation key on
 * the same identifier as the entity row's Id. Leading slash matches the
 * imageBucketPath convention — the SDK's listing/getReadUri requires it.
 */
export function templatePath(templateId: string, filename: string): string {
  assertSafeSegment(templateId, 'templateId');
  assertSafeSegment(filename, 'filename');
  return `/templates/${templateId}/${filename}`;
}

export async function uploadArtifact(
  ctx: BucketContext,
  path: string,
  content: Blob | File | Uint8Array<ArrayBuffer>,
): Promise<void> {
  const buckets = await getBuckets();
  const result = await buckets.uploadFile({
    bucketId: ctx.bucketId,
    folderId: ctx.folderId,
    path,
    content,
  });
  if (!result.success) {
    throw new Error(`Bucket upload failed (status ${result.statusCode}) for ${path}`);
  }
}

export async function getDownloadUrl(
  ctx: BucketContext,
  path: string,
  expiryInMinutes = 10,
): Promise<string> {
  const buckets = await getBuckets();
  const uri = await buckets.getReadUri({
    bucketId: ctx.bucketId,
    folderId: ctx.folderId,
    path,
    expiryInMinutes,
  });
  return uri.uri;
}

export async function downloadArtifact(ctx: BucketContext, path: string): Promise<Blob> {
  const url = await getDownloadUrl(ctx, path);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download ${path}: ${res.status}`);
  }
  return await res.blob();
}

export async function uploadText(
  ctx: BucketContext,
  path: string,
  text: string,
  mimeType = 'text/plain',
): Promise<void> {
  const blob = new Blob([text], { type: mimeType });
  await uploadArtifact(ctx, path, blob);
}

export async function downloadText(ctx: BucketContext, path: string): Promise<string> {
  const blob = await downloadArtifact(ctx, path);
  return await blob.text();
}

export function stageContentMdPath(projectId: string, kind: StageBucketKind): string {
  return `projects/${projectId}/stages/${stageBucketSegment(kind)}/output/content.md`;
}

export function stageContentJsonPath(projectId: string, kind: StageBucketKind): string {
  return `projects/${projectId}/stages/${stageBucketSegment(kind)}/output/content.json`;
}

export function legacyStageContentMdPath(projectId: string, kind: StageBucketKind): string | null {
  const legacy = legacyStageBucketSegment(kind);
  if (!legacy || legacy === stageBucketSegment(kind)) return null;
  return `projects/${projectId}/stages/${legacy}/output/content.md`;
}

// Reconstructs the bucket path for an image from its filename. Note the
// leading slash — the SDK lists files with the `/projects/...` prefix, and
// `getReadUri` (used to mint the signed download URL) is strict about
// matching that exact form. Without the leading `/` the lookup 404s even
// though upload happily accepts either form.
// Filenames follow the pattern screenshot-{NN}.ext created in stages/add.ts.
export function imageBucketPath(projectId: string, filename: string): string {
  assertSafeSegment(projectId, 'projectId');
  assertSafeSegment(filename, 'filename');
  const m = /^screenshot-(\d+)/.exec(filename);
  if (!m) return `/projects/${projectId}/raw/${filename}`;
  const n = parseInt(m[1], 10);
  return `/projects/${projectId}/raw/image-${n}/${filename}`;
}

export async function listProjectImages(
  ctx: BucketContext,
  projectId: string,
): Promise<string[]> {
  const buckets = await getBuckets();
  const prefix = `projects/${projectId}/raw`;
  const result = await buckets.getFileMetaData(ctx.bucketId, ctx.folderId, { prefix });
  return result.items
    .filter((item) => /\.(png|jpg|jpeg|gif|webp|bmp|svg)$/i.test(item.path))
    .map((item) => item.path.split('/').pop()!)
    .filter(Boolean);
}

// Lists every file under projects/{projectId}/. Returns the full bucket
// paths (the form the SDK uses, with the leading slash) so callers can
// pass them straight to deleteBucketFile.
export async function listProjectFiles(
  ctx: BucketContext,
  projectId: string,
): Promise<string[]> {
  assertSafeSegment(projectId, 'projectId');
  const buckets = await getBuckets();
  const normalizedPrefix = `projects/${projectId}/`;
  const prefixes = [`/${normalizedPrefix}`, normalizedPrefix];
  const paths = new Set<string>();

  const results = await Promise.allSettled(
    prefixes.map((prefix) => buckets.getFileMetaData(ctx.bucketId, ctx.folderId, { prefix })),
  );
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const item of result.value.items ?? []) {
      if (item.path?.replace(/^\/+/, '').startsWith(normalizedPrefix)) {
        paths.add(item.path);
      }
    }
  }

  // Some Orchestrator tenants are picky about prefix shape. If both targeted
  // lookups come back empty, fall back to a full metadata scan and filter
  // client-side so delete does not orphan project files.
  if (paths.size === 0) {
    const allFiles = await buckets.getFileMetaData(ctx.bucketId, ctx.folderId);
    for (const item of allFiles.items ?? []) {
      if (item.path?.replace(/^\/+/, '').startsWith(normalizedPrefix)) {
        paths.add(item.path);
      }
    }
  }

  return [...paths];
}

// The SDK's Buckets class doesn't expose a `deleteFile` method (only get /
// upload / list / getReadUri), so we hit the Orchestrator OData endpoint
// directly using the SDK's auth token. This is the same DeleteFile action
// the Studio bucket activities use under the hood.
export async function deleteBucketFile(
  ctx: BucketContext,
  path: string,
): Promise<void> {
  const trimmed = path.replace(/^\/+/, '');
  const [token, baseUrl, orgTenant] = await Promise.all([
    getAuthToken(),
    getBaseUrl(),
    getOrgTenantPath(),
  ]);
  const candidates = path.startsWith('/') ? [path, trimmed] : [path, `/${trimmed}`];
  let lastError: string | null = null;
  let sawNotFound = false;

  for (const candidate of [...new Set(candidates)]) {
    const url =
      `${baseUrl}/${orgTenant}/orchestrator_/odata/Buckets(${ctx.bucketId})` +
      `/UiPath.Server.Configuration.OData.DeleteFile?path=${encodeURIComponent(candidate)}`;
    const res = await fetch(url, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-UIPATH-OrganizationUnitId': String(ctx.folderId),
      },
    });
    if (res.ok) return;
    if (res.status === 404) {
      sawNotFound = true;
      continue;
    }
    const body = await res.text().catch(() => '');
    lastError = `DeleteFile ${res.status} ${res.statusText} for ${candidate}: ${body.slice(0, 200)}`;
  }

  // Treat "not found in either path shape" as success: the desired post-
  // condition is that the blob no longer exists.
  if (sawNotFound && !lastError) return;
  throw new Error(lastError ?? `DeleteFile failed for ${trimmed}`);
}

// Removes every blob under projects/{projectId}/. Concurrency-capped so we
// don't fan out 500 deletes in parallel for image-heavy stages.
export async function deleteProjectFiles(
  ctx: BucketContext,
  projectId: string,
): Promise<{ deleted: number; failed: number }> {
  assertSafeSegment(projectId, 'projectId');
  const paths = await listProjectFiles(ctx, projectId);
  if (paths.length === 0) return { deleted: 0, failed: 0 };
  const limit = 6;
  let cursor = 0;
  let deleted = 0;
  let failed = 0;
  async function pump() {
    while (cursor < paths.length) {
      const i = cursor++;
      try {
        await deleteBucketFile(ctx, paths[i]);
        deleted++;
      } catch (err) {
        failed++;
        console.warn('[deleteProjectFiles] failed for', paths[i], err);
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, paths.length) }, () => pump()),
  );
  return { deleted, failed };
}
