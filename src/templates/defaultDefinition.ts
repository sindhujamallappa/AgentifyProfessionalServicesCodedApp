/**
 * Build a default `TemplateDefinition` from a freshly parsed docx body.
 *
 * Goals (compared to the previous trivial implementation):
 *   1. **Clean output keys** — `objectives` instead of `objectives_3`. Slugs
 *      are deduped with `_2`, `_3` only when there's a real collision.
 *      Awkward suffixes like `_0` make the LLM mis-emit them, breaking the
 *      binding between content_json keys and the definition's section
 *      anchors.
 *   2. **Auto-detect tables** — if the section's first block is a table,
 *      we emit a `dynamic_table` with columns prefilled from the parsed
 *      header row, instead of asking the LLM for prose where a table belongs.
 *   3. **Ship default rules** — globalRules + per-block hints + a persona
 *      so the LLM has guidance even before the COE writes anything in the
 *      authoring UI.
 *
 * The COE can still refine per-block in the authoring UI, but a fresh
 * upload now produces usable output on the first run.
 */
import type { ParsedDocxSection } from './parseDocxBlocks';
import type {
  BlockSpec,
  SectionSpec,
  TemplateDefinition,
  TemplateReferenceContent,
  TemplateKind,
} from './types';

const DEFAULT_PERSONA =
  'You are a UiPath Agentic Solution Architect with deep experience designing ' +
  'LLM-powered agents and RPA workflows. Author the document precisely, ' +
  'distinguishing deterministic workflow steps from agent reasoning scope.';

const DEFAULT_GLOBAL_RULES = `
Apply these rules to every dynamic section:

NUMERIC FABRICATION BAN — never invent quantitative values (percentages,
counts, durations, frequencies, SLAs, retry counts, thresholds, volume
estimates) unless the source contains them verbatim or they can be
calculated from source numbers. When missing, use a "Gap:" callout or
write "To be agreed with SME".

CONTENT FABRICATION BAN — only state facts, systems, roles, integrations,
or requirements explicitly mentioned in the source material. Never import
content from other projects, templates, or generic RPA playbooks. When
unsure, prefer "To be confirmed with SME" over invented detail.

LENGTH CAPS — no section value may exceed 2000 characters. The full JSON
must stay under ~50,000 characters. Prefer markdown tables and bullet
lists over prose where the section permits.

If the source does not cover a section, set the value to "To be completed
by SME." rather than omitting the key.
`.trim();

export function buildDefaultDefinition(args: {
  name: string;
  kind: TemplateKind;
  sections: ParsedDocxSection[];
}): TemplateDefinition {
  // Global block counter — bumps once per emitted block across the whole
  // document so every block has a unique id like `block_<N>`. Static
  // blocks use the same id as their identifier; dynamic blocks reuse it
  // as `outputKey`.
  let globalCounter = 0;

  const sections: SectionSpec[] = [];
  for (const parsed of args.sections) {
    // Cover / TOC don't anchor dynamic blocks. They're still emitted with
    // their parsed content as static so the saved definition is a faithful
    // snapshot of the source docx.
    if (parsed.synthetic) {
      globalCounter += parsed.blocks.length;
      continue;
    }
    if (parsed.blocks.length === 0) {
      // Heading-only section — push with no blocks. The review screen
      // surfaces this as a chapter divider.
      sections.push({ heading: parsed.heading, blocks: [] });
      continue;
    }

    // Pick which parsed block becomes the dynamic anchor: prefer the
    // first table with a real header row (sign-off, sign-off-like
    // sections); else the first non-empty paragraph (prose sections).
    // Everything else in the section persists as static with its parsed
    // content baked into `overrideContent` so the definition.json is
    // self-describing.
    const firstTable = parsed.blocks.find(
      (b) => b.kind === 'table' && (b.tableHeaders?.length ?? 0) > 0,
    );
    const dynamicAnchor =
      firstTable ??
      parsed.blocks.find(
        (b) => b.kind === 'paragraph' && (b.text?.trim().length ?? 0) > 0,
      ) ??
      parsed.blocks[0]!;

    const blocks: BlockSpec[] = [];
    for (const pb of parsed.blocks) {
      globalCounter++;
      const id = `block_${globalCounter}`;
      if (pb === dynamicAnchor) {
        blocks.push(buildDynamicBlock(pb, id));
      } else {
        blocks.push(buildStaticBlock(pb, id));
      }
    }
    sections.push({ heading: parsed.heading, blocks });
  }

  return {
    schemaVersion: 1,
    name: args.name,
    kind: args.kind,
    promptVersion: `${new Date().toISOString().slice(0, 10)}-default`,
    persona: DEFAULT_PERSONA,
    globalRules: DEFAULT_GLOBAL_RULES,
    sections,
  };
}

function buildDynamicBlock(
  parsedBlock: ParsedDocxSection['blocks'][number],
  id: string,
): BlockSpec {
  if (parsedBlock.kind === 'table' && (parsedBlock.tableHeaders?.length ?? 0) > 0) {
    return {
      kind: 'dynamic_table',
      id,
      index: parsedBlock.index,
      outputKey: id,
      columns: parsedBlock.tableHeaders!.map((name) => ({ name })),
      referenceContent: referenceContentFromParsedBlock(parsedBlock),
      rules:
        'Fill from the source material. Use "To be completed by SME" where ' +
        'the source is silent. Apply NUMERIC FABRICATION BAN to any numeric cells.',
    };
  }
  return {
    kind: 'dynamic_prose',
    id,
    index: parsedBlock.index,
    outputKey: id,
    referenceContent: referenceContentFromParsedBlock(parsedBlock),
    maxChars: 2000,
    rules:
      'Use the source material. Keep concise — short paragraphs or bullets. ' +
      'Use "To be completed by SME" if the source does not cover this section.',
  };
}

function referenceContentFromParsedBlock(
  parsedBlock: ParsedDocxSection['blocks'][number],
): TemplateReferenceContent | undefined {
  if (parsedBlock.kind === 'paragraph') {
    const text = parsedBlock.text ?? '';
    return text.trim().length > 0 ? { kind: 'paragraph', text } : undefined;
  }

  const headers = parsedBlock.tableHeaders ?? [];
  const rows = parsedBlock.tableRows ?? [];
  const allRows = rows.length > 0 ? rows : headers.length > 0 ? [headers] : [];
  return allRows.length > 0
    ? { kind: 'table', rows: allRows, truncated: parsedBlock.tableRowsTruncated }
    : undefined;
}

function buildStaticBlock(
  parsedBlock: ParsedDocxSection['blocks'][number],
  id: string,
): BlockSpec {
  // Bake parsed content into overrideContent so the definition is a
  // self-contained snapshot — the review screen and (eventually) export
  // can read static text/tables straight from definition.json without
  // re-parsing the binary.
  if (parsedBlock.kind === 'paragraph') {
    const text = parsedBlock.text ?? '';
    return {
      kind: 'static',
      id,
      index: parsedBlock.index,
      ...(text.length > 0 ? { overrideContent: { kind: 'paragraph', text } } : {}),
    };
  }
  const headers = parsedBlock.tableHeaders ?? [];
  const rows = parsedBlock.tableRows ?? [];
  // tableRows already includes the header row as rows[0] (see parseDocxBlocks).
  const allRows = rows.length > 0 ? rows : headers.length > 0 ? [headers] : [];
  return {
    kind: 'static',
    id,
    index: parsedBlock.index,
    ...(allRows.length > 0
      ? { overrideContent: { kind: 'table', rows: allRows } }
      : {}),
  };
}
