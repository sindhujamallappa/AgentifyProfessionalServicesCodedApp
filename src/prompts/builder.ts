/**
 * Generic prompt builder. Consumes a `TemplateDefinition` and produces:
 *   - the system prompt (persona + global rules + per-block rules + JSON schema)
 *   - the user prompt (source excerpt)
 *
 * Replaces the hardcoded `buildAddSystemPrompt` / `buildAddUserPrompt` for
 * any template-driven stage. Stage runners load the active template via
 * `loadActiveTemplate(kind)` and pass its definition to this builder.
 */
import type {
  BlockSpec,
  DynamicDiagramBlockSpec,
  DynamicProseBlockSpec,
  DynamicTableBlockSpec,
  SectionSpec,
  TemplateDefinition,
  TemplateReferenceContent,
} from '../templates/types';

export interface ImageRef {
  url: string;
  caption: string;
}

type DynamicBlock =
  | DynamicProseBlockSpec
  | DynamicTableBlockSpec
  | DynamicDiagramBlockSpec;

export interface DynamicBlockHandle {
  block: DynamicBlock;
  section: SectionSpec;
}

export interface BuildSystemPromptOpts {
  /** Project name to use literally throughout the doc. */
  projectName?: string;
  /** Screenshot URLs + captions extracted from the source. */
  images?: ImageRef[];
  /** Dynamic block that is allowed to receive screenshot markdown. */
  imageTarget?: {
    outputKey: string;
    sectionHeading: string;
  };
  /** Restrict to a subset of dynamic blocks (chunked generation). */
  blockSubset?: { outputKeys: string[] };
  /** Human-friendly chunk label e.g. "first half (sections 1-13)". */
  chunkLabel?: string;
}

const DEFAULT_PERSONA =
  'You are a UiPath Agentic Solution Architect with deep experience designing ' +
  'LLM-powered agents and RPA workflows. Author the document precisely, ' +
  'distinguishing between deterministic workflow steps and agent reasoning scope.';

/**
 * Walk a definition and yield every dynamic block paired with its section.
 * Static blocks are skipped — they survive the export verbatim and don't
 * appear in the LLM's contract.
 */
export function enumerateDynamicBlocks(
  definition: TemplateDefinition,
): DynamicBlockHandle[] {
  const out: DynamicBlockHandle[] = [];
  for (const section of definition.sections) {
    for (const block of section.blocks) {
      if (isDynamicBlock(block)) out.push({ block, section });
    }
  }
  return out;
}

export function isDynamicBlock(block: BlockSpec): block is DynamicBlock {
  return block.kind !== 'static';
}

export function buildSystemPromptFromDefinition(
  definition: TemplateDefinition,
  opts: BuildSystemPromptOpts = {},
): string {
  const all = enumerateDynamicBlocks(definition);
  const subsetKeys = opts.blockSubset?.outputKeys
    ? new Set(opts.blockSubset.outputKeys)
    : null;
  const blocks = subsetKeys
    ? all.filter((h) => subsetKeys.has(h.block.outputKey))
    : all;
  if (blocks.length === 0) {
    throw new Error(
      `Template "${definition.name}" has no dynamic blocks for the requested subset`,
    );
  }

  const persona = (definition.persona ?? DEFAULT_PERSONA).trim();
  const projectNameBlock = buildProjectNameBlock(opts.projectName);
  const chunkBlock = buildChunkBlock(opts.chunkLabel, blocks.length, all.length);
  const globalRules = (definition.globalRules ?? '').trim();
  const perBlockRules = buildPerBlockRulesBlock(blocks);
  const schemaBlock = buildSchemaBlock(blocks);
  const mermaidBlock = blocks.some((h) => h.block.kind === 'dynamic_diagram')
    ? buildMermaidBlock()
    : '';
  const imageBlock = buildImageBlock(opts.images, opts.imageTarget);

  return [
    persona,
    projectNameBlock,
    chunkBlock,
    '## Task',
    'Produce the document as a single JSON object whose keys match the schema below exactly. ' +
      'Each value is markdown content for that block. Do NOT wrap the JSON in code fences. ' +
      "If the source does not cover a block, set the value to 'To be completed by SME.'. " +
      'The template already contains static blocks; generate ONLY the requested dynamic blocks. ' +
      'Do not repeat, rewrite, or summarize static template content.',
    globalRules,
    perBlockRules,
    schemaBlock,
    mermaidBlock,
    imageBlock,
  ]
    .filter((s) => s && s.trim().length > 0)
    .join('\n\n');
}

export interface BuildUserPromptOpts {
  sourceExcerpt: string;
  /** Truncate source to this length (default 12,000 chars). */
  maxSourceChars?: number;
}

export function buildUserPromptFromSource(opts: BuildUserPromptOpts): string {
  const max = opts.maxSourceChars ?? 12_000;
  const source =
    opts.sourceExcerpt.length <= max
      ? opts.sourceExcerpt
      : opts.sourceExcerpt.slice(0, max) +
        '\n\n[…source truncated to fit model context…]';
  return ['Source material:', '', '---', source, '---', '', 'Generate the JSON now.'].join('\n');
}

/* ─── prompt blocks ───────────────────────────────────────────────── */

function buildProjectNameBlock(projectName?: string): string {
  if (!projectName) return '';
  return [
    '## Project Name',
    `The user has named this project **${projectName}**.`,
    'Use exactly this name — verbatim, with the same spelling and casing — whenever',
    'you refer to the project, process, or solution in any block.',
    'Do not invent a different name, shorten it, or PascalCase it.',
  ].join('\n');
}

function buildChunkBlock(
  label: string | undefined,
  chunkCount: number,
  totalCount: number,
): string {
  if (!label || chunkCount === totalCount) return '';
  return [
    '## Partial output',
    `You are generating the ${label} of a ${totalCount}-block document.`,
    'Return ONLY the keys listed below — not the full document. The other portion',
    'is produced in a separate call and the JSON results are merged before',
    'rendering. Keep every value tight so the JSON stays under ~25,000 characters.',
  ].join('\n');
}

function buildPerBlockRulesBlock(blocks: DynamicBlockHandle[]): string {
  const parts: string[] = ['## Block-by-block rules'];
  for (const { block, section } of blocks) {
    parts.push('');
    parts.push(`### ${section.heading.text} — \`${block.outputKey}\``);
    if (section.description) parts.push(section.description);
    parts.push(...formatBlockRules(block));
  }
  return parts.join('\n');
}

function formatBlockRules(block: DynamicBlock): string[] {
  if (block.kind === 'dynamic_prose') return formatProseBlockRules(block);
  if (block.kind === 'dynamic_table') return formatTableBlockRules(block);
  return formatDiagramBlockRules(block);
}

function formatProseBlockRules(block: DynamicProseBlockSpec): string[] {
  const lines: string[] = ['Type: prose paragraph(s) in markdown.'];
  if (block.maxChars) {
    lines.push(`Length: hard cap at ${block.maxChars} characters.`);
  }
  lines.push(...formatReferenceContent(block.referenceContent));
  if (block.rules) lines.push(block.rules);
  return lines;
}

function formatTableBlockRules(block: DynamicTableBlockSpec): string[] {
  const cols = block.columns.map((c) => c.name);
  const lines: string[] = [
    `Type: a single markdown table with EXACTLY ${cols.length} column(s).`,
    `Header row: \`| ${cols.join(' | ')} |\``,
  ];
  lines.push(...formatReferenceContent(block.referenceContent));
  const hints = block.columns
    .filter((c) => c.hint)
    .map((c) => `  - \`${c.name}\`: ${c.hint}`);
  if (hints.length > 0) {
    lines.push('Per-column constraints:');
    lines.push(...hints);
  }
  if (block.fixedFirstColumn && block.fixedFirstColumn.length > 0) {
    lines.push(
      'First-column values are FIXED — emit one row for each, in this order, spelled exactly:',
    );
    for (let i = 0; i < block.fixedFirstColumn.length; i++) {
      lines.push(`  ${i + 1}. ${block.fixedFirstColumn[i]}`);
    }
  }
  if (block.rules) lines.push(block.rules);
  return lines;
}

function formatDiagramBlockRules(block: DynamicDiagramBlockSpec): string[] {
  const lines: string[] = [
    'Type: a single mermaid fenced code block.',
    'Start with `flowchart TD` so the diagram flows top to bottom.',
  ];
  lines.push(...formatReferenceContent(block.referenceContent));
  if (block.rules) lines.push(block.rules);
  return lines;
}

const REFERENCE_TEXT_MAX_CHARS = 2_000;
const REFERENCE_CELL_MAX_CHARS = 500;

function formatReferenceContent(referenceContent?: TemplateReferenceContent): string[] {
  if (!referenceContent) return [];
  if (referenceContent.kind === 'paragraph') {
    const text = referenceContent.text.trim();
    if (!text) return [];
    return [
      'Template reference text from the uploaded template:',
      truncateForPrompt(text, REFERENCE_TEXT_MAX_CHARS),
      'Use this as context for the block. Do not copy placeholder text verbatim unless the block rules ask you to preserve it.',
    ];
  }

  const rows = normaliseReferenceRows(referenceContent.rows);
  if (rows.length === 0) return [];
  return [
    'Template reference table from the uploaded template:',
    rowsToMarkdownTable(rows),
    ...(referenceContent.truncated
      ? ['Reference table is truncated to the first rows captured from the template preview.']
      : []),
    'Use this table as row/cell context. If the block rules mention existing rows, item values, locked columns, or preserving row order, this reference table is the source of truth.',
    'Do not trim referenced rows or rewrite locked values unless the block rules explicitly allow it.',
  ];
}

function normaliseReferenceRows(rows: string[][]): string[][] {
  return rows
    .filter((row) => row.some((cell) => (cell ?? '').trim().length > 0))
    .map((row) =>
      row.map((cell) =>
        truncateForPrompt((cell ?? '').replace(/\s+/g, ' ').trim(), REFERENCE_CELL_MAX_CHARS),
      ),
    );
}

function rowsToMarkdownTable(rows: string[][]): string {
  const colCount = Math.max(...rows.map((row) => row.length), 1);
  const normalised = rows.map((row) =>
    Array.from({ length: colCount }, (_, i) => escapeMarkdownTableCell(row[i] ?? '')),
  );
  const header = normalised[0] ?? Array.from({ length: colCount }, (_, i) => `Column ${i + 1}`);
  const body = normalised.slice(1);
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...body.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

function escapeMarkdownTableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function truncateForPrompt(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}...`;
}

function buildSchemaBlock(blocks: DynamicBlockHandle[]): string {
  const lines: string[] = [
    '## Output schema',
    'Return ONLY a JSON object with these keys (in this order, and ONLY these keys):',
  ];
  for (const { block, section } of blocks) {
    lines.push(`  - "${block.outputKey}"  // ${section.heading.text}`);
  }
  return lines.join('\n');
}

function buildMermaidBlock(): string {
  return [
    '## Mermaid syntax rules',
    'For every dynamic_diagram block, follow these rules — violating any will break rendering:',
    '  1. Start with `flowchart TD`; diagrams must flow top to bottom.',
    '  2. Node IDs must be simple alphanumerics (A, B1, step1). No spaces.',
    '  3. ALWAYS wrap node labels in double quotes whenever they contain',
    '     parentheses, colons, commas, slashes, apostrophes, or question marks.',
    '     Example after cleanup: A["Open CRM Chrome"].',
    '  4. Before writing any node or edge label, replace special characters',
    '     such as `.`, `:`, `/`, `?`, `&`, `%`, `#`, parentheses, and commas',
    '     with spaces. Example: `Open CRM: Login` becomes `Open CRM Login`.',
    '  5. Do NOT include URLs, markdown links, image URLs, or `image://` tokens',
    '     anywhere inside a mermaid diagram.',
    '  6. Do NOT use HTML like <br/> or emojis inside labels.',
    '  7. Keep labels under ~40 characters.',
    '  8. Use `-->` for arrows, `-->|label|` for labelled edges.',
    '  9. For decisions use `B{"Question"}` with no question mark.',
  ].join('\n');
}

function buildImageBlock(
  images?: ImageRef[],
  imageTarget?: BuildSystemPromptOpts['imageTarget'],
): string {
  if (!images || images.length === 0) return '';
  const lines: string[] = [
    '## Image attachments',
    'The source document contained the following screenshots.',
    imageTarget
      ? `Use screenshot markdown ONLY in the Keystroke Steps block "${imageTarget.outputKey}" (${imageTarget.sectionHeading}).`
      : 'No Keystroke Steps block is present in this chunk, so do not embed image URLs.',
    'For the Keystroke Steps block, write step-by-step user actions from the source material',
    'and place each screenshot in the Snapshot/Screenshot column or immediately beside the',
    'matching step. Never place image URLs in process maps, application lists, overview prose,',
    'requirements, or any non-keystroke block.',
    'Embed each URL using markdown image syntax `![short alt](url)`. Never invent URLs;',
    'only use the URLs listed here.',
    '',
  ];
  for (let i = 0; i < images.length; i++) {
    const img = images[i]!;
    lines.push(`  ${i + 1}. \`${img.url}\` — ${img.caption || '(no caption)'}`);
  }
  return lines.join('\n');
}
