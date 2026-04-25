import {
  ADD_PROMPT_VERSION,
  ADD_SECTION_KEYS,
  ADD_SECTIONS,
  buildAddSystemPrompt,
  buildAddUserPrompt,
} from '../prompts/add';
import type { LlmCompletionResult } from '../uipath/llmGateway';
import { chatComplete } from '../uipath/llmGateway';
import {
  downloadArtifact,
  stageContentJsonPath,
  stageContentMdPath,
  uploadText,
} from '../uipath/buckets';
import { getEntityRepo } from '../uipath/entities';
import { extractSource } from '../export/sourceExtract';
import { safeParseJson } from '../uipath/jsonParsing';
import { uploadArtifact } from '../uipath/buckets';
import { rawArtifactPath } from '../uipath/buckets';
import type { ImageRef } from '../prompts/add';
import type { StageDefinition, StageInput, StageContext, StageProgressEvent } from './types';

const MAX_SOURCE_CHARS = 60_000;
const MAX_PROMPT_CHARS = 12_000;

export const addStageDefinition: StageDefinition = {
  kind: 'pdd',
  label: 'ADD',
  requiresApproval: true,
  outputFormat: 'docx',
  promptRef: { module: 'add', version: ADD_PROMPT_VERSION },
  async *run(input: StageInput, ctx: StageContext): AsyncIterable<StageProgressEvent> {
    const repo = getEntityRepo();
    yield { type: 'section_started', name: 'source', index: 0, total: 2 };

    const { text: sourceExcerpt, images } = await loadSourceExcerptAndImages(input, ctx);

    yield { type: 'section_completed', name: 'source', index: 0, total: 2 };
    yield { type: 'section_started', name: 'llm', index: 1, total: 2 };

    const project = await repo.projects.byId(input.projectId);
    const userPrompt = buildAddUserPrompt({
      sourceExcerpt,
      maxSourceChars: MAX_PROMPT_CHARS,
    });

    // ── Chunked generation ─────────────────────────────────────────────
    // The UiPath Gateway's upstream HttpClient.Timeout is ~290s, and Claude
    // output caps around ~8k tokens before the gateway cuts the read. A
    // single call for all 26 sections routinely truncates mid-JSON, which
    // is why exports were missing content. Split the 26 sections into two
    // halves, run each as its own call, then merge the resulting JSON.
    const splitAt = Math.floor(ADD_SECTIONS.length / 2);
    const chunks = [
      {
        sections: ADD_SECTIONS.slice(0, splitAt),
        label: `first half (sections 1-${splitAt})`,
      },
      {
        sections: ADD_SECTIONS.slice(splitAt),
        label: `second half (sections ${splitAt + 1}-${ADD_SECTIONS.length})`,
      },
    ];

    // Fire both chunk LLM calls in parallel — they're independent requests
    // and the wall-clock cost is now max(latencies) instead of the sum.
    // Each chunk's llmRuns row is inserted inline as soon as that chunk's
    // completion resolves, so persistence isn't gated on the slower chunk.
    const completions: LlmCompletionResult[] = await Promise.all(
      chunks.map(async (chunk, i) => {
        const systemPrompt = buildAddSystemPrompt({
          ...(project?.name ? { projectName: project.name } : {}),
          ...(images.length > 0 ? { images } : {}),
          sectionSubset: chunk.sections,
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
          promptVersion: `${ADD_PROMPT_VERSION}-chunk${i + 1}`,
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
      const chunkKeys = chunk.sections.map((s) => s.key);
      const chunkJson = safeParseJson(completion.text, {
        keys: chunkKeys,
        fallbackFirstKey: chunkKeys[0] ?? 'document_version_history',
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

    // Backfill any canonical keys neither chunk produced so the editor
    // always has the full section list.
    const sections: Record<string, string> = {};
    for (const key of ADD_SECTION_KEYS) {
      sections[key] = merged[key] ?? '';
    }

    // Post-processors (mirror backend): drop empty-string-by-design keys +
    // inject screenshot URLs into the keystrokes table for images the LLM
    // didn't cite. Then deterministically attach any remaining uncited
    // images to the best-match section using caption-based routing —
    // Claude reliably ignores the image-placement rules, so this is the
    // safety net that keeps screenshots from ending up as placeholders.
    if (images.length > 0) {
      sections.keystrokes_as_is = injectSnapshotsIntoKeystrokes(
        sections.keystrokes_as_is ?? '',
        images,
      );
      const attached = attachImagesToSections(sections, images);
      console.log(`[add] image binding: ${attached}/${images.length} images attached to sections`);
    }

    const filledKeys = Object.values(sections).filter((v) => v.trim().length > 0).length;
    const contentMd = stitchSectionsMarkdown(sections);
    const contentJsonStr = JSON.stringify(sections);
    const totalIn = completions.reduce((n, c) => n + c.usage.inputTokens, 0);
    const totalOut = completions.reduce((n, c) => n + c.usage.outputTokens, 0);
    const totalMs = completions.reduce((n, c) => n + c.latencyMs, 0);
    console.log(
      `[add] merged: filledKeys=${filledKeys}/${ADD_SECTION_KEYS.length}  mdLen=${contentMd.length}  jsonLen=${contentJsonStr.length}  chunks=${completions.length}  tokens=in${totalIn}/out${totalOut}  ${totalMs}ms`,
    );

    // Data Fabric MULTILINE_TEXT fields are capped at 10,000 chars. Park the
    // full JSON + markdown in the Storage Bucket and keep only a lightweight
    // reference (+ a head preview) on the Stage row.
    const mdPath = stageContentMdPath(input.projectId, 'pdd');
    const jsonPath = stageContentJsonPath(input.projectId, 'pdd');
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
        summary: `Generated ${filledKeys}/${ADD_SECTION_KEYS.length} ADD sections.`,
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

/* ────────────────────────────────────────────────────────────────────
   Smart image → section binding. Port of the reference backend's
   _IMAGE_SECTION_RULES + _attach_images_to_sections. Claude usually
   ignores the image-placement instructions in the system prompt, so
   this runs AFTER the LLM returns and guarantees every screenshot
   lands in a real section rather than appearing as a front-page
   placeholder.
   ──────────────────────────────────────────────────────────────────── */

/** Keyword → ADD section key, scanned in priority order. First match wins. */
const IMAGE_SECTION_RULES: ReadonlyArray<readonly [string, string]> = [
  ['to-be process map', 'to_be_functional_map'],
  ['to be process map', 'to_be_functional_map'],
  ['to-be functional', 'to_be_functional_map'],
  ['to be functional', 'to_be_functional_map'],
  ['as-is process map', 'as_is_process_map'],
  ['as is process map', 'as_is_process_map'],
  ['process map', 'as_is_process_map'],
  ['flowchart', 'as_is_process_map'],
  ['flow diagram', 'as_is_process_map'],
  ['swim lane', 'as_is_process_map'],
  ['swimlane', 'as_is_process_map'],
  ['to-be', 'process_overview_to_be'],
  ['to be process', 'process_overview_to_be'],
  ['future state', 'process_overview_to_be'],
  ['applications used', 'applications_used'],
  ['application', 'applications_used'],
  ['login', 'applications_used'],
  ['home screen', 'applications_used'],
  ['dashboard', 'applications_used'],
  ['keystroke', 'keystrokes_as_is'],
  ['steps', 'keystrokes_as_is'],
  ['step-by-step', 'keystrokes_as_is'],
  ['as-is process description', 'keystrokes_as_is'],
  ['as is process description', 'keystrokes_as_is'],
  ['as-is', 'keystrokes_as_is'],
  ['as is', 'keystrokes_as_is'],
  ['current state', 'keystrokes_as_is'],
  ['manual process', 'keystrokes_as_is'],
  ['exception', 'known_business_exceptions'],
  ['error', 'known_technical_exceptions'],
  ['uat', 'uat_scope'],
  ['test', 'uat_scope'],
  ['report', 'reporting_requirements'],
];

const DEFAULT_IMAGE_SECTION = 'keystrokes_as_is';
const VALID_ADD_KEYS = new Set(ADD_SECTIONS.map((s) => s.key));
// Pure-tabular sections the docx exporter refuses to embed images into.
// Routing falls through for these — never target them.
const IMAGE_BLOCKED_SECTIONS = new Set([
  'process_overview_business_case',
  'document_version_history',
  'key_roles_contacts',
  'signoff',
  'objectives',
  'prerequisites',
  'abbreviations',
  'functional_requirements',
  'non_functional_requirements',
  'solution_io_integration',
  'out_of_scope',
  'risk_mitigation',
  'continuous_improvement',
  'uat_success_matrix',
  'ixp_taxonomy',
]);

function pickSectionForImage(caption: string): string {
  const text = (caption || '').toLowerCase();
  for (const [needle, target] of IMAGE_SECTION_RULES) {
    if (text.includes(needle)) {
      return IMAGE_BLOCKED_SECTIONS.has(target) ? DEFAULT_IMAGE_SECTION : target;
    }
  }
  return DEFAULT_IMAGE_SECTION;
}

/**
 * Append each uncited image to the most relevant section as `![alt](url)`.
 * Returns the number of images actually attached. Images the LLM already
 * referenced (substring URL match) are skipped so we never double-embed.
 */
function attachImagesToSections(
  content: Record<string, string>,
  images: ImageRef[],
): number {
  const alreadyCited = new Set<string>();
  for (const key of VALID_ADD_KEYS) {
    const body = content[key] ?? '';
    for (const img of images) {
      if (body.includes(img.url)) alreadyCited.add(img.url);
    }
  }

  const buckets: Record<string, ImageRef[]> = {};
  let injected = 0;
  for (const img of images) {
    if (alreadyCited.has(img.url)) continue;
    let target = pickSectionForImage(img.caption);
    if (!VALID_ADD_KEYS.has(target) || IMAGE_BLOCKED_SECTIONS.has(target)) {
      target = DEFAULT_IMAGE_SECTION;
    }
    (buckets[target] ??= []).push(img);
    injected++;
  }

  for (const [target, items] of Object.entries(buckets)) {
    const existing = (content[target] ?? '').replace(/\s+$/, '');
    const parts: string[] = existing ? [existing] : [];
    for (const img of items) {
      const alt = img.caption.replace(/\n/g, ' ').trim().slice(0, 120) || 'Screenshot';
      const safeAlt = alt.replace(/\]/g, '');
      parts.push(`\n![${safeAlt}](${img.url})`);
    }
    content[target] = parts.join('\n').replace(/^\n+/, '');
  }

  return injected;
}

// Keys the LLM is allowed to return as empty string ("") to signal "this
// section does not apply to the process" — their sections are dropped from
// the rendered markdown so the Word exporter auto-renumbers. Mirrors the
// backend's DROP_WHEN_EMPTY set.
const DROP_WHEN_EMPTY: ReadonlySet<string> = new Set(['ixp_taxonomy']);

function stitchSectionsMarkdown(sections: Record<string, string>): string {
  const parts: string[] = [];
  for (const { key, label } of ADD_SECTIONS) {
    const body = (sections[key] ?? '').trim();
    if (!body && DROP_WHEN_EMPTY.has(key)) continue;
    parts.push(`<!-- section:${key} -->`);
    parts.push(`# ${label}`);
    parts.push('');
    parts.push(body.length > 0 ? body : '_Not yet drafted._');
    parts.push('');
  }
  return parts.join('\n').trimEnd() + '\n';
}
