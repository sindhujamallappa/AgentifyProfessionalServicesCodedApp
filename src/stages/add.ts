import {
  buildSystemPromptFromDefinition,
  buildUserPromptFromSource,
  enumerateDynamicBlocks,
  type DynamicBlockHandle,
  type ImageRef,
} from '../prompts/builder';
import {
  AUTOMATION_SCOPE_KEY,
  classifyAutomationScope,
  type AutomationScope,
} from '../prompts/automationScope';
import {
  estimateBlockOutputTokens,
  estimateTokens,
  MAX_PER_CALL_OUTPUT_TOKENS,
  MAX_PER_CALL_TOKENS,
  planAddCalls,
  type PlannerBlockHandle,
} from '../uipath/tokenBudget';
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
import {
  guardDynamicTableMarkdown,
  sanitizeMarkdownTableStructure,
} from '../templates/dynamicTableGuard';
import type { StageDefinition, StageInput, StageContext, StageProgressEvent } from './types';

// Estimate of the system-prompt overhead (persona, project name, scope
// block, task wrapper, global rules, mermaid rules, image rules) in tokens.
// Conservative on purpose — over-estimating just nudges the planner toward
// chunking slightly earlier. See src/uipath/tokenBudget.ts.
const SYSTEM_OVERHEAD_TOKENS = 3_000;

export const addStageDefinition: StageDefinition = {
  kind: 'add',
  async *run(input: StageInput, ctx: StageContext): AsyncIterable<StageProgressEvent> {
    const repo = getEntityRepo();

    // Defensive guard: video projects are handled by the Python
    // video-add-agent published to UiPath Orchestrator (source repo:
    // https://github.com/sindhujamallappa/VideoDecryption). firstStageKickoff
    // in dataAdapter.ts dispatches the published process for video; reaching
    // here with a video artifact means something regressed.
    if (input.artifacts[0]?.kind === 'video') {
      throw new Error(
        'Video ADD generation runs in the published video-add-agent process ' +
          '(source: https://github.com/sindhujamallappa/VideoDecryption). ' +
          "The browser stage was invoked but shouldn't have been — check firstStageKickoff in dataAdapter.ts.",
      );
    }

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
    // No fixed truncation here — the planner sizes the call against the
    // model's per-call token budget upstream.
    const userPrompt = buildUserPromptFromSource({ sourceExcerpt });

    // ── Plan the call(s) ───────────────────────────────────────────────
    // Small BRDs → single call with inline scope classification.
    // Large BRDs → pre-flight classifier + N parallel chunks. The planner
    // bin-packs blocks into the fewest chunks that fit MAX_PER_CALL_TOKENS.
    const dynamicBlocks = enumerateDynamicBlocks(definition);
    const allKeys = dynamicBlocks.map((h) => h.block.outputKey);
    const keystrokeBlock = findKeystrokeBlock(dynamicBlocks);
    if (allKeys.length === 0) {
      throw new Error(
        `Active ADD template "${definition.name}" has no dynamic blocks. ` +
          'Mark at least one block as Dynamic before activating it.',
      );
    }

    const sourceTokens = estimateTokens(sourceExcerpt);
    const plannerBlocks: PlannerBlockHandle[] = dynamicBlocks.map((h) => ({
      outputKey: h.block.outputKey,
      estOutputTokens: estimateBlockOutputTokens(h.block),
      isKeystroke: h.block.outputKey === keystrokeBlock?.block.outputKey,
    }));
    const plan = planAddCalls({
      sourceTokens,
      systemOverheadTokens: SYSTEM_OVERHEAD_TOKENS,
      blocks: plannerBlocks,
      perCallBudget: MAX_PER_CALL_TOKENS,
    });
    const chunks = plan.kind === 'single' ? [plan.chunk] : plan.chunks;
    console.log(
      `[add] plan: kind=${plan.kind}  sourceTokens=${sourceTokens}  blocks=${allKeys.length}  chunks=${chunks.length}`,
    );

    // ── Pre-flight archetype classifier (multi-chunk path only) ────────
    // Single-call path classifies inline, so no extra LLM round-trip is
    // needed. Multi-chunk path needs one shared archetype across chunks
    // to keep the document internally consistent.
    let automationScope: AutomationScope | undefined;
    if (plan.kind === 'multi') {
      try {
        const cls = await classifyAutomationScope({
          sourceExcerpt,
          folderId: ctx.folderId,
          ...(ctx.model ? { model: ctx.model } : {}),
        });
        await repo.llmRuns.insert({
          stageId: input.stageId,
          model: cls.model,
          promptVersion: `${promptVersion}-classifier`,
          inputTokens: cls.inputTokens,
          outputTokens: cls.outputTokens,
          latencyMs: cls.latencyMs,
          status: cls.scope ? 'success' : 'error',
        });
        if (cls.scope) {
          automationScope = cls.scope;
          console.log(`[add] automation scope classified: ${cls.scope}`);
        } else {
          console.warn(
            `[add] classifier returned unrecognized value (${cls.reason ?? 'unknown'}); proceeding without archetype framing`,
          );
        }
      } catch (err) {
        console.warn(
          '[add] classifier failed; proceeding without archetype framing:',
          err,
        );
        try {
          await repo.llmRuns.insert({
            stageId: input.stageId,
            model: ctx.model ?? 'unknown',
            promptVersion: `${promptVersion}-classifier`,
            inputTokens: 0,
            outputTokens: 0,
            latencyMs: 0,
            status: 'error',
          });
        } catch {
          // telemetry must never block the stage
        }
      }
    }

    // Fire chunk LLM calls in parallel — they're independent requests and
    // the wall-clock cost is max(latencies) instead of the sum. Each
    // chunk's llmRuns row is inserted inline as soon as that chunk's
    // completion resolves, so persistence isn't gated on the slower chunk.
    const isSingleCall = plan.kind === 'single';
    const completions: LlmCompletionResult[] = await Promise.all(
      chunks.map(async (chunk, i) => {
        const includesKeystroke =
          keystrokeBlock != null &&
          chunk.outputKeys.includes(keystrokeBlock.block.outputKey);

        const systemPrompt = buildSystemPromptFromDefinition(definition, {
          ...(project?.name ? { projectName: project.name } : {}),
          ...(isSingleCall ? { inlineAutomationScope: true } : {}),
          ...(automationScope ? { automationScope } : {}),
          ...(images.length > 0 && includesKeystroke && keystrokeBlock
            ? {
                images,
                imageTarget: {
                  outputKey: keystrokeBlock.block.outputKey,
                  sectionHeading: keystrokeBlock.section.heading.text,
                },
              }
            : {}),
          // Single-call path generates every block, so no subset / chunk
          // header is needed. Multi-chunk path scopes both.
          ...(isSingleCall
            ? {}
            : { blockSubset: { outputKeys: chunk.outputKeys }, chunkLabel: chunk.label }),
        });
        console.log(
          `[add] chunk ${i + 1}/${chunks.length} (${chunk.label}): systemLen=${systemPrompt.length}  userLen=${userPrompt.length}  estTokens=${chunk.estTokens}`,
        );

        // Use the full per-call output ceiling for every chunk. max_tokens
        // is a CAP, not a target — the model stops generating once its
        // JSON closes, so a generous cap doesn't slow short chunks. Giving
        // every call the same headroom prevents under-sized chunks from
        // truncating mid-block when the estimator under-counts.
        const callMaxTokens = MAX_PER_CALL_OUTPUT_TOKENS;

        const completion = await chatComplete(
          {
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            temperature: 0.3,
            maxTokens: callMaxTokens,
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
          promptVersion: isSingleCall
            ? `${promptVersion}-single`
            : `${promptVersion}-chunk${i + 1}`,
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
      // On the single-call path the LLM also returns AUTOMATION_SCOPE_KEY
      // as the first JSON key — include it in the parse keys so we can
      // capture it for telemetry, then strip before stitching. Block keys
      // come first so fallbackFirstKey lands on a real content key when
      // safeParseJson's last-resort branch dumps raw text — losing the
      // entire LLM output into the (deleted) automation_scope key would
      // wipe the editor.
      const parseKeys = isSingleCall
        ? [...chunk.outputKeys, AUTOMATION_SCOPE_KEY]
        : chunk.outputKeys;
      const chunkJson = safeParseJson(completion.text, {
        keys: parseKeys,
        fallbackFirstKey: chunk.outputKeys[0] ?? parseKeys[0] ?? 'unknown',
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

    // Capture inline-classified scope (single-call path) for logging, then
    // strip it so it never appears as a rendered section.
    if (isSingleCall) {
      const inlineScope = (merged[AUTOMATION_SCOPE_KEY] ?? '').trim();
      if (inlineScope) console.log(`[add] inline classified scope: ${inlineScope}`);
      delete merged[AUTOMATION_SCOPE_KEY];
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

    // Data Service MULTILINE_TEXT fields are capped at 10,000 chars. Park the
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
      contentMd: preview,
    });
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
    // No fixed cap: the planner sizes the call against the model's
    // per-call token budget. Pass +Infinity so extractSource's
    // truncation branch is a no-op while still satisfying its option type.
    const extracted = await extractSource(blob, filename, artifact.mimeType, {
      maxChars: Number.POSITIVE_INFINITY,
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
    // Always run the structural sanitizer first so the rule-gated guard
    // sees clean column counts and a valid separator row. Catches LLM
    // mistakes like `| --- - |`, trailing empty `| |`, and row-count
    // mismatches that would otherwise break renderer + downstream guard.
    const sanitized = sanitizeMarkdownTableStructure(current);
    if (sanitized !== current) {
      content[block.outputKey] = sanitized;
      changed++;
    }
    const guarded = guardDynamicTableMarkdown(content[block.outputKey] ?? '', block);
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
// the rendered markdown so the Word exporter auto-renumbers.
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
