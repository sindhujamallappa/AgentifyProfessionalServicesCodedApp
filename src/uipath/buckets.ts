import { Buckets } from '@uipath/uipath-typescript/buckets';
import { loadConfig } from '../config';
import type { StageKind } from '../stages/types';
import { getSdk } from './client';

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

export function rawArtifactPath(projectId: string, artifactId: string, filename: string): string {
  assertSafeSegment(projectId, 'projectId');
  assertSafeSegment(artifactId, 'artifactId');
  assertSafeSegment(filename, 'filename');
  return `projects/${projectId}/raw/${artifactId}/${filename}`;
}

export function stageOutputPath(projectId: string, kind: StageKind, filename: string): string {
  assertSafeSegment(projectId, 'projectId');
  assertSafeSegment(filename, 'filename');
  return `projects/${projectId}/stages/${kind}/output/${filename}`;
}

export function codeGenBundlePath(projectId: string, filename: string): string {
  assertSafeSegment(projectId, 'projectId');
  assertSafeSegment(filename, 'filename');
  return `projects/${projectId}/stages/code_gen/bundle/${filename}`;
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

export function stageContentMdPath(projectId: string, kind: StageKind): string {
  return `projects/${projectId}/stages/${kind}/output/content.md`;
}

export function stageContentJsonPath(projectId: string, kind: StageKind): string {
  return `projects/${projectId}/stages/${kind}/output/content.json`;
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
