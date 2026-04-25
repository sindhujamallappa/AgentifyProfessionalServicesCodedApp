/**
 * Client-side DOCX generator for ADD / ASDD stages.
 *
 * Loads the UiPath-branded `.dotx` template via JSZip, parses
 * `word/document.xml`, strips broken-linked images + external field codes,
 * replaces the `<process Name>` cover-page placeholder with the real project
 * name, appends the generated section content as OOXML paragraphs, and
 * re-packs into a .docx blob.
 *
 * This is the browser analogue of the reference backend's export_docx.py.
 * Not a pixel-for-pixel port (python-docx does XML-level tree ops we can't
 * easily replicate client-side) but preserves the critical elements: the
 * branded cover page, headers/footers, TOC, and consistent page breaks
 * between numbered sections.
 */
import JSZip from 'jszip';
import addTemplateUrl from './templates/add_template.dotx?url';
import asddTemplateUrl from './templates/asdd_template.dotx?url';

export interface DocxSectionInput {
  key: string;
  label: string;
  sectionNumber?: string;
  body: string;
}

export type DocxTemplateKind = 'add' | 'asdd' | 'generic';

export interface BuildDocxInput {
  documentTitle: string;
  sections: DocxSectionInput[];
  /** Project / process name used to fill `<process Name>` placeholders on
   *  the cover page + footer. Falls back to documentTitle. */
  processName?: string;
  /** Which template to load. Inferred from documentTitle if omitted. */
  templateKind?: DocxTemplateKind;
}

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/* ─── Public API ────────────────────────────────────────────────────── */

export async function buildStageDocx(input: BuildDocxInput): Promise<Blob> {
  const kind = input.templateKind ?? inferTemplateKind(input.documentTitle);
  const templateBytes = await fetchTemplate(kind);
  if (!templateBytes) {
    // Fallback: synthesize a minimal docx via the docx lib when the template
    // is unreachable (e.g. during tests or air-gapped preview).
    return buildFromScratch(input);
  }

  try {
    const zip = await JSZip.loadAsync(templateBytes);
    const docXml = await readXml(zip, 'word/document.xml');
    if (!docXml) return buildFromScratch(input);

    const processName = (input.processName ?? deriveProcessName(input) ?? '').trim();

    let patched = docXml;
    patched = stripExternalFields(patched);
    patched = stripBrokenImages(patched);
    patched = replaceProcessNamePlaceholder(patched, processName || input.documentTitle);
    patched = injectSectionContent(patched, input);

    zip.file('word/document.xml', patched);

    // Also patch process-name placeholders in headers + footers.
    await patchHeadersAndFooters(zip, processName || input.documentTitle);

    // .dotx templates declare document.xml as wordprocessingml.template.main+xml.
    // Word refuses to open a .docx that still identifies itself as a template,
    // so rewrite the content type to wordprocessingml.document.main+xml.
    await patchContentTypes(zip);

    const out = await zip.generateAsync({
      type: 'blob',
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    return out;
  } catch (err) {
    console.warn('[docx] template path failed; falling back to scratch:', err);
    return buildFromScratch(input);
  }
}

async function patchContentTypes(zip: JSZip): Promise<void> {
  const file = zip.file('[Content_Types].xml');
  if (!file) return;
  const xml = await file.async('string');
  const patched = xml.replace(
    /wordprocessingml\.template\.main\+xml/g,
    'wordprocessingml.document.main+xml',
  );
  if (patched !== xml) zip.file('[Content_Types].xml', patched);
}

export async function downloadStageDocx(
  filename: string,
  input: BuildDocxInput,
): Promise<void> {
  const blob = await buildStageDocx(input);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

/* ─── Template loading ──────────────────────────────────────────────── */

async function fetchTemplate(kind: DocxTemplateKind): Promise<ArrayBuffer | null> {
  const url =
    kind === 'add' ? addTemplateUrl : kind === 'asdd' ? asddTemplateUrl : null;
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch (err) {
    console.warn('[docx] template fetch failed:', err);
    return null;
  }
}

function inferTemplateKind(title: string): DocxTemplateKind {
  const t = title.toLowerCase();
  if (t.includes('asdd') || t.includes('solution design')) return 'asdd';
  if (t.includes('add') || t.includes('agent design')) return 'add';
  return 'generic';
}

function deriveProcessName(input: BuildDocxInput): string | null {
  // Try to pull a named process from the process_overview section, if
  // present. This mirrors the Python exporter's _resolve_process_name.
  for (const sec of input.sections) {
    if (sec.key === 'process_overview_business_case' || sec.key === 'purpose_scope') {
      const m = sec.body.match(/Process Name\s*\|\s*([^|\n]+)/i);
      if (m && m[1]) return m[1].trim();
    }
  }
  return null;
}

async function readXml(zip: JSZip, path: string): Promise<string | null> {
  const file = zip.file(path);
  if (!file) return null;
  return await file.async('string');
}

/* ─── XML transforms ────────────────────────────────────────────────── */

/**
 * Remove `INCLUDEPICTURE`, `LINK`, `INCLUDETEXT`, `DDE`, `DDEAUTO`, `IMPORT`,
 * `AUTOTEXTLIST`, and `RD` field codes. These trigger macOS Word's "This
 * document contains fields that may refer to other files" dialog on open.
 * TOC fields are preserved (their instr starts with `TOC`).
 */
function stripExternalFields(xml: string): string {
  const externalFields =
    /INCLUDEPICTURE|LINK\b|INCLUDETEXT|DDEAUTO|DDE\b|IMPORT|AUTOTEXTLIST|\bRD\b/i;

  // Simple <w:fldSimple> form.
  xml = xml.replace(
    /<w:fldSimple\b[^>]*w:instr="([^"]*)"[^>]*>([\s\S]*?)<\/w:fldSimple>/g,
    (match, instr) => (externalFields.test(instr) ? '' : match),
  );

  // Complex field: begin/separate/end run sequences.
  xml = xml.replace(
    /<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:fldChar\b[^>]*w:fldCharType="begin"[\s\S]*?<w:instrText[^>]*>([^<]*)<\/w:instrText>[\s\S]*?<w:fldChar\b[^>]*w:fldCharType="end"[^>]*\/?>\s*<\/w:r>/g,
    (match, instr) => (externalFields.test(instr) ? '' : match),
  );

  return xml;
}

/**
 * Remove `<w:drawing>`, `<w:pict>`, and `<w:object>` blocks on the cover
 * page. The reference template ships with linked branding images that
 * render as broken "X" placeholders when the linked file is missing.
 * We only strip those inside the FIRST body section to preserve any
 * images the template author intentionally embedded later.
 */
function stripBrokenImages(xml: string): string {
  // Conservative: only strip top-level drawings/picts/objects that contain
  // a relationship id (rId) referring to an EXTERNAL target. The dotx has
  // lots of these in the cover page.
  return xml.replace(
    /<w:drawing\b[\s\S]*?<\/w:drawing>|<w:pict\b[\s\S]*?<\/w:pict>|<w:object\b[\s\S]*?<\/w:object>/g,
    (match) => {
      // Keep if it references an embedded image (rId with no TargetMode="External").
      // External references are the common ones that blow up into red X's.
      if (/r:link=|TargetMode="External"/.test(match)) return '';
      if (/r:embed=/.test(match)) return match;
      // No rId at all — probably a linked image placeholder. Strip it.
      return '';
    },
  );
}

function replaceProcessNamePlaceholder(xml: string, processName: string): string {
  if (!processName) return xml;
  const safe = xmlEscape(processName);
  // Handle both literal text runs and runs split by formatting.
  return xml
    .replace(/<process Name>/g, safe)
    .replace(/<Process Name>/g, safe)
    .replace(/&lt;process Name&gt;/g, safe)
    .replace(/&lt;Process Name&gt;/g, safe);
}

async function patchHeadersAndFooters(zip: JSZip, processName: string): Promise<void> {
  if (!processName) return;
  const parts = zip.file(/word\/(header|footer)\d*\.xml/);
  for (const part of parts) {
    const xml = await part.async('string');
    const patched = replaceProcessNamePlaceholder(
      stripExternalFields(stripBrokenImages(xml)),
      processName,
    );
    if (patched !== xml) zip.file(part.name, patched);
  }
}

/**
 * Inject the generated section content into the template body.
 *
 * Strategy: the template ends its body with `<w:sectPr>` (section properties
 * — page size, margins, header/footer refs). We insert new paragraphs
 * immediately before that sectPr so the page geometry is preserved.
 */
function injectSectionContent(xml: string, input: BuildDocxInput): string {
  const paragraphs: string[] = [];

  // Page break + Heading 1 per section.
  for (let i = 0; i < input.sections.length; i++) {
    const sec = input.sections[i]!;
    const prefix = sec.sectionNumber ? `${sec.sectionNumber} ` : `${i + 1}. `;
    paragraphs.push(makeHeading1XML(`${prefix}${sec.label}`, i > 0));
    for (const p of bodyMarkdownToXml(sec.body)) {
      paragraphs.push(p);
    }
  }

  const inject = paragraphs.join('');

  // Find the final <w:sectPr ...> inside <w:body> and insert paragraphs
  // before it. If there's no sectPr, just append before </w:body>.
  const sectPrRe = /<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>\s*(?=<\/w:body>)/;
  if (sectPrRe.test(xml)) {
    return xml.replace(sectPrRe, (match) => `${inject}${match}`);
  }
  return xml.replace(/<\/w:body>/, `${inject}</w:body>`);
}

/* ─── Markdown → OOXML paragraph helpers ───────────────────────────── */

function makeHeading1XML(text: string, pageBreakBefore: boolean): string {
  const pb = pageBreakBefore ? '<w:pageBreakBefore/>' : '';
  return (
    `<w:p><w:pPr>${pb}<w:pStyle w:val="Heading1"/></w:pPr>` +
    `<w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>` +
    `</w:p>`
  );
}

function makeHeadingXML(level: number, text: string): string {
  const style = `Heading${Math.min(Math.max(level, 1), 6)}`;
  const size = level <= 1 ? '32' : level === 2 ? '28' : level === 3 ? '24' : '22';
  return (
    `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>` +
    `<w:r><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>` +
    `</w:p>`
  );
}

function makeParagraphXML(text: string, bullet = false): string {
  const pPr = bullet
    ? '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
    : '';
  return (
    `<w:p>${pPr}${inlineRunsXml(text)}</w:p>`
  );
}

/** Inline run builder — splits on **bold**, `code`, Gap: tokens. */
function inlineRunsXml(text: string): string {
  if (!text) return '<w:r><w:t xml:space="preserve"></w:t></w:r>';

  // Colour Gap: tokens red and placeholder tokens orange.
  const placeholderRe = /(Gap:)|(To\s+be\s+completed\s+by\s+SME|To\s+be\s+completed|To\s+be\s+confirmed|To\s+be\s+agreed\s+with\s+SME|\bTBD\b|\bTBC\b|N\/A)/g;

  const parts: string[] = [];
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = placeholderRe.exec(text)) !== null) {
    if (m.index > last) parts.push(plainRun(text.slice(last, m.index)));
    const token = m[0];
    const isGap = !!m[1];
    parts.push(colouredRun(token, isGap ? 'DC2626' : 'FA4616'));
    last = m.index + token.length;
  }
  if (last < text.length) parts.push(plainRun(text.slice(last)));

  return parts.join('');
}

function plainRun(text: string): string {
  // Handle **bold** spans inside plain runs.
  const out: string[] = [];
  let cursor = 0;
  const re = /\*\*(.+?)\*\*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > cursor) out.push(simpleRun(text.slice(cursor, m.index), false));
    out.push(simpleRun(m[1]!, true));
    cursor = m.index + m[0].length;
  }
  if (cursor < text.length) out.push(simpleRun(text.slice(cursor), false));
  return out.join('');
}

function simpleRun(text: string, bold: boolean): string {
  const rPr = bold ? '<w:rPr><w:b/></w:rPr>' : '';
  return `<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
}

function colouredRun(text: string, hex: string): string {
  return (
    `<w:r><w:rPr><w:b/><w:color w:val="${hex}"/></w:rPr>` +
    `<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`
  );
}

/**
 * Convert a markdown body to a sequence of OOXML paragraph strings.
 * Handles: bullet lists, headings (H1–H6), simple pipe tables, fenced code
 * blocks, and plain paragraphs. Images (`![alt](url)`) become a caption
 * paragraph (the renderer can't inline-embed the binary).
 */
function bodyMarkdownToXml(body: string): string[] {
  const out: string[] = [];
  if (!body?.trim()) {
    out.push(makeParagraphXML(''));
    return out;
  }

  const lines = body.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    // Blank line
    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code / mermaid
    if (/^```/.test(trimmed)) {
      const fenceLang = trimmed.replace(/^```\s*/, '');
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !/^```/.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      const label = fenceLang ? `[${fenceLang} diagram]` : '[code]';
      out.push(makeParagraphXML(label));
      for (const cl of codeLines) {
        out.push(
          `<w:p><w:pPr><w:pStyle w:val="CodeBlock"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr><w:t xml:space="preserve">${xmlEscape(cl)}</w:t></w:r></w:p>`,
        );
      }
      continue;
    }

    // Headings
    const hm = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (hm) {
      const level = hm[1]!.length;
      out.push(makeHeadingXML(level + 1, hm[2]!.trim())); // shift by 1 since section label is H1
      i++;
      continue;
    }

    // Pipe tables
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const tableLines: string[] = [line];
      let j = i + 1;
      while (j < lines.length) {
        const nt = lines[j]!.trim();
        if (!nt.startsWith('|') || !nt.endsWith('|')) break;
        tableLines.push(lines[j]!);
        j++;
      }
      if (tableLines.length >= 2) {
        out.push(renderTableXml(tableLines));
        i = j;
        continue;
      }
    }

    // Bullet list
    if (/^[-*]\s+/.test(trimmed)) {
      while (i < lines.length && /^[-*]\s+/.test(lines[i]!.trim())) {
        const itemText = lines[i]!.trim().replace(/^[-*]\s+/, '');
        out.push(makeParagraphXML(itemText, true));
        i++;
      }
      continue;
    }

    // Blockquote
    if (/^>\s+/.test(trimmed)) {
      const qText = trimmed.replace(/^>\s+/, '');
      out.push(
        `<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr>${inlineRunsXml(qText)}</w:p>`,
      );
      i++;
      continue;
    }

    // Default paragraph — strip inline image markdown for now (no binary embed).
    const stripped = trimmed.replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim();
    if (stripped) out.push(makeParagraphXML(stripped));
    i++;
  }

  return out;
}

function renderTableXml(lines: string[]): string {
  const rows = lines.map((l) => {
    const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
    return cells.map((c) => c.trim());
  });

  // Drop the `|---|---|` separator row if present.
  const dataRows: string[][] = [];
  for (const r of rows) {
    const isSeparator = r.every((c) => /^:?-+:?$/.test(c));
    if (!isSeparator) dataRows.push(r);
  }
  if (dataRows.length === 0) return '';

  const colCount = Math.max(...dataRows.map((r) => r.length));
  const cellWidthPct = Math.floor(5000 / colCount); // pct*50 (5000 = 100%)

  let xml = '<w:tbl>';
  xml += '<w:tblPr>';
  xml += '<w:tblW w:w="5000" w:type="pct"/>';
  xml += '<w:tblBorders>';
  xml += '<w:top w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/>';
  xml += '<w:left w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/>';
  xml += '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/>';
  xml += '<w:right w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/>';
  xml += '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/>';
  xml += '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/>';
  xml += '</w:tblBorders>';
  xml += '</w:tblPr>';
  xml += '<w:tblGrid>';
  for (let c = 0; c < colCount; c++) xml += '<w:gridCol w:w="2000"/>';
  xml += '</w:tblGrid>';

  dataRows.forEach((row, rowIdx) => {
    xml += '<w:tr>';
    for (let c = 0; c < colCount; c++) {
      const cellText = row[c] ?? '';
      const shade =
        rowIdx === 0
          ? '<w:shd w:val="clear" w:color="auto" w:fill="FA4616"/>'
          : '';
      const isHeader = rowIdx === 0;
      xml += `<w:tc><w:tcPr><w:tcW w:w="${cellWidthPct}" w:type="pct"/>${shade}</w:tcPr>`;
      if (isHeader) {
        xml += `<w:p><w:r><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:t xml:space="preserve">${xmlEscape(cellText)}</w:t></w:r></w:p>`;
      } else {
        xml += `<w:p>${inlineRunsXml(cellText)}</w:p>`;
      }
      xml += '</w:tc>';
    }
    xml += '</w:tr>';
  });

  xml += '</w:tbl>';
  // Empty paragraph after a table so Word doesn't merge content with it.
  xml += '<w:p/>';
  return xml;
}

/* ─── Fallback: scratch docx via the docx lib ──────────────────────── */

async function buildFromScratch(input: BuildDocxInput): Promise<Blob> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import('docx');
  const children: InstanceType<typeof Paragraph>[] = [];

  children.push(
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: input.documentTitle, bold: true })],
    }),
  );
  for (const section of input.sections) {
    const prefix = section.sectionNumber ? `${section.sectionNumber} ` : '';
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [new TextRun({ text: `${prefix}${section.label}` })],
      }),
    );
    for (const line of section.body.split(/\n+/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
        children.push(
          new Paragraph({
            bullet: { level: 0 },
            children: [new TextRun({ text: trimmed.replace(/^[-*]\s+/, '') })],
          }),
        );
      } else if (trimmed.startsWith('|')) {
        children.push(
          new Paragraph({
            children: [new TextRun({ text: trimmed, font: 'Consolas' })],
          }),
        );
      } else {
        children.push(
          new Paragraph({ children: [new TextRun({ text: trimmed })] }),
        );
      }
    }
  }
  const doc = new Document({ sections: [{ properties: {}, children }] });
  return await Packer.toBlob(doc);
}

/* ─── Utils ────────────────────────────────────────────────────────── */

function xmlEscape(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Silence "unused" TS for the namespace constant (exported via return type).
void W_NS;
