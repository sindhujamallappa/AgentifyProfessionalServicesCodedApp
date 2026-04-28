/**
 * Read a .docx Blob, walk its `word/document.xml` body, and extract every
 * top-level Heading (Heading1 / Heading2 / Heading3) paragraph. Used by
 * the Templates page when the COE uploads a new .docx — the result becomes
 * the section anchors of an auto-generated TemplateDefinition.
 *
 * This is a thin browser-side parser: load via JSZip, regex-walk the XML,
 * skip headings inside table cells. Same shape as `findBodyHeadings` in
 * src/export/docx.ts (kept separate to avoid a circular import between the
 * exporter and the templates feature).
 */
import JSZip from 'jszip';

export interface ParsedDocxHeading {
  level: 1 | 2 | 3;
  text: string;
}

const PARA_RE = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
// Match the canonical "Heading1" / "Heading2" / "Heading3" style names AND
// the space-separated "Heading 1" variant some templates ship with. We do
// NOT try to match localized style names (Titre1, Überschrift1, etc.) —
// those vary by Word UI language and are too risky to enumerate. Instead,
// if pStyle doesn't match we fall through to the outlineLvl signal below
// (Word sets `<w:outlineLvl w:val="0|1|2"/>` on heading-styled paragraphs
// regardless of the style's actual name).
const STYLE_RE = /<w:pStyle\s+w:val="Heading\s*([1-6])"/;
const OUTLINE_RE = /<w:outlineLvl\s+w:val="([0-9])"/;
const T_RE = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
const TBL_OPEN_RE = /<w:tbl\b[^>]*>/g;

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function findTableRanges(xml: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  TBL_OPEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TBL_OPEN_RE.exec(xml)) !== null) {
    const start = m.index;
    let depth = 1;
    const tagRe = /<w:tbl\b[^>]*>|<\/w:tbl>/g;
    tagRe.lastIndex = m.index + m[0].length;
    let cursor = tagRe.lastIndex;
    let tm: RegExpExecArray | null;
    while (depth > 0 && (tm = tagRe.exec(xml)) !== null) {
      cursor = tm.index + tm[0].length;
      if (tm[0].startsWith('</')) depth--;
      else depth++;
    }
    ranges.push([start, cursor]);
    TBL_OPEN_RE.lastIndex = cursor;
  }
  return ranges;
}

function isInsideTable(offset: number, ranges: Array<[number, number]>): boolean {
  for (const [s, e] of ranges) {
    if (offset < s) return false;
    if (offset < e) return true;
  }
  return false;
}

export async function parseDocxHeadings(
  blob: Blob,
): Promise<ParsedDocxHeading[]> {
  const buf = await blob.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);
  const docFile = zip.file('word/document.xml');
  if (!docFile) return [];
  const xml = await docFile.async('string');

  const bodyStart = xml.indexOf('<w:body>');
  const bodyEnd = xml.indexOf('</w:body>');
  if (bodyStart < 0 || bodyEnd < 0) return [];

  const tables = findTableRanges(xml);
  const headings: ParsedDocxHeading[] = [];
  PARA_RE.lastIndex = bodyStart;
  let m: RegExpExecArray | null;
  while ((m = PARA_RE.exec(xml)) !== null) {
    if (m.index >= bodyEnd) break;
    if (isInsideTable(m.index, tables)) continue;
    const sm = STYLE_RE.exec(m[0]);
    let lvl: number | null = null;
    if (sm) {
      lvl = parseInt(sm[1]!, 10);
    } else {
      // Fallback: outlineLvl. Word writes 0 for H1, 1 for H2, 2 for H3, …
      const om = OUTLINE_RE.exec(m[0]);
      if (om) lvl = parseInt(om[1]!, 10) + 1;
    }
    if (lvl === null || lvl < 1 || lvl > 3) continue;
    const parts: string[] = [];
    let tm: RegExpExecArray | null;
    T_RE.lastIndex = 0;
    while ((tm = T_RE.exec(m[0])) !== null) parts.push(tm[1]!);
    const text = decodeXmlEntities(parts.join('')).trim();
    if (!text) continue;
    headings.push({ level: lvl as 1 | 2 | 3, text });
  }
  return headings;
}
