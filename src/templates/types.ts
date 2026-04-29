/**
 * Template-driven generation: data model.
 *
 * A `TemplateDefinition` is the JSON document a COE-uploaded Word/Excel
 * template carries alongside its binary. It tells the runtime:
 *   1. Which sections exist and where they live in the template body.
 *   2. Which blocks within each section are STATIC (template content
 *      survives the export verbatim) vs DYNAMIC (LLM emits content,
 *      we splice it back into the body at the block's position).
 *   3. For dynamic blocks, what shape the LLM should produce (prose,
 *      structured table with N columns, mermaid diagram) and what rules
 *      apply (length caps, fixed enums, mandatory first columns, etc.).
 *
 * Stored as a `definition.json` in the same bucket folder as the
 * `template.docx` (or `.xlsx`). The `Template` entity row points at both.
 */
import type { StageKind } from '../stages/types';

export type TemplateKind = 'add' | 'asdd' | 'test_cases';

/**
 * Maps a StageKind to its TemplateKind. The app's stage names predate the
 * template feature (pdd → add, sdd → asdd) so we keep that legacy alias.
 * Returns null for stages that have no template (code_gen).
 */
export function templateKindForStage(stage: StageKind): TemplateKind | null {
  if (stage === 'pdd' || stage === 'add') return 'add';
  if (stage === 'sdd' || stage === 'asdd') return 'asdd';
  if (stage === 'test_cases') return 'test_cases';
  return null;
}

/**
 * Top-level template definition. Versioned so we can evolve the shape
 * without breaking previously-saved templates in production.
 */
export interface TemplateDefinition {
  /** Schema version. Bump when fields change incompatibly; migration
   *  code branches on this value. */
  schemaVersion: 1;
  /** Friendly name (mirrors Template.name on the entity row). */
  name: string;
  kind: TemplateKind;
  /** Telemetry tag written to LLMRun.promptVersion so we can answer
   *  "which template revision produced this output" later. Bump when
   *  the rules change. */
  promptVersion: string;
  /** Optional persona / expertise framing prepended to the prompt. If
   *  absent, a generic fallback is used. */
  persona?: string;
  /** Optional cross-section guardrails prepended to every prompt — e.g.
   *  the numeric fabrication ban currently hardcoded in CORE_RULES_BODY. */
  globalRules?: string;
  /** Sections in document order. */
  sections: SectionSpec[];
}

/**
 * One section anchors to a heading in the template body. Heading text +
 * level must match the body exactly so the splice walker can find it
 * (same matching key as ADD_HEADING_TO_KEY today).
 */
export interface SectionSpec {
  heading: { text: string; level: 1 | 2 | 3 };
  /** Optional prose handed to the LLM as section-level context. */
  description?: string;
  /** Blocks in document order — paragraphs and tables interleaved. */
  blocks: BlockSpec[];
  /** True when admin has soft-deleted this entire section in the editor.
   *  The exporter skips the heading + all blocks; outline numbering on
   *  the editor side renumbers as if the section weren't there. */
  removed?: boolean;
}

export type BlockSpec =
  | StaticBlockSpec
  | DynamicProseBlockSpec
  | DynamicTableBlockSpec
  | DynamicDiagramBlockSpec;

interface BlockBase {
  /** Stable id assigned by the authoring UI. Survives re-saves so
   *  edits in content_json don't drift if the COE shuffles blocks. */
  id: string;
  /** Document order within the section. The exporter splices in this order. */
  index: number;
  /** True when the COE has soft-deleted this block in the editor. The
   *  exporter skips removed blocks at render time (template content is
   *  not emitted, dynamic blocks aren't requested from the LLM). */
  removed?: boolean;
}

export type TemplateReferenceContent =
  | { kind: 'paragraph'; text: string }
  | { kind: 'table'; rows: string[][]; truncated?: boolean };

export type StaticOverrideContent = TemplateReferenceContent;

/**
 * Static block: keep the template's original paragraph or table verbatim,
 * UNLESS the COE provided `overrideContent` in the editor — in which case
 * the override wins (lets the COE customise boilerplate without touching
 * the underlying .docx).
 */
export interface StaticBlockSpec extends BlockBase {
  kind: 'static';
  overrideContent?: StaticOverrideContent;
}

/** Dynamic prose paragraph: LLM emits a markdown string; we render it as one or more paragraphs. */
export interface DynamicProseBlockSpec extends BlockBase {
  kind: 'dynamic_prose';
  /** Key under which the LLM's value appears in content_json. */
  outputKey: string;
  /** Original template content for this dynamic block, sent as generation context. */
  referenceContent?: TemplateReferenceContent;
  /** Per-block rule string fed into the prompt for this block. */
  rules?: string;
  /** Hard char cap (default 2000 — matches current ADD per-section cap). */
  maxChars?: number;
}

/** Dynamic table: LLM emits a markdown table; we render with template's table styling. */
export interface DynamicTableBlockSpec extends BlockBase {
  kind: 'dynamic_table';
  outputKey: string;
  /** Original template rows for this dynamic table, sent as generation context. */
  referenceContent?: TemplateReferenceContent;
  /** Column headers. The COUNT determines how many columns the LLM emits;
   *  the wording is what we use as the header row in the export. */
  columns: TableColumnSpec[];
  rules?: string;
  /** Optional fixed first column (e.g. a fixed list of role names that
   *  the LLM must emit one row for). Mirrors the current Sign-Off /
   *  Key Roles & Contacts behaviour. */
  fixedFirstColumn?: string[];
}

export interface TableColumnSpec {
  name: string;
  /** Optional per-column hint surfaced in the prompt — e.g. "exactly one
   *  of: Yes, No" or "FR01, FR02, …". */
  hint?: string;
}

/** Dynamic mermaid diagram: LLM emits fenced mermaid source. */
export interface DynamicDiagramBlockSpec extends BlockBase {
  kind: 'dynamic_diagram';
  outputKey: string;
  /** Original template content for this dynamic block, sent as generation context. */
  referenceContent?: TemplateReferenceContent;
  diagramType: 'flowchart_lr' | 'flowchart_td';
  rules?: string;
}
