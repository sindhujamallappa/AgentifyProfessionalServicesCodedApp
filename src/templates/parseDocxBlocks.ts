/**
 * Walk a .docx body and group its top-level paragraphs + tables under their
 * preceding heading. Used by the template authoring UI to render one card
 * per "block" so the COE can mark each as static or dynamic.
 *
 * The "block index" assigned here matches the position in
 * `SectionSpec.blocks[].index` so previously-saved definitions line up.
 */
import JSZip from 'jszip';

export interface ParsedDocxBlock {
  /** Position within the section in document order (0-based). */
  index: number;
  kind: 'paragraph' | 'table';
  /** Short preview — first few lines for paragraphs, "rows × cols" for tables. */
  preview: string;
  /** Verbatim plain text content for paragraphs (lets COE judge what's
   *  static boilerplate vs dynamic data). Empty for tables — preview
   *  conveys enough. */
  text: string;
  /** For tables: header row's cell text, cleaned. */
  tableHeaders?: string[];
  /** For tables: ALL rows' cell text (first row = headers). Capped at
   *  50 rows defensively. The editor preview is intentionally neutral —
   *  per-cell colour parsing was removed because Word stores cell shading
   *  across three places (inline shd, named tblStyle, table-style look)
   *  and resolving them all reliably wasn't worth the complexity. The
   *  EXPORT path uses the template's verbatim cell XML, so generated
   *  .docx keeps the original colours/borders/fonts. */
  tableRows?: string[][];
  /** True when tableRows was truncated (template had > 50 rows). */
  tableRowsTruncated?: boolean;
}

export interface ParsedDocxSection {
  heading: { text: string; level: 1 | 2 | 3 };
  blocks: ParsedDocxBlock[];
  /** True for a synthetic section that groups pre-heading content (typically
   *  the cover page — title, process-name placeholder, etc., all of which
   *  use Title/subtitle styles rather than HeadingN). Renderers should NOT
   *  count this toward outline numbering. */
  synthetic?: boolean;
}

const T_RE = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function paragraphText(xml: string): string {
  const parts: string[] = [];
  T_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = T_RE.exec(xml)) !== null) parts.push(m[1]!);
  return decodeXmlEntities(parts.join('')).trim();
}

function paragraphHeadingLevel(xml: string): 1 | 2 | 3 | null {
  // Match canonical "HeadingN" + space-variant "Heading N" style names.
  // Fall back to outlineLvl which Word emits on heading paragraphs even
  // when the style itself is renamed/customised (corporate templates, etc.).
  const styleMatch = /<w:pStyle\s+w:val="Heading\s*([1-6])"/.exec(xml);
  if (styleMatch) {
    const lvl = parseInt(styleMatch[1]!, 10);
    return lvl === 1 || lvl === 2 || lvl === 3 ? (lvl as 1 | 2 | 3) : null;
  }
  const outlineMatch = /<w:outlineLvl\s+w:val="([0-9])"/.exec(xml);
  if (outlineMatch) {
    const lvl = parseInt(outlineMatch[1]!, 10) + 1;
    return lvl === 1 || lvl === 2 || lvl === 3 ? (lvl as 1 | 2 | 3) : null;
  }
  return null;
}

function tableFirstRowCells(xml: string): string[] {
  const trMatch = /<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/.exec(xml);
  if (!trMatch) return [];
  const cells: string[] = [];
  const tcRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
  let cm: RegExpExecArray | null;
  while ((cm = tcRe.exec(trMatch[0])) !== null) {
    cells.push(paragraphText(cm[1]!));
  }
  return cells;
}

function tableRowCount(xml: string): number {
  const matches = xml.match(/<w:tr\b/g);
  return matches ? matches.length : 0;
}

const PREVIEW_ROW_CAP = 50;

/**
 * Walk every <w:tr> at the top level of a table and extract its cells'
 * plain text. Used to render the editor's neutral left-pane preview —
 * we deliberately do NOT capture per-cell styling here (the export path
 * uses the template's verbatim cell XML for fidelity instead). Capped
 * at PREVIEW_ROW_CAP rows so a pathological 200-row table doesn't kill
 * rendering perf; truncation is signalled back to the caller.
 */
function tableAllRows(xml: string): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  const trRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
  let trm: RegExpExecArray | null;
  let total = 0;
  while ((trm = trRe.exec(xml)) !== null) {
    total++;
    if (rows.length >= PREVIEW_ROW_CAP) continue;
    const cells: string[] = [];
    const tcRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    let cm: RegExpExecArray | null;
    while ((cm = tcRe.exec(trm[1]!)) !== null) {
      cells.push(paragraphText(cm[1]!));
    }
    rows.push(cells);
  }
  return { rows, truncated: total > rows.length };
}

/**
 * Whether `xml` at offset `i` starts the literal `<w:tbl` *table* opener,
 * not one of the many `<w:tblXxx>` element names (tblPr, tblGrid, tblW,
 * tblBorders, tblStyle, tblLook, tblInd, …). String matching `<w:tbl`
 * with `startsWith` / `indexOf` would falsely match those — and since
 * `</w:tblPr>` doesn't satisfy a `</w:tbl>` search, the depth tracker
 * gets stuck open and consumes the rest of the body as one giant table.
 */
function isTableOpenAt(xml: string, i: number): boolean {
  if (!xml.startsWith('<w:tbl', i)) return false;
  const next = xml.charCodeAt(i + 6);
  // After `<w:tbl`, a real opener is followed by whitespace or `>`.
  // tblPr / tblGrid / tblW etc. are followed by an alpha char.
  return next === 32 /* space */ || next === 62 /* > */ || next === 9 || next === 10 || next === 13;
}

/** Position of the next `<w:tbl` opener at/after `from`, or -1. */
function nextTableOpenIdx(xml: string, from: number): number {
  let cursor = from;
  while (true) {
    const idx = xml.indexOf('<w:tbl', cursor);
    if (idx < 0) return -1;
    if (isTableOpenAt(xml, idx)) return idx;
    // Skip past this fake match (it's <w:tblPr / <w:tblW / …) and keep looking.
    cursor = idx + 6;
  }
}

export async function parseDocxBlocks(blob: Blob): Promise<ParsedDocxSection[]> {
  const buf = await blob.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);
  const docFile = zip.file('word/document.xml');
  if (!docFile) return [];
  const xml = await docFile.async('string');

  const bodyStart = xml.indexOf('<w:body>');
  const bodyEnd = xml.indexOf('</w:body>');
  if (bodyStart < 0 || bodyEnd < 0) return [];

  // Walk top-level <w:p> and <w:tbl> in document order. We use a hand-
  // rolled scanner instead of a single regex to handle <w:tbl> depth-
  // tracking correctly (cells contain <w:p>, and tables can nest).
  //
  // Anything that appears BEFORE the first HeadingN paragraph is collected
  // into a synthetic "Cover Page" section so the COE can see and edit it
  // (cover pages typically use Title/subtitle styles, not Heading1, so the
  // outline walk would otherwise skip them entirely).
  const sections: ParsedDocxSection[] = [];
  const preamble: ParsedDocxSection = {
    heading: { text: 'Cover Page', level: 1 },
    blocks: [],
    synthetic: true,
  };
  let current: ParsedDocxSection | null = null;
  let blockIndex = 0;
  let preambleIndex = 0;
  // TOC capture: paragraphs styled as TOC1/TOC2/TOC3 are auto-generated by
  // Word at open time; they don't sit under any HeadingN. We collect a
  // contiguous run of them into a synthetic "Table of Contents" section
  // so the COE can see the TOC exists without having it leak into the
  // cover-page preamble.
  let tocLines: string[] = [];
  // Paragraph-merge buffer. We collect consecutive non-heading, non-TOC
  // paragraphs (including bullet/numbered list items) and flush them as
  // a SINGLE block when we hit a boundary (heading, table, end of body).
  // This keeps the editor card count manageable — a section's intro
  // prose + bullet list shows up as one editable block instead of N.
  // List items get a leading `- ` so the merged text reads as a markdown
  // list and renders correctly when the export pipeline starts honoring
  // overrideContent.
  let paragraphBuffer: Array<{ text: string; isList: boolean }> = [];
  const flushParagraphBuffer = () => {
    if (paragraphBuffer.length === 0) return;
    const lines = paragraphBuffer.map((p) =>
      p.isList ? `- ${p.text}` : p.text,
    );
    const merged = lines.join('\n');
    const target = current ?? preamble;
    const useIdx = current ? blockIndex : preambleIndex;
    target.blocks.push({
      index: useIdx,
      kind: 'paragraph',
      preview: merged.slice(0, 220) + (merged.length > 220 ? '…' : ''),
      text: merged,
    });
    if (current) blockIndex++;
    else preambleIndex++;
    paragraphBuffer = [];
  };
  const flushTocSection = () => {
    if (tocLines.length === 0) return;
    sections.push({
      heading: { text: 'Table of Contents', level: 1 },
      blocks: [
        {
          index: 0,
          kind: 'paragraph',
          preview: 'Table of Contents (auto-generated by Word — no edits needed)',
          text: tocLines.join('\n'),
        },
      ],
      synthetic: true,
    });
    tocLines = [];
  };

  let i = bodyStart + '<w:body>'.length;
  while (i < bodyEnd) {
    while (i < bodyEnd && /\s/.test(xml[i]!)) i++;
    if (i >= bodyEnd) break;

    if (isTableOpenAt(xml, i)) {
      // Depth-track to matching </w:tbl>. We use isTableOpenAt-aware lookups
      // so `<w:tblPr` / `<w:tblGrid` / `<w:tblW` / etc. don't get counted as
      // nested table openers (their closers don't satisfy `</w:tbl>` and
      // would leave the depth stuck > 0, causing the walker to swallow the
      // rest of the body as one giant table).
      let depth = 1;
      let j = xml.indexOf('>', i) + 1;
      while (depth > 0 && j < bodyEnd) {
        const o = nextTableOpenIdx(xml, j);
        const c = xml.indexOf('</w:tbl>', j);
        if (c < 0) break;
        if (o >= 0 && o < c) {
          depth++;
          j = xml.indexOf('>', o) + 1;
        } else {
          depth--;
          j = c + '</w:tbl>'.length;
        }
      }
      // Tables flush the pending paragraph group so the merged paragraph
      // block sits BEFORE the table in the editor (matches doc order).
      flushParagraphBuffer();
      const tableXml = xml.slice(i, j);
      const headers = tableFirstRowCells(tableXml);
      const rows = tableRowCount(tableXml);
      const cols = headers.length;
      const allRows = tableAllRows(tableXml);
      const targetSection = current ?? preamble;
      const useIdx = current ? blockIndex : preambleIndex;
      targetSection.blocks.push({
        index: useIdx,
        kind: 'table',
        preview: `Table — ${rows} row${rows === 1 ? '' : 's'} × ${cols} col${cols === 1 ? '' : 's'}`,
        text: '',
        tableHeaders: headers,
        tableRows: allRows.rows,
        tableRowsTruncated: allRows.truncated,
      });
      if (current) blockIndex++;
      else preambleIndex++;
      i = j;
    } else if (xml.startsWith('<w:p', i)) {
      // self-closing <w:p ... /> ?
      const closeAngle = xml.indexOf('>', i);
      const isSelfClosing = xml[closeAngle - 1] === '/';
      let end: number;
      if (isSelfClosing) {
        end = closeAngle + 1;
      } else {
        const closeIdx = xml.indexOf('</w:p>', closeAngle);
        if (closeIdx < 0) break;
        end = closeIdx + '</w:p>'.length;
      }
      const paraXml = xml.slice(i, end);
      const lvl = paragraphHeadingLevel(paraXml);
      const text = paragraphText(paraXml);
      const isToc = /<w:pStyle\s+w:val="TOC[0-9]+"/.test(paraXml);
      const isList = /<w:numPr\b/.test(paraXml);
      if (lvl !== null && text) {
        // Heading reached — flush any pending paragraph group so it gets
        // attributed to the OUTGOING section, not the new one. Then
        // close out the cover preamble + any pending TOC and open the
        // new heading-anchored section.
        flushParagraphBuffer();
        if (current === null && preamble.blocks.length > 0) {
          sections.push(preamble);
        }
        flushTocSection();
        current = { heading: { text, level: lvl }, blocks: [] };
        sections.push(current);
        blockIndex = 0;
      } else if (isToc && text) {
        flushParagraphBuffer();
        tocLines.push(text);
      } else if (text) {
        flushTocSection();
        // Buffer this paragraph; the group is flushed on the next
        // heading, table, or end-of-body so consecutive paragraphs
        // (including bullet/numbered list items) merge into ONE block.
        paragraphBuffer.push({ text, isList });
      }
      i = end;
    } else if (xml.startsWith('<w:sectPr', i)) {
      break;
    } else {
      // unknown content — skip to next <w: tag
      const nxt = xml.indexOf('<w:', i + 1);
      if (nxt < 0) break;
      i = nxt;
    }
  }

  // Final flushes — covers documents that end mid-paragraph-group, with
  // pending TOC entries, or before any heading (cover-page-only stub).
  flushParagraphBuffer();
  if (current === null && preamble.blocks.length > 0 && !sections.includes(preamble)) {
    sections.push(preamble);
  }
  flushTocSection();

  return sections;
}
