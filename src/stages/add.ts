import {
  buildSystemPromptFromDefinition,
  buildUserPromptFromSource,
  enumerateDynamicBlocks,
  type DynamicBlockHandle,
  type ImageRef,
} from '../prompts/builder';
import type { LlmCompletionResult } from '../uipath/llmGateway';
import { chatComplete } from '../uipath/llmGateway';
import {
  downloadArtifact,
  stageContentJsonPath,
  stageContentMdPath,
  uploadText,
} from '../uipath/buckets';
import { loadActiveTemplate } from '../uipath/dataAdapter';
import { getEntityRepo } from '../uipath/entities';
import { extractSource } from '../export/sourceExtract';
import { safeParseJson } from '../uipath/jsonParsing';
import { uploadArtifact } from '../uipath/buckets';
import { rawArtifactPath } from '../uipath/buckets';
import { sanitizeMermaidMarkdown } from '../shared/mermaid';
import { guardDynamicTableMarkdown } from '../templates/dynamicTableGuard';
import type { StageDefinition, StageInput, StageContext, StageProgressEvent } from './types';

const MAX_SOURCE_CHARS = 60_000;
const MAX_PROMPT_CHARS = MAX_SOURCE_CHARS;

export const addStageDefinition: StageDefinition = {
  kind: 'add',
  label: 'ADD',
  requiresApproval: true,
  outputFormat: 'docx',
  // Filled in lazily from the active template's promptVersion. The static
  // value here is a fallback only used if telemetry inspects this before the
  // first run loads a definition (rare).
  promptRef: { module: 'add', version: 'template-driven' },
  async *run(input: StageInput, ctx: StageContext): AsyncIterable<StageProgressEvent> {
    const repo = getEntityRepo();
    yield { type: 'section_started', name: 'source', index: 0, total: 2 };

    const { text: sourceExcerpt, images } = await loadSourceExcerptAndImages(input, ctx);

    yield { type: 'section_completed', name: 'source', index: 0, total: 2 };
    yield { type: 'section_started', name: 'llm', index: 1, total: 2 };

    // Load the active ADD template definition. The empty-state UI gate on the
    // home page should prevent reaching this point without a template, but
    // we surface a clear error if it slips through anyway.
    const active = await loadActiveTemplate('add');
    if (!active) {
      throw new Error(
        'No active ADD template configured. Ask an admin to upload + activate one in Templates.',
      );
    }
    const definition = active.definition;
    const promptVersion = definition.promptVersion;

    const project = await repo.projects.byId(input.projectId);
    const userPrompt = buildUserPromptFromSource({
      sourceExcerpt,
      maxSourceChars: MAX_PROMPT_CHARS,
    });

    // ── Chunked generation ─────────────────────────────────────────────
    // The UiPath Gateway's upstream HttpClient.Timeout is ~290s, and Claude
    // output caps around ~8k tokens before the gateway cuts the read. A
    // single call for all dynamic blocks routinely truncates mid-JSON, which
    // is why exports were missing content. Split the dynamic blocks into
    // two halves, run each as its own call, then merge the resulting JSON.
    const dynamicBlocks = enumerateDynamicBlocks(definition);
    const allKeys = dynamicBlocks.map((h) => h.block.outputKey);
    const keystrokeBlock = findKeystrokeBlock(dynamicBlocks);
    if (allKeys.length === 0) {
      throw new Error(
        `Active ADD template "${definition.name}" has no dynamic blocks. ` +
          'Mark at least one block as Dynamic before activating it.',
      );
    }
    const chunks =
      allKeys.length === 1
        ? [{ outputKeys: allKeys, label: 'all blocks (1 block)' }]
        : (() => {
            const splitAt = Math.ceil(allKeys.length / 2);
            return [
              {
                outputKeys: allKeys.slice(0, splitAt),
                label: `first half (blocks 1-${splitAt})`,
              },
              {
                outputKeys: allKeys.slice(splitAt),
                label: `second half (blocks ${splitAt + 1}-${allKeys.length})`,
              },
            ];
          })();

    // Fire both chunk LLM calls in parallel — they're independent requests
    // and the wall-clock cost is now max(latencies) instead of the sum.
    // Each chunk's llmRuns row is inserted inline as soon as that chunk's
    // completion resolves, so persistence isn't gated on the slower chunk.
    const completions: LlmCompletionResult[] = await Promise.all(
      chunks.map(async (chunk, i) => {
        const systemPrompt = buildSystemPromptFromDefinition(definition, {
          ...(project?.name ? { projectName: project.name } : {}),
          ...(images.length > 0 &&
          keystrokeBlock &&
          chunk.outputKeys.includes(keystrokeBlock.block.outputKey)
            ? {
                images,
                imageTarget: {
                  outputKey: keystrokeBlock.block.outputKey,
                  sectionHeading: keystrokeBlock.section.heading.text,
                },
              }
            : {}),
          blockSubset: { outputKeys: chunk.outputKeys },
          chunkLabel: chunk.label,
        });
        console.log(
          `[add] chunk ${i + 1}/${chunks.length} (${chunk.label}): systemLen=${systemPrompt.length}  userLen=${userPrompt.length}`,
        );

        const completion = await chatComplete(
          {
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            temperature: 0.3,
            folderId: ctx.folderId,
            ...(ctx.model ? { model: ctx.model } : {}),
          },
          {
            attempts: 3,
            baseBackoffMs: 2_000,
            onRetry: ({ attempt, total, reason }) =>
              console.warn(`[add] chunk ${i + 1} retry ${attempt}/${total}: ${reason}`),
          },
        );

        await repo.llmRuns.insert({
          stageId: input.stageId,
          model: completion.model,
          promptVersion: `${promptVersion}-chunk${i + 1}`,
          inputTokens: completion.usage.inputTokens,
          outputTokens: completion.usage.outputTokens,
          latencyMs: completion.latencyMs,
          status: 'success',
        });

        return completion;
      }),
    );

    // Merge in deterministic chunk order (chunk 0, then chunk 1) so the
    // "earlier chunk's real value beats later chunk's placeholder" rule
    // holds regardless of which chunk's network call resolved first.
    // Promise.all preserves array order, so completions[i] always pairs
    // with chunks[i].
    const merged: Record<string, string> = {};
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      const completion = completions[i]!;
      const chunkKeys = chunk.outputKeys;
      const chunkJson = safeParseJson(completion.text, {
        keys: chunkKeys,
        fallbackFirstKey: chunkKeys[0] ?? 'unknown',
      });
      for (const [k, v] of Object.entries(chunkJson)) {
        const trimmed = (v ?? '').trim();
        if (!trimmed || trimmed === 'To be completed by SME.') {
          if (!(k in merged)) merged[k] = v ?? '';
          continue;
        }
        merged[k] = v;
      }
    }

    // Backfill any output keys neither chunk produced so the editor always
    // has the full block list (per the definition).
    const sections: Record<string, string> = {};
    for (const key of allKeys) {
      sections[key] = merged[key] ?? '';
    }
    sanitizeGeneratedDiagramBlocks(sections, dynamicBlocks);
    const guardedTables = guardGeneratedDynamicTables(sections, dynamicBlocks);
    if (guardedTables > 0) {
      console.log(`[add] table guard normalized ${guardedTables} dynamic table(s)`);
    }

    // Screenshots belong only to the Keystroke Steps block. The LLM sees
    // image URLs only for that block's chunk, and this final pass enforces
    // the same contract before review/export.
    if (images.length > 0) {
      const attached = attachImagesToKeystrokesOnly(
        sections,
        images,
        keystrokeBlock?.block.outputKey,
      );
      console.log(
        `[add] image binding: ${attached}/${images.length} images attached to ${keystrokeBlock?.block.outputKey ?? 'no keystroke block'}`,
      );
    }

    const filledKeys = Object.values(sections).filter((v) => v.trim().length > 0).length;
    const contentMd = stitchSectionsMarkdownDynamic(sections, definition);
    const contentJsonStr = JSON.stringify(sections);
    const totalIn = completions.reduce((n, c) => n + c.usage.inputTokens, 0);
    const totalOut = completions.reduce((n, c) => n + c.usage.outputTokens, 0);
    const totalMs = completions.reduce((n, c) => n + c.latencyMs, 0);
    console.log(
      `[add] merged: filledKeys=${filledKeys}/${allKeys.length}  mdLen=${contentMd.length}  jsonLen=${contentJsonStr.length}  chunks=${completions.length}  tokens=in${totalIn}/out${totalOut}  ${totalMs}ms`,
    );

    // Data Fabric MULTILINE_TEXT fields are capped at 10,000 chars. Park the
    // full JSON + markdown in the Storage Bucket and keep only a lightweight
    // reference (+ a head preview) on the Stage row.
    const mdPath = stageContentMdPath(input.projectId, 'add');
    const jsonPath = stageContentJsonPath(input.projectId, 'add');
    await uploadText(
      { bucketId: ctx.bucketId, folderId: ctx.folderId },
      mdPath,
      contentMd,
      'text/markdown',
    );
    await uploadText(
      { bucketId: ctx.bucketId, folderId: ctx.folderId },
      jsonPath,
      contentJsonStr,
      'application/json',
    );

    const preview = contentMd.slice(0, 9_500);

    await repo.stages.update({
      Id: input.stageId,
      status: 'awaiting_approval',
      outputBucketPath: jsonPath,
      ...({
        contentMd: preview,
      } as Partial<Record<string, unknown>>),
    } as { Id: string });
    console.log(`[add] stage update persisted; json=${jsonPath} md=${mdPath}`);

    yield { type: 'section_completed', name: 'llm', index: 1, total: 2 };
    yield {
      type: 'done',
      output: {
        artifact: {
          id: input.stageId,
          kind: 'add_docx',
          bucketPath: jsonPath,
          mimeType: 'application/json',
        },
        summary: `Generated ${filledKeys}/${allKeys.length} ADD sections.`,
      },
    };
  },
};

async function loadSourceExcerptAndImages(
  input: StageInput,
  ctx: StageContext,
): Promise<{ text: string; images: ImageRef[] }> {
  const artifact = input.artifacts[0];
  if (!artifact) {
    return { text: '[No source artifact attached to project.]', images: [] };
  }
  try {
    const blob = await downloadArtifact(
      { bucketId: ctx.bucketId, folderId: ctx.folderId },
      artifact.bucketPath,
    );
    const filename = artifact.bucketPath.split('/').pop() ?? 'source';
    const extracted = await extractSource(blob, filename, artifact.mimeType, {
      maxChars: MAX_SOURCE_CHARS,
    });
    console.log(
      `[add] source: extractor=${extracted.extractor}  chars=${extracted.text.length}  truncated=${extracted.truncated}  images=${extracted.images?.length ?? 0}`,
    );

    const images: ImageRef[] = [];
    for (const img of extracted.images ?? []) {
      const bucketPath = rawArtifactPath(
        input.projectId,
        `image-${img.index + 1}`,
        `screenshot-${String(img.index + 1).padStart(2, '0')}${extensionFor(img.mimeType)}`,
      );
      const imgBlob = new Blob([img.data.slice().buffer], { type: img.mimeType });
      try {
        await uploadArtifact(
          { bucketId: ctx.bucketId, folderId: ctx.folderId },
          bucketPath,
          imgBlob,
        );
        images.push({
          url: `image://${input.projectId}/${bucketPath.split('/').pop()}`,
          caption: img.caption,
        });
      } catch (err) {
        console.warn('[add] image upload failed:', err);
      }
    }
    return { text: extracted.text, images };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[add] source extraction failed:', err);
    return { text: `[Failed to extract source (${artifact.bucketPath}): ${msg}]`, images: [] };
  }
}

function extensionFor(mimeType: string): string {
  if (mimeType === 'image/png') return '.png';
  if (mimeType === 'image/jpeg') return '.jpg';
  if (mimeType === 'image/gif') return '.gif';
  if (mimeType === 'image/webp') return '.webp';
  if (mimeType === 'image/svg+xml') return '.svg';
  if (mimeType === 'image/bmp') return '.bmp';
  return '';
}

/**
 * Generic snapshot injector. Walks any markdown table in the keystrokes
 * section and appends `![N](url)` citations into the last non-empty cell
 * of each data row — one URL per row, in document order — for every
 * image the LLM didn't already cite.
 *
 * Detection is schema-agnostic:
 *   - Header/separator rows are detected by the `---` separator row
 *     (chars limited to `|`, `-`, `:`, spaces). Everything above it is
 *     header, everything below is data.
 *   - The "target cell" for each row is the last non-empty cell — this
 *     matches the ADD contract (Description/Remarks is always the last
 *     column) without baking in any specific column name.
 *
 * No assumptions about the source document, table column count, or
 * image count — the function is idempotent and no-ops when there are
 * no data rows or no un-cited images.
 */
function injectSnapshotsIntoKeystrokes(tableMd: string, images: ImageRef[]): string {
  if (!tableMd || images.length === 0) return tableMd;
  const lines = tableMd.split(/\r?\n/);

  // Find the header row — a pipe-row whose cells include "snapshot" AND
  // whose next line is a markdown separator row. If there's no Snapshot
  // column we can't target cells safely, so bail out and let the generic
  // section-attacher place these images at section end instead.
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.includes('|') || !/snapshot/i.test(line)) continue;
    if (i + 1 < lines.length && isMdSeparatorRow(lines[i + 1]!)) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) return tableMd;

  const splitCells = (row: string): string[] => {
    let s = row.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|');
  };

  const headerCells = splitCells(lines[headerIdx]!).map((c) => c.trim().toLowerCase());
  const snapCol = headerCells.findIndex((c) => c === 'snapshot' || c === 'screenshot');
  if (snapCol === -1) return tableMd;

  // Collect URLs already present anywhere in the table.
  const urlRe = /image:\/\/[^\s|)<>"']+/g;
  const alreadyCited = new Set<string>();
  for (let i = headerIdx + 2; i < lines.length; i++) {
    const line = lines[i]!;
    if (!isMdTableRow(line)) break;
    for (const m of line.matchAll(urlRe)) alreadyCited.add(m[0]);
  }
  const pool = images.filter((img) => !alreadyCited.has(img.url));
  if (pool.length === 0) return tableMd;

  // Caption lookup for alt-text.
  const captionFor = new Map(images.map((i) => [i.url, i.caption] as const));

  let cursor = 0;
  for (let i = headerIdx + 2; i < lines.length && cursor < pool.length; i++) {
    const line = lines[i]!;
    if (!isMdTableRow(line)) break;
    const cells = splitCells(line);
    if (snapCol >= cells.length) continue;
    const existing = (cells[snapCol] ?? '').trim();
    if (existing.length > 0) continue; // already has content — skip

    const img = pool[cursor]!;
    cursor++;
    const alt = (captionFor.get(img.url) ?? 'Screenshot')
      .split('\n')[0]!
      .replace(/\]/g, '')
      .slice(0, 80);
    cells[snapCol] = ` ![${alt}](${img.url}) `;
    lines[i] = '|' + cells.join('|') + '|';
  }

  return lines.join('\n');
}

function isMdSeparatorRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return false;
  return /^[|\s:\-]+$/.test(trimmed) && trimmed.includes('---');
}

function isMdTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') && trimmed.endsWith('|');
}

function findKeystrokeBlock(blocks: DynamicBlockHandle[]): DynamicBlockHandle | undefined {
  let best: { handle: DynamicBlockHandle; score: number } | undefined;
  for (const handle of blocks) {
    const { block, section } = handle;
    const heading = section.heading.text.toLowerCase();
    const outputKey = block.outputKey.toLowerCase();
    const rules = (block.rules ?? '').toLowerCase();
    const columns =
      block.kind === 'dynamic_table'
        ? block.columns.map((c) => c.name.toLowerCase()).join(' ')
        : '';
    const haystack = `${heading} ${outputKey} ${rules} ${columns}`;

    let score = 0;
    if (/\bkeystrokes?\b/.test(haystack)) score += 6;
    if (/\bstep(?:s|-by-step)?\b/.test(haystack)) score += 3;
    if (/snapshot|screenshot/.test(haystack)) score += 5;
    if (/as-is process description|as is process description/.test(haystack)) score += 2;
    if (block.kind === 'dynamic_table') score += 1;

    if (score > (best?.score ?? 0)) best = { handle, score };
  }
  return best && best.score >= 5 ? best.handle : undefined;
}

function sanitizeGeneratedDiagramBlocks(
  content: Record<string, string>,
  blocks: DynamicBlockHandle[],
): void {
  for (const { block } of blocks) {
    if (block.kind !== 'dynamic_diagram') continue;
    const body = content[block.outputKey];
    if (!body) continue;
    content[block.outputKey] = sanitizeMermaidMarkdown(body);
  }
}

function guardGeneratedDynamicTables(
  content: Record<string, string>,
  blocks: DynamicBlockHandle[],
): number {
  let changed = 0;
  for (const { block } of blocks) {
    if (block.kind !== 'dynamic_table') continue;
    const current = content[block.outputKey];
    if (current === undefined) continue;
    const guarded = guardDynamicTableMarkdown(current, block);
    if (guarded.reason && !guarded.changed) {
      console.warn(`[add] table guard skipped ${block.outputKey}: ${guarded.reason}`);
    }
    if (!guarded.changed) continue;
    content[block.outputKey] = guarded.markdown;
    changed++;
  }
  return changed;
}

/**
 * Enforce screenshot placement in the Keystroke Steps block only. This keeps
 * custom templates with generic output keys (block_12, block_13, ...) from
 * falling back to legacy ADD section names.
 */
function attachImagesToKeystrokesOnly(
  content: Record<string, string>,
  images: ImageRef[],
  keystrokeKey: string | undefined,
): number {
  for (const key of Object.keys(content)) {
    if (key === keystrokeKey) continue;
    content[key] = stripImageReferences(content[key] ?? '');
  }

  if (!keystrokeKey || !(keystrokeKey in content)) return 0;

  let body = content[keystrokeKey] ?? '';
  body = injectSnapshotsIntoKeystrokes(body, images);

  const alreadyCited = new Set<string>(
    images.filter((img) => body.includes(img.url)).map((img) => img.url),
  );
  const parts: string[] = body.replace(/\s+$/, '') ? [body.replace(/\s+$/, '')] : [];
  for (const img of images) {
    if (alreadyCited.has(img.url)) continue;
    const alt = img.caption.replace(/\n/g, ' ').trim().slice(0, 120) || 'Screenshot';
    const safeAlt = alt.replace(/\]/g, '');
    parts.push(`\n![${safeAlt}](${img.url})`);
    alreadyCited.add(img.url);
  }

  content[keystrokeKey] = parts.join('\n').replace(/^\n+/, '');
  return alreadyCited.size;
}

function stripImageReferences(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*]\(image:\/\/[^)\s]+(?:\s+"[^"]*")?\)/g, '')
    .replace(/image:\/\/[^\s|)<>"']+/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Keys the LLM is allowed to return as empty string ("") to signal "this
// section does not apply to the process" — their sections are dropped from
// the rendered markdown so the Word exporter auto-renumbers. Mirrors the
// backend's DROP_WHEN_EMPTY set.
const DROP_WHEN_EMPTY: ReadonlySet<string> = new Set(['ixp_taxonomy']);

/**
 * Build the stitched markdown using the ACTIVE template's definition so
 * custom templates produce real content.md (not the empty doc the legacy
 * `stitchSectionsMarkdown` emitted when none of its hardcoded ADD keys
 * matched). Each dynamic block becomes one section in the markdown.
 */
function stitchSectionsMarkdownDynamic(
  sections: Record<string, string>,
  definition: import('../templates/types').TemplateDefinition,
): string {
  const parts: string[] = [];
  for (const section of definition.sections) {
    if (section.removed) continue;
    for (const block of section.blocks) {
      if (block.kind === 'static') continue;
      if (block.removed) continue;
      const key = block.outputKey;
      const body = (sections[key] ?? '').trim();
      if (!body && DROP_WHEN_EMPTY.has(key)) continue;
      parts.push(`<!-- section:${key} -->`);
      parts.push(`# ${section.heading.text}`);
      parts.push('');
      parts.push(body.length > 0 ? body : '_Not yet drafted._');
      parts.push('');
    }
  }
  return parts.join('\n').trimEnd() + '\n';
}
