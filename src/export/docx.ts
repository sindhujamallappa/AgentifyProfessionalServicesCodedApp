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
import {
  defaultBucketContext,
  downloadArtifact,
  imageBucketPath,
} from '../uipath/buckets';
import { loadActiveTemplate, type ActiveTemplate } from '../uipath/dataAdapter';
import type { TemplateDefinition } from '../templates/types';
import { isDeletedSectionValue } from '../shared/sectionDeletion';
import {
  MERMAID_LIGHT,
  isRenderableMermaidBlock,
  looksLikeCompleteMermaidDiagram,
  sanitizeMermaid,
} from '../shared/mermaid';
import addTemplateUrl from './templates/add_template.docx?url';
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

  // Template-driven path: when the kind has an active Template row in Data
  // Fabric, fetch BOTH the binary AND the definition.json from the bucket
  // so the COE-uploaded template (not the bundled fallback) is used and the
  // splice's heading→key map is derived from the definition (not the
  // stage-specific legacy maps). When the bucket fetch fails or no active
  // template exists, ADD still has a bundled heading-map fallback; ASDD falls
  // back to simple append rendering against the bundled template.
  let active: ActiveTemplate | null = null;
  if (kind === 'add' || kind === 'asdd') {
    try {
      active = await loadActiveTemplate(kind);
    } catch (err) {
      console.warn('[docx] loadActiveTemplate failed; falling back to bundled', err);
    }
  }

  let templateBytes: ArrayBuffer | null = null;
  if (active) {
    try {
      const blob = await downloadArtifact(
        defaultBucketContext(),
        active.record.bucketTemplatePath,
      );
      templateBytes = await blob.arrayBuffer();
    } catch (err) {
      console.warn(
        `[docx] active template binary fetch failed (${active.record.bucketTemplatePath}); falling back to bundled`,
        err,
      );
    }
  }
  if (!templateBytes) {
    templateBytes = await fetchTemplate(kind);
  }
  if (!templateBytes) {
    // Fallback: synthesize a minimal docx via the docx lib when neither the
    // active nor bundled template is reachable (e.g. during tests or air-
    // gapped preview).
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
    // Pre-fetch every image:// referenced by section markdown, register it as
    // a relationship + media part in the zip, and hand the rendering passes a
    // map keyed by image:// URL so each `![alt](image://…)` gets swapped for
    // the corresponding inline <w:drawing>.
    const imageCtx = await embedImagesIntoZip(zip, input.sections);
    const diagramImages = await embedMermaidDiagramsIntoZip(zip, input.sections);
    const renderCtx: ImageRenderCtx = {
      ...imageCtx,
      mermaid: diagramImages,
    };
    if (active?.definition || kind === 'add') {
      // Template-aware path: uploaded ADD/ASDD templates have headings and
      // sample content already in place. Splice generated content into each
      // heading's scope rather than appending fresh sections at the end. ADD
      // keeps its legacy heading map as a bundled fallback.
      patched = replaceTemplateSections(
        patched,
        input,
        renderCtx,
        active?.definition,
        kind === 'add' ? ADD_HEADING_TO_KEY : undefined,
      );
    } else {
      patched = injectSectionContent(patched, input, renderCtx);
    }
    // Each top-level numbered section (§1, §2, §3, …) should start on its
    // own page. Sub-sections (§3.1, §5.2, …) flow inline on the same page
    // as their parent. We achieve this by adding <w:pageBreakBefore/> to
    // every Heading1 paragraph's <w:pPr> AFTER splicing — that way the
    // injection runs against the final structure (agent content already
    // in place) and isn't disturbed by the heading-walk in replaceTemplateSections.
    patched = injectH1PageBreaks(patched);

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
    if (isDeletedSectionValue(sec.body)) continue;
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
 * Template-aware section replacement for uploaded ADD / ASDD `.docx` templates.
 *
 * Uploaded templates ship with a heading hierarchy and sample content. Each
 * mapped heading is followed by content that we wipe and replace with the
 * generated output, while preserving the heading paragraph itself so TOC
 * bookmarks + numbering survive.
 *
 * The legacy ADD fallback still uses hardcoded heading keys. Active uploaded
 * templates use their TemplateDefinition instead.
 */
const ADD_HEADING_TO_KEY: Record<string, string> = {
  '2|Document Version History': 'document_version_history',
  '1|Process/Agentic Design Document Sign-Off': 'signoff',
  '2|Purpose of the Document': 'purpose',
  '2|Key Roles & Contacts': 'key_roles_contacts',
  '2|Objectives': 'objectives',
  '2|Minimum Prerequisites for Automation': 'prerequisites',
  '1|Process Overview and Business Case': 'process_overview_business_case',
  '2|Applications Used in the Process': 'applications_used',
  '2|As-Is Process Map': 'as_is_process_map',
  '2|Keystrokes Steps AS-IS': 'keystrokes_as_is',
  '2|Process Overview TO BE': 'process_overview_to_be',
  '2|To Be Functional process map': 'to_be_functional_map',
  '3|Functional requirements': 'functional_requirements',
  '3|Non-Functional requirements': 'non_functional_requirements',
  '3|Solution Input and Output Integration and contexts': 'solution_io_integration',
  '1|IxP Taxonomy': 'ixp_taxonomy',
  '1|Out of Scope for automation': 'out_of_scope',
  '2|Known Business Exceptions': 'known_business_exceptions',
  '2|Known Application / Technical exceptions': 'known_technical_exceptions',
  '2|Unknown exceptions': 'unknown_exceptions',
  '2|UAT Scope': 'uat_scope',
  '2|UAT Success Matrix': 'uat_success_matrix',
  '2|Continuous Improvement & Prompt Maintenance': 'continuous_improvement',
  '1|Reporting Requirements': 'reporting_requirements',
  '1|Risk Mitigation plan and Change Management Considerations': 'risk_mitigation',
  '2|Abbreviations': 'abbreviations',
};

type HeadingHit = { level: number; text: string; pStart: number; pEnd: number };

/**
 * Build a `${level}|${headingText}` → outputKey lookup from a template
 * definition. Mirrors the shape of the legacy `ADD_HEADING_TO_KEY` constant
 * so the splice walker can route either to data-driven or hardcoded maps
 * with no other code changes. We pick the FIRST dynamic block per section
 * (the one that anchors the heading); subsequent dynamic blocks under the
 * same heading aren't supported by the current splice strategy.
 */
function buildHeadingMapFromDefinition(
  def: TemplateDefinition,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const section of def.sections) {
    if (section.removed) continue;
    for (const block of section.blocks) {
      if (block.kind === 'static' || block.removed) continue;
      map[`${section.heading.level}|${section.heading.text}`] = block.outputKey;
      break;
    }
  }
  return map;
}

function buildStaticKeysByHeadingFromDefinition(
  def: TemplateDefinition,
): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const section of def.sections) {
    if (section.removed) continue;
    for (const block of section.blocks) {
      if (block.kind !== 'static' || block.removed) continue;
      const headingKey = `${section.heading.level}|${section.heading.text}`;
      const list = map[headingKey] ?? [];
      list.push(`${STATIC_SECTION_KEY_PREFIX}${block.id}`);
      map[headingKey] = list;
    }
  }
  return map;
}

function autoStaticKeysForHeading(
  contentByKey: Map<string, string>,
  hit: HeadingHit,
): string[] {
  const prefix = `${STATIC_SECTION_KEY_PREFIX}auto_${hit.level}_${hit.text}_`;
  return [...contentByKey.keys()]
    .filter((key) => key.startsWith(prefix))
    .sort((a, b) => {
      const ai = parseInt(a.slice(prefix.length), 10);
      const bi = parseInt(b.slice(prefix.length), 10);
      if (Number.isFinite(ai) && Number.isFinite(bi)) return ai - bi;
      return a.localeCompare(b);
    });
}

/** Per-column shell captured from a template data row — used to wrap a
 *  generated cell so width/shading/paragraph alignment all follow template. */
type CellShell = {
  tcPr: string;
  pPr: string;
  /** True when the template cell uses Word auto-numbering. */
  autoNumbered: boolean;
};

/**
 * Captured fragments from a template's existing example table for a section.
 * Used so generated tables inherit the template's exact column widths,
 * borders, indent, and header-row styling instead of our hardcoded defaults.
 */
type AddTableTpl = {
  /** Verbatim <w:tblPr>…</w:tblPr> — width, indent, borders, layout. */
  tblPr: string;
  /** Verbatim <w:tblGrid>…</w:tblGrid> — per-column dxa widths. */
  tblGrid: string;
  /** Verbatim first <w:tr>…</w:tr> — the header row (preserved as-is). */
  headerRow: string;
  /**
   * Per-row cell shells. Length 1 (uniform shading) or 2 (zebra striping).
   * Cycle by agent row index — rowShells[i % rowShells.length].
   */
  rowShells: CellShell[][];
  colCount: number;
};

/* ─── Image embedding ──────────────────────────────────────────────── */

type ResolvedImage = {
  rId: string;
  cxEmu: number; // intrinsic width
  cyEmu: number; // intrinsic height
  drawingId: number;
};

export type ImageRenderCtx = {
  /** image://JOB/FILE → rId + intrinsic size in EMUs. */
  resolved: Map<string, ResolvedImage>;
  /** Sanitized Mermaid source → rId + intrinsic size in EMUs. */
  mermaid?: Map<string, ResolvedImage>;
  /** Max width in EMUs the drawing should occupy at this call site. */
  maxWidthEmu: number;
};

// 9525 EMU = 1 px at 96 DPI; 914400 EMU = 1 inch.
const PX_TO_EMU = 9525;
const IMAGE_PARAGRAPH_MAX_EMU = 5_500_000; // ~5.7 in — fits Letter w/ 1.25" margins
const IMAGE_CELL_MAX_EMU = 1_400_000; // ~1.5 in — sane default for table cells
const A4_CONTENT_MAX_WIDTH_EMU = 5_700_000; // ~6.2 in — A4 portrait with standard margins
const A4_CONTENT_MAX_HEIGHT_EMU = 8_600_000; // ~9.4 in — leaves room for heading/caption
const MERMAID_RASTER_MAX_WIDTH = 1600;
const MERMAID_RASTER_MAX_HEIGHT = 2200;
const MERMAID_RASTER_SCALE = 2;
const MERMAID_FENCE_RE = /^\s*(```|~~~)/m;
const SVG_NS = 'http://www.w3.org/2000/svg';

const IMAGE_REF_IN_MARKDOWN =
  /!\[[^\]]*\]\((image:\/\/([^/\s)"']+)\/([^\s)"']+))\)/g;
const STATIC_SECTION_KEY_PREFIX = '__static__';

function imageMimeForExt(ext: string): string {
  switch (ext) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    case 'bmp': return 'image/bmp';
    case 'svg': return 'image/svg+xml';
    default: return 'application/octet-stream';
  }
}

async function readImagePixelDims(
  blob: Blob,
): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(blob);
  try {
    const dims = await new Promise<{ width: number; height: number }>(
      (resolve, reject) => {
        const img = new Image();
        img.onload = () =>
          resolve({ width: img.naturalWidth, height: img.naturalHeight });
        img.onerror = (e) => reject(e);
        img.src = url;
      },
    );
    return dims;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Walk every section's markdown, fetch each unique `image://` reference once,
 * register it as a relationship + media part in the zip, and return a map the
 * rendering pass uses to swap markdown image syntax for an inline drawing.
 *
 * Failures are logged + skipped — a missing screenshot leaves the surrounding
 * cell blank rather than aborting the whole export.
 */
async function embedImagesIntoZip(
  zip: JSZip,
  sections: ReadonlyArray<DocxSectionInput>,
): Promise<ImageRenderCtx> {
  const refs = new Map<string, { jobId: string; filename: string }>();
  for (const sec of sections) {
    if (!sec.body || !sec.body.includes('image://')) continue;
    let m: RegExpExecArray | null;
    IMAGE_REF_IN_MARKDOWN.lastIndex = 0;
    while ((m = IMAGE_REF_IN_MARKDOWN.exec(sec.body)) !== null) {
      refs.set(m[1]!, { jobId: m[2]!, filename: m[3]! });
    }
  }
  const empty: ImageRenderCtx = {
    resolved: new Map(),
    maxWidthEmu: IMAGE_PARAGRAPH_MAX_EMU,
  };
  if (refs.size === 0) return empty;

  // Bump rId / image{N} counters past whatever the template already uses,
  // so new entries can't collide with the cover-page logo rels (even though
  // stripBrokenImages removes the drawings, the rels stay).
  const relsFile = zip.file('word/_rels/document.xml.rels');
  if (!relsFile) return empty;
  const relsXml = await relsFile.async('string');
  const existingRIds = [...relsXml.matchAll(/Id="rId(\d+)"/g)].map((m) =>
    parseInt(m[1]!, 10),
  );
  const existingImageNums = [
    ...relsXml.matchAll(/Target="media\/image(\d+)\./g),
  ].map((m) => parseInt(m[1]!, 10));
  let nextRId = (existingRIds.length ? Math.max(...existingRIds) : 0) + 1;
  let nextImageNum =
    (existingImageNums.length ? Math.max(...existingImageNums) : 0) + 1;
  let nextDrawingId = 1000;

  const resolved = new Map<string, ResolvedImage>();
  const newRelEntries: string[] = [];
  const usedExts = new Set<string>();
  const ctx = defaultBucketContext();

  await Promise.all(
    [...refs.entries()].map(async ([url, { jobId, filename }]) => {
      try {
        const blob = await downloadArtifact(ctx, imageBucketPath(jobId, filename));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const { width, height } = await readImagePixelDims(blob);
        // The template path serialises map population, so allocating ids
        // outside the parallel section is safe — no concurrent increments.
        const rIdNum = nextRId++;
        const imageNum = nextImageNum++;
        const drawingId = nextDrawingId++;
        const ext = (filename.split('.').pop() ?? 'png').toLowerCase();
        usedExts.add(ext);

        const mediaPath = `word/media/image${imageNum}.${ext}`;
        zip.file(mediaPath, bytes);

        newRelEntries.push(
          `<Relationship Id="rId${rIdNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${imageNum}.${ext}"/>`,
        );
        resolved.set(url, {
          rId: `rId${rIdNum}`,
          cxEmu: width * PX_TO_EMU,
          cyEmu: height * PX_TO_EMU,
          drawingId,
        });
      } catch (err) {
        console.warn('[docx] image embed failed', url, err);
      }
    }),
  );

  if (newRelEntries.length > 0) {
    const patchedRels = relsXml.replace(
      /<\/Relationships>\s*$/,
      newRelEntries.join('') + '</Relationships>',
    );
    zip.file('word/_rels/document.xml.rels', patchedRels);
  }
  await ensureImageContentTypes(zip, usedExts);

  return { resolved, maxWidthEmu: IMAGE_PARAGRAPH_MAX_EMU };
}

function mermaidDiagramKey(source: string): string {
  return sanitizeMermaid(source);
}

function collectMermaidDiagramSources(
  sections: ReadonlyArray<DocxSectionInput>,
): Map<string, string> {
  const diagrams = new Map<string, string>();
  for (const sec of sections) {
    if (!sec.body || isDeletedSectionValue(sec.body)) continue;

    const wholeBodyKey = mermaidDiagramKey(sec.body);
    if (!MERMAID_FENCE_RE.test(sec.body) && looksLikeCompleteMermaidDiagram(wholeBodyKey)) {
      diagrams.set(wholeBodyKey, wholeBodyKey);
    }

    const lines = sec.body.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const trimmed = lines[i]!.trim();
      const fenceMatch = /^(```|~~~)\s*(.*)$/.exec(trimmed);
      if (!fenceMatch) {
        i++;
        continue;
      }

      const fenceMarker = fenceMatch[1]!;
      const fenceLang = fenceMatch[2]!.trim();
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i]!.trim().startsWith(fenceMarker)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;

      const code = codeLines.join('\n');
      if (!isRenderableMermaidBlock(code, fenceLang)) continue;
      const key = mermaidDiagramKey(code);
      if (key.trim()) diagrams.set(key, key);
    }
  }
  return diagrams;
}

async function embedMermaidDiagramsIntoZip(
  zip: JSZip,
  sections: ReadonlyArray<DocxSectionInput>,
): Promise<Map<string, ResolvedImage>> {
  const diagrams = collectMermaidDiagramSources(sections);
  const resolved = new Map<string, ResolvedImage>();
  if (diagrams.size === 0) return resolved;

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    console.warn('[docx] Mermaid export requires browser rendering; using code fallback');
    return resolved;
  }

  const relsFile = zip.file('word/_rels/document.xml.rels');
  if (!relsFile) return resolved;
  const relsXml = await relsFile.async('string');
  const existingRIds = [...relsXml.matchAll(/Id="rId(\d+)"/g)].map((m) =>
    parseInt(m[1]!, 10),
  );
  const existingImageNums = [
    ...relsXml.matchAll(/Target="media\/image(\d+)\./g),
  ].map((m) => parseInt(m[1]!, 10));
  let nextRId = (existingRIds.length ? Math.max(...existingRIds) : 0) + 1;
  let nextImageNum =
    (existingImageNums.length ? Math.max(...existingImageNums) : 0) + 1;
  let nextDrawingId = 5000;

  const newRelEntries: string[] = [];
  const usedExts = new Set<string>();

  for (const [key, source] of diagrams.entries()) {
    try {
      const rendered = await renderMermaidImage(source);
      const rIdNum = nextRId++;
      const imageNum = nextImageNum++;
      const drawingId = nextDrawingId++;

      const mediaPath = `word/media/image${imageNum}.${rendered.ext}`;
      zip.file(mediaPath, rendered.bytes);
      usedExts.add(rendered.ext);

      newRelEntries.push(
        `<Relationship Id="rId${rIdNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${imageNum}.${rendered.ext}"/>`,
      );
      resolved.set(key, {
        rId: `rId${rIdNum}`,
        cxEmu: rendered.width * PX_TO_EMU,
        cyEmu: rendered.height * PX_TO_EMU,
        drawingId,
      });
    } catch (err) {
      console.warn('[docx] Mermaid diagram embed failed; using code fallback', err);
    }
  }

  if (newRelEntries.length > 0) {
    const patchedRels = relsXml.replace(
      /<\/Relationships>\s*$/,
      newRelEntries.join('') + '</Relationships>',
    );
    zip.file('word/_rels/document.xml.rels', patchedRels);
  }
  await ensureImageContentTypes(zip, usedExts);

  return resolved;
}

type MermaidRenderedImage = {
  bytes: Uint8Array;
  ext: 'png' | 'svg';
  width: number;
  height: number;
};

let mermaidExportRenderCounter = 0;

async function renderMermaidImage(source: string): Promise<MermaidRenderedImage> {
  const mod = await import('mermaid');
  mod.default.initialize({
    startOnLoad: false,
    theme: 'base',
    themeVariables: MERMAID_LIGHT,
    securityLevel: 'loose',
    htmlLabels: false,
    flowchart: { curve: 'basis', padding: 16, htmlLabels: false },
  });

  const renderId = `docx-mermaid-${++mermaidExportRenderCounter}-${Date.now()}`;
  try {
    await mod.default.parse(source);
    const { svg } = await mod.default.render(renderId, source);
    try {
      return { ...(await svgToPngBytes(svg)), ext: 'png' };
    } catch (err) {
      console.warn('[docx] Mermaid PNG rasterization failed; embedding SVG', err);
      const svgSource = prepareSvgForDocx(svg);
      const parsedSize = parseSvgSize(svgSource);
      const size = constrainMermaidSize(parsedSize.width, parsedSize.height);
      return {
        bytes: new TextEncoder().encode(svgSource),
        ext: 'svg',
        width: size.width,
        height: size.height,
      };
    }
  } finally {
    const stale = document.getElementById(renderId);
    if (stale) stale.remove();
  }
}

async function svgToPngBytes(svg: string): Promise<Omit<MermaidRenderedImage, 'ext'>> {
  const svgSource = prepareSvgForDocx(svg);
  const fallbackSize = parseSvgSize(svgSource);
  const blob = new Blob([svgSource], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const rawWidth = img.naturalWidth || fallbackSize.width;
    const rawHeight = img.naturalHeight || fallbackSize.height;
    const { width, height } = constrainMermaidSize(rawWidth, rawHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * MERMAID_RASTER_SCALE));
    canvas.height = Math.max(1, Math.round(height * MERMAID_RASTER_SCALE));

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(
      MERMAID_RASTER_SCALE,
      0,
      0,
      MERMAID_RASTER_SCALE,
      0,
      0,
    );
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((out) => {
        if (out) resolve(out);
        else reject(new Error('Canvas PNG encoding failed'));
      }, 'image/png');
    });
    return {
      bytes: new Uint8Array(await pngBlob.arrayBuffer()),
      width,
      height,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function ensureSvgNamespace(svg: string): string {
  return svg.replace(
    /<svg\b(?![^>]*\sxmlns=)/i,
    '<svg xmlns="http://www.w3.org/2000/svg"',
  );
}

function prepareSvgForDocx(svg: string): string {
  let out = inlineForeignObjectLabels(ensureSvgNamespace(svg));
  const background =
    '<rect x="0" y="0" width="100%" height="100%" fill="#ffffff"/>';
  if (!/<rect\b[^>]*fill="#ffffff"/i.test(out)) {
    out = out.replace(/<svg\b[^>]*>/i, (open) => `${open}${background}`);
  }
  const exportStyle = `
<style>
text, tspan, .label, .nodeLabel, .edgeLabel, .messageText, .loopText, .noteText {
  fill: #11213D !important;
  color: #11213D !important;
}
foreignObject, foreignObject * {
  color: #11213D !important;
}
path, line, .edgePath path, .flowchart-link {
  stroke: #3C4858 !important;
}
.edgeLabel rect, .labelBkg {
  fill: #ffffff !important;
}
</style>`;
  return out.replace(/<\/svg>\s*$/i, `${exportStyle}</svg>`);
}

function inlineForeignObjectLabels(svg: string): string {
  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') {
    return svg;
  }

  try {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return svg;

    const foreignObjects = Array.from(doc.getElementsByTagName('foreignObject'));
    for (const fo of foreignObjects) {
      const label = cleanSvgLabelText(fo.textContent ?? '');
      const parent = fo.parentNode;
      if (!parent) continue;

      if (label) {
        const x = readSvgElementNumber(fo, 'x', 0);
        const y = readSvgElementNumber(fo, 'y', 0);
        const width = readSvgElementNumber(fo, 'width', 120);
        const height = readSvgElementNumber(fo, 'height', 40);
        const fontSize = width < 85 ? 9 : width < 140 ? 10 : 12;
        const lines = wrapSvgLabel(
          label,
          Math.max(8, Math.floor(width / (fontSize * 0.58))),
          Math.max(1, Math.min(3, Math.floor(height / (fontSize * 1.15)))),
        );
        const text = doc.createElementNS(SVG_NS, 'text');
        const cx = x + width / 2;
        const cy = y + height / 2;
        text.setAttribute('x', formatSvgNumber(cx));
        text.setAttribute('y', formatSvgNumber(cy));
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('dominant-baseline', 'middle');
        text.setAttribute('font-family', 'Arial, Helvetica, sans-serif');
        text.setAttribute('font-size', String(fontSize));
        text.setAttribute('font-weight', '600');
        text.setAttribute('fill', '#11213D');
        text.setAttribute(
          'style',
          `fill:#11213D;color:#11213D;font-family:Arial, Helvetica, sans-serif;font-size:${fontSize}px;font-weight:600;`,
        );

        const lineHeight = 1.15;
        lines.forEach((line, index) => {
          const tspan = doc.createElementNS(SVG_NS, 'tspan');
          tspan.setAttribute('x', formatSvgNumber(cx));
          tspan.setAttribute(
            'dy',
            index === 0
              ? `${formatSvgNumber(-((lines.length - 1) * lineHeight) / 2)}em`
              : `${lineHeight}em`,
          );
          tspan.textContent = line;
          text.appendChild(tspan);
        });

        parent.insertBefore(text, fo);
      }
      parent.removeChild(fo);
    }

    return new XMLSerializer().serializeToString(doc);
  } catch (err) {
    console.warn('[docx] Mermaid SVG label conversion failed; using original SVG', err);
    return svg;
  }
}

function readSvgElementNumber(el: Element, attr: string, fallback: number): number {
  const value = Number.parseFloat(el.getAttribute(attr) ?? '');
  return Number.isFinite(value) ? value : fallback;
}

function cleanSvgLabelText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'](.+)["']$/, '$1');
}

function wrapSvgLabel(label: string, maxChars: number, maxLines: number): string[] {
  const words = label.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxChars || !current) {
      current = next;
      continue;
    }
    lines.push(current);
    current = word;
    if (lines.length >= maxLines) break;
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === 0) lines.push(label.slice(0, maxChars));

  const consumed = lines.join(' ').length;
  if (consumed < label.length && lines.length > 0) {
    const last = lines[lines.length - 1]!;
    lines[lines.length - 1] =
      last.length > maxChars - 1
        ? `${last.slice(0, Math.max(1, maxChars - 1))}...`
        : `${last}...`;
  }

  return lines;
}

function formatSvgNumber(value: number): string {
  return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '0';
}

function parseSvgSize(svg: string): { width: number; height: number } {
  const attrs = /<svg\b([^>]*)>/i.exec(svg)?.[1] ?? '';
  const attrWidth = readSvgNumericAttr(attrs, 'width');
  const attrHeight = readSvgNumericAttr(attrs, 'height');
  const viewBox = /\bviewBox=(["'])([^"']+)\1/i.exec(attrs)?.[2];
  const viewBoxNums = viewBox
    ?.trim()
    .split(/[\s,]+/)
    .map((part) => Number(part));
  const viewBoxWidth =
    viewBoxNums && viewBoxNums.length >= 4 && Number.isFinite(viewBoxNums[2])
      ? viewBoxNums[2]!
      : null;
  const viewBoxHeight =
    viewBoxNums && viewBoxNums.length >= 4 && Number.isFinite(viewBoxNums[3])
      ? viewBoxNums[3]!
      : null;

  return {
    width: Math.max(1, Math.round(attrWidth ?? viewBoxWidth ?? 1200)),
    height: Math.max(1, Math.round(attrHeight ?? viewBoxHeight ?? 675)),
  };
}

function readSvgNumericAttr(attrs: string, name: string): number | null {
  const match = new RegExp(`\\b${name}=(["'])([^"']+)\\1`, 'i').exec(attrs);
  const raw = match?.[2];
  if (!raw || raw.includes('%')) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function constrainMermaidSize(
  width: number,
  height: number,
): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  const scale = Math.min(
    1,
    MERMAID_RASTER_MAX_WIDTH / safeWidth,
    MERMAID_RASTER_MAX_HEIGHT / safeHeight,
  );
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (event) => reject(event);
    img.src = url;
  });
}

async function ensureImageContentTypes(
  zip: JSZip,
  exts: Set<string>,
): Promise<void> {
  if (exts.size === 0) return;
  const file = zip.file('[Content_Types].xml');
  if (!file) return;
  const xml = await file.async('string');
  let updated = xml;
  for (const ext of exts) {
    if (new RegExp(`<Default\\s+Extension="${ext}"`, 'i').test(updated)) continue;
    updated = updated.replace(
      /<\/Types>\s*$/,
      `<Default Extension="${ext}" ContentType="${imageMimeForExt(ext)}"/></Types>`,
    );
  }
  if (updated !== xml) zip.file('[Content_Types].xml', updated);
}

function makeDrawingRunXml(
  img: ResolvedImage,
  altText: string,
  maxWidthEmu: number,
  maxHeightEmu = Number.POSITIVE_INFINITY,
): string {
  const { cx, cy } = constrainDrawingEmu(img, maxWidthEmu, maxHeightEmu);
  const id = img.drawingId;
  const safeAlt = xmlEscape(altText || `Image ${id}`);
  // The template's <w:document> root declares `wp` and `r` but NOT `a`
  // (drawingml main) or `pic` (drawingml picture). Declare both on the
  // inline element so every descendant — including <a:graphicFrameLocks>
  // which sits before <a:graphic> — has the prefixes in scope. Without
  // these, Word/macOS Word fails to open the file with the generic
  // "Word experienced an error" dialog (parse error: unbound prefix).
  return (
    `<w:r><w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0" ` +
    `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${id}" name="Picture ${id}" descr="${safeAlt}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic>` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic>` +
    `<pic:nvPicPr>` +
    `<pic:cNvPr id="${id}" name="Picture ${id}" descr="${safeAlt}"/>` +
    `<pic:cNvPicPr/>` +
    `</pic:nvPicPr>` +
    `<pic:blipFill>` +
    `<a:blip r:embed="${img.rId}"/>` +
    `<a:stretch><a:fillRect/></a:stretch>` +
    `</pic:blipFill>` +
    `<pic:spPr>` +
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `</pic:spPr>` +
    `</pic:pic>` +
    `</a:graphicData>` +
    `</a:graphic>` +
    `</wp:inline>` +
    `</w:drawing></w:r>`
  );
}

function constrainDrawingEmu(
  img: ResolvedImage,
  maxWidthEmu: number,
  maxHeightEmu = Number.POSITIVE_INFINITY,
): { cx: number; cy: number } {
  const widthScale =
    img.cxEmu > maxWidthEmu && img.cxEmu > 0 ? maxWidthEmu / img.cxEmu : 1;
  const heightScale =
    img.cyEmu > maxHeightEmu && img.cyEmu > 0 ? maxHeightEmu / img.cyEmu : 1;
  const scale = Math.min(1, widthScale, heightScale);
  return {
    cx: Math.max(1, Math.round(img.cxEmu * scale)),
    cy: Math.max(1, Math.round(img.cyEmu * scale)),
  };
}

function makeCenteredDrawingParagraphXml(
  img: ResolvedImage,
  altText: string,
  maxWidthEmu: number,
  maxHeightEmu: number,
): string {
  return (
    `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>` +
    makeDrawingRunXml(img, altText, maxWidthEmu, maxHeightEmu) +
    `</w:p>`
  );
}

/**
 * Force every `<w:r>` inside `xml` to use the given font size (in half-points
 * — so 20 = 10pt, 16 = 8pt). If a run already has an `<w:rPr>`, we replace
 * any existing `<w:sz>` and append one if missing; if the run has no `<w:rPr>`,
 * we inject a minimal one. Used to enforce consistent table font sizing
 * regardless of what the template's runs originally specified.
 */
function applyRunFontSize(xml: string, halfPoints: number): string {
  const sizeTag = `<w:sz w:val="${halfPoints}"/><w:szCs w:val="${halfPoints}"/>`;
  return xml.replace(
    /<w:r\b([^>]*)>([\s\S]*?)<\/w:r>/g,
    (_match, attrs: string, inner: string) => {
      const rPrMatch = /<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/.exec(inner);
      if (rPrMatch) {
        // Strip any existing <w:sz>/<w:szCs>, then append our values just
        // before </w:rPr> so they win.
        const cleaned = rPrMatch[0]
          .replace(/<w:sz\s+[^/]*\/>/g, '')
          .replace(/<w:szCs\s+[^/]*\/>/g, '');
        const updated = cleaned.replace(/<\/w:rPr>$/, `${sizeTag}</w:rPr>`);
        return `<w:r${attrs}>${inner.replace(rPrMatch[0], updated)}</w:r>`;
      }
      return `<w:r${attrs}><w:rPr>${sizeTag}</w:rPr>${inner}</w:r>`;
    },
  );
}

const TABLE_HEADER_FONT_HP = 20; // 10pt
const TABLE_BODY_FONT_HP = 16; // 8pt

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

// Find every <w:tbl>…</w:tbl> range in document order with depth tracking
// (OOXML allows nested tables in cells, so a non-greedy regex isn't safe).
// Used to skip Heading-styled paragraphs that live inside table cells —
// none in the current template, but the guard is cheap.
function findTableRanges(xml: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const openRe = /<w:tbl\b[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(xml)) !== null) {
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
    openRe.lastIndex = cursor;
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

/**
 * Find the first <w:tbl>…</w:tbl> in xml[from, to) and capture its tblPr,
 * tblGrid, header row, and per-column tcPr from a representative data row.
 * Also returns the absolute offset of the table's `<w:tbl>` opening so the
 * caller can splice from the table (preserving intro paragraphs above it)
 * rather than from the heading's end (which wipes the intro too).
 *
 * Returns undefined when the section has no template table (e.g. prose-only
 * sections like Purpose, or mermaid-only sections like the process maps),
 * which falls back to default-styled rendering with the section fully wiped.
 */
function extractFirstSectionTable(
  xml: string,
  from: number,
  to: number,
): { tpl: AddTableTpl; absStart: number } | undefined {
  const slice = xml.slice(from, to);
  const openMatch = /<w:tbl\b[^>]*>/.exec(slice);
  if (!openMatch) return undefined;
  const tblStart = openMatch.index;
  const absStart = from + tblStart;

  // Walk to matching </w:tbl> with depth tracking (tables can nest).
  let depth = 1;
  const tagRe = /<w:tbl\b[^>]*>|<\/w:tbl>/g;
  tagRe.lastIndex = tblStart + openMatch[0].length;
  let cursor = tagRe.lastIndex;
  let tm: RegExpExecArray | null;
  while (depth > 0 && (tm = tagRe.exec(slice)) !== null) {
    cursor = tm.index + tm[0].length;
    if (tm[0].startsWith('</')) depth--;
    else depth++;
  }
  if (depth !== 0) return undefined;
  const tblXml = slice.slice(tblStart, cursor);

  const tblPr = /<w:tblPr\b[^>]*>[\s\S]*?<\/w:tblPr>/.exec(tblXml);
  const tblGrid = /<w:tblGrid\b[^>]*>[\s\S]*?<\/w:tblGrid>/.exec(tblXml);
  if (!tblPr || !tblGrid) return undefined;

  // Capture rows (top-level only — depth tracking matters because cells
  // contain nested <w:tr> only inside nested tables, which is rare here).
  const rows: string[] = [];
  const rowRe = /<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(tblXml)) !== null) rows.push(rm[0]);
  if (rows.length === 0) return undefined;

  const headerRow = rows[0]!;
  // Visible column count = number of <w:tc> elements in the header row.
  // We CANNOT use the count of <w:gridCol> in <w:tblGrid> here: some
  // template tables have a tblGrid with more grid columns than visible
  // cells because one cell uses <w:gridSpan w:val="2"/> to span two
  // logical grid columns. The signoff table is the canonical example —
  // 7 gridCols but 6 visible header cells. Using gridCol count made
  // colCount mismatch the agent's 6-column markdown and fell back to
  // default styling instead of the template path.
  const colCount = (headerRow.match(/<w:tc\b/g) || []).length;
  if (colCount === 0) return undefined;
  // Capture up to three data rows so we can:
  //   1. Use rows[1]'s shell for the agent's FIRST data row only — it
  //      typically carries the decorative top-border strip that templates
  //      place between header and first data row.
  //   2. Use rows[2] / rows[3] shells for zebra cycling on subsequent rows
  //      — these are pure data rows without the strip.
  // Falls back to the header row if the template has no data rows at all
  // (uncommon — almost every example table ships at least one example row).
  const sourceRows = ([rows[1], rows[2], rows[3]].filter(Boolean) as string[]);
  if (sourceRows.length === 0) sourceRows.push(rows[0]!);
  const rowShells: CellShell[][] = sourceRows.map((rowXml) => {
    const tcRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    const shells: CellShell[] = [];
    let cm: RegExpExecArray | null;
    while ((cm = tcRe.exec(rowXml)) !== null) {
      const inner = cm[1]!;
      const tcPr = /<w:tcPr\b[^>]*>[\s\S]*?<\/w:tcPr>/.exec(inner)?.[0] ?? '';
      // First <w:p>'s <w:pPr> — preserves alignment, indent, paragraph style.
      const firstPInner = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/.exec(inner)?.[1] ?? '';
      const pPr = /<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/.exec(firstPInner)?.[0] ?? '';
      shells.push({ tcPr, pPr, autoNumbered: /<w:numPr\b/.test(inner) });
    }
    return shells;
  });

  return {
    tpl: { tblPr: tblPr[0], tblGrid: tblGrid[0], headerRow, rowShells, colCount },
    absStart,
  };
}

/**
 * Inject `<w:pageBreakBefore/>` into every Heading1 paragraph's `<w:pPr>` so
 * each top-level numbered section starts on its own page. Skips the first
 * Heading1 (it sits right after the cover page + TOC, which already do their
 * own section/page breaks — adding one here would leave a blank page). Also
 * skips Heading1 paragraphs inside table cells, where a page-break makes no
 * sense. If the template already has a hard page boundary immediately before a
 * Heading1, any duplicate `<w:pageBreakBefore/>` is removed so Word does not
 * insert an empty page.
 */
function injectH1PageBreaks(xml: string): string {
  const tables = findTableRanges(xml);
  let firstH1Seen = false;
  const blocks = collectBodyFlowBlocks(xml, tables);
  const replacements: Array<{ start: number; end: number; xml: string }> = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (block.type !== 'p') continue;
    if (!/<w:pStyle\s+w:val="Heading1"/.test(block.xml)) continue;

    const hasPageBreakBefore = /<w:pageBreakBefore\b/.test(block.xml);
    const alreadySeparated = hasHardPageBoundaryBefore(blocks, i);
    let next = block.xml;

    if (alreadySeparated && hasPageBreakBefore) {
      next = removePageBreakBefore(next);
    } else if (!firstH1Seen && !hasPageBreakBefore) {
      // First top-level section normally follows the cover/TOC boundary.
    } else if (!hasPageBreakBefore && !alreadySeparated) {
      // <w:pStyle> always lives inside <w:pPr>, so a Heading1 paragraph is
      // guaranteed to have a <w:pPr> opening we can prepend into.
      next = next.replace(
        /<w:pPr\b[^>]*>/,
        (pPrOpen) => `${pPrOpen}<w:pageBreakBefore/>`,
      );
    }

    firstH1Seen = true;
    if (next !== block.xml) replacements.push({ start: block.start, end: block.end, xml: next });
  }

  return applyXmlReplacements(xml, replacements);
}

type BodyFlowBlock = {
  type: 'p' | 'tbl';
  start: number;
  end: number;
  xml: string;
};

function collectBodyFlowBlocks(xml: string, tables: Array<[number, number]>): BodyFlowBlock[] {
  const bodyStart = xml.indexOf('<w:body>');
  const bodyEnd = xml.indexOf('</w:body>');
  const from = bodyStart >= 0 ? bodyStart : 0;
  const to = bodyEnd >= 0 ? bodyEnd : xml.length;
  const blocks: BodyFlowBlock[] = [];

  for (const [start, end] of tables) {
    if (start >= from && end <= to) blocks.push({ type: 'tbl', start, end, xml: xml.slice(start, end) });
  }

  const paraRe = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  paraRe.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = paraRe.exec(xml)) !== null) {
    if (m.index >= to) break;
    if (isInsideTable(m.index, tables)) continue;
    blocks.push({ type: 'p', start: m.index, end: m.index + m[0].length, xml: m[0] });
  }

  blocks.sort((a, b) => a.start - b.start);
  return blocks;
}

function hasHardPageBoundaryBefore(blocks: BodyFlowBlock[], index: number): boolean {
  for (let i = index - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (block.type === 'tbl') return false;
    if (paragraphHasHardPageBoundary(block.xml)) return true;
    if (isIgnorableBlankParagraph(block.xml)) continue;
    return false;
  }
  return false;
}

function paragraphHasHardPageBoundary(xml: string): boolean {
  return /<w:br\b[^>]*w:type="page"/.test(xml) || /<w:sectPr\b/.test(xml);
}

function isIgnorableBlankParagraph(xml: string): boolean {
  if (paragraphHasHardPageBoundary(xml)) return false;
  if (/<w:(drawing|pict|object|tab|br|fldChar)\b/.test(xml)) return false;

  const textRe = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
  let m: RegExpExecArray | null;
  while ((m = textRe.exec(xml)) !== null) {
    if (decodeXmlEntities(m[1] ?? '').trim()) return false;
  }
  return true;
}

function removePageBreakBefore(xml: string): string {
  return xml.replace(/<w:pageBreakBefore\b[^>]*(?:\/>|><\/w:pageBreakBefore>)/g, '');
}

function applyXmlReplacements(
  xml: string,
  replacements: Array<{ start: number; end: number; xml: string }>,
): string {
  let out = xml;
  for (const rep of [...replacements].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, rep.start) + rep.xml + out.slice(rep.end);
  }
  return out;
}

function findBodyHeadings(xml: string): HeadingHit[] {
  const bodyStart = xml.indexOf('<w:body>');
  const bodyEnd = xml.indexOf('</w:body>');
  if (bodyStart < 0 || bodyEnd < 0) return [];

  const tables = findTableRanges(xml);
  const hits: HeadingHit[] = [];
  const paraRe = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  paraRe.lastIndex = bodyStart;
  let m: RegExpExecArray | null;
  while ((m = paraRe.exec(xml)) !== null) {
    if (m.index >= bodyEnd) break;
    if (isInsideTable(m.index, tables)) continue;

    const para = m[0];
    const sm = /<w:pStyle\s+w:val="Heading([1-6])"/.exec(para);
    if (!sm) continue;
    const level = parseInt(sm[1]!, 10);

    const tRe = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
    const parts: string[] = [];
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(para)) !== null) parts.push(tm[1]!);
    const text = decodeXmlEntities(parts.join('')).trim();
    if (!text) continue;

    hits.push({ level, text, pStart: m.index, pEnd: m.index + m[0].length });
  }
  return hits;
}

function replaceTemplateSections(
  xml: string,
  input: BuildDocxInput,
  ctx?: ImageRenderCtx,
  definition?: TemplateDefinition,
  fallbackHeadingMap: Record<string, string> = {},
): string {
  const contentByKey = new Map<string, string>();
  for (const s of input.sections) contentByKey.set(s.key, s.body);

  // Heading→outputKey map is derived from the active template's definition
  // when one is available, falling back to a legacy map only where a bundled
  // template still needs it. Same `${level}|${text}` key shape keeps the
  // splice logic independent of the stage kind.
  const headingMap: Record<string, string> = definition
    ? buildHeadingMapFromDefinition(definition)
    : fallbackHeadingMap;
  const staticKeysByHeading: Record<string, string[]> = definition
    ? buildStaticKeysByHeadingFromDefinition(definition)
    : {};

  const hits = findBodyHeadings(xml);
  if (hits.length === 0) return xml;

  // Splice region for the LAST mapped section ends just before the body's
  // final <w:sectPr> (page geometry / header-footer refs) so it survives.
  const sectPrMatch = /<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>\s*(?=<\/w:body>)/.exec(xml);
  const bodyContentEnd = sectPrMatch ? sectPrMatch.index : xml.lastIndexOf('</w:body>');

  type Splice = { from: number; to: number; replacement: string };
  const splices: Splice[] = [];

  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i]!;
    const headingKey = `${hit.level}|${hit.text}`;
    const addKey = headingMap[headingKey];
    const staticKeys = [
      ...(staticKeysByHeading[headingKey] ?? []),
      ...autoStaticKeysForHeading(contentByKey, hit),
    ].filter((key, index, arr) => contentByKey.has(key) && arr.indexOf(key) === index);
    const hasDynamicContent = Boolean(addKey && contentByKey.has(addKey));
    const hasStaticOverride = staticKeys.length > 0;
    // No content for this heading (agent skipped it / partial output and no
    // reviewer-edited template text) — leave the template alone.
    if (!hasDynamicContent && !hasStaticOverride) continue;

    // Replace only the content that belongs directly to this heading, stopping
    // at the next heading of any level. This prevents parent and child heading
    // replacements from overlapping in hierarchical templates such as ASDD.
    let sectionEnd = bodyContentEnd;
    for (let j = i + 1; j < hits.length; j++) {
      sectionEnd = hits[j]!.pStart;
      break;
    }

    const staticXml = staticKeys
      .flatMap((key) => {
        const value = contentByKey.get(key) ?? '';
        return isDeletedSectionValue(value) ? [] : bodyMarkdownToXml(value, ctx);
      })
      .join('');

    if (!hasDynamicContent) {
      splices.push({
        from: staticXml ? hit.pEnd : hit.pStart,
        to: sectionEnd,
        replacement: staticXml,
      });
      continue;
    }

    const body = contentByKey.get(addKey!) ?? '';
    if (isDeletedSectionValue(body) && !hasStaticOverride) {
      splices.push({ from: hit.pStart, to: sectionEnd, replacement: '' });
      continue;
    }
    if (isDeletedSectionValue(body) && hasStaticOverride && !staticXml) {
      splices.push({ from: hit.pStart, to: sectionEnd, replacement: '' });
      continue;
    }

    // Capture the FIRST table inside this section (if any) BEFORE we splice
    // it away. The agent's emitted table is then rendered using the template
    // table's own tblPr / tblGrid / header row, so widths, borders, header
    // shading, and font choices match the template exactly.
    //
    // When the section has a table, splice from the table's start (preserving
    // any intro paragraphs the template author wrote between the heading and
    // the table — e.g. §2 Sign-Off has 3 fixed paragraphs of "The process
    // and automation design described in this ADD must be reviewed…" that we
    // want to keep). When the section has no table, splice from the heading's
    // end as before — there's nothing structural to anchor on.
    const extracted = extractFirstSectionTable(xml, hit.pEnd, sectionEnd);
    const tableTpl = extracted?.tpl;
    const spliceFrom = hasStaticOverride ? hit.pEnd : extracted ? extracted.absStart : hit.pEnd;

    const dynamicXml = isDeletedSectionValue(body)
      ? ''
      : bodyMarkdownToXml(body, ctx, tableTpl).join('');
    const ooxml = hasStaticOverride ? `${staticXml}${dynamicXml}` : dynamicXml;
    splices.push({ from: spliceFrom, to: sectionEnd, replacement: ooxml });
  }

  // Apply last → first so earlier offsets stay valid as we rewrite the tail.
  splices.sort((a, b) => b.from - a.from);
  let out = xml;
  for (const sp of splices) {
    out = out.slice(0, sp.from) + sp.replacement + out.slice(sp.to);
  }
  return out;
}

/**
 * Inject the generated section content into the template body.
 *
 * Strategy: the template ends its body with `<w:sectPr>` (section properties
 * — page size, margins, header/footer refs). We insert new paragraphs
 * immediately before that sectPr so the page geometry is preserved.
 */
function injectSectionContent(
  xml: string,
  input: BuildDocxInput,
  ctx?: ImageRenderCtx,
): string {
  const paragraphs: string[] = [];

  // Page break + Heading 1 per visible section.
  let visibleIndex = 0;
  for (let i = 0; i < input.sections.length; i++) {
    const sec = input.sections[i]!;
    if (isDeletedSectionValue(sec.body)) continue;
    visibleIndex++;
    const prefix = sec.sectionNumber ? `${sec.sectionNumber} ` : `${visibleIndex}. `;
    paragraphs.push(makeHeading1XML(`${prefix}${sec.label}`, visibleIndex > 1));
    for (const p of bodyMarkdownToXml(sec.body, ctx)) {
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

function makeParagraphXML(text: string, bullet = false, ctx?: ImageRenderCtx): string {
  if (bullet) {
    return (
      '<w:p><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>' +
      '<w:r><w:t xml:space="preserve">&#8226; </w:t></w:r>' +
      `${inlineRunsXml(text, ctx)}</w:p>`
    );
  }

  return (
    `<w:p>${inlineRunsXml(text, ctx)}</w:p>`
  );
}

type InlineRunsOpts = {
  /**
   * When true (default), placeholder tokens (Gap:, To be completed by SME,
   * TBD, TBC, N/A) are colourised — Gap red, the rest UiPath orange — for
   * visual emphasis. Disable in template-aware cells where the template's
   * neutral aesthetic should win; otherwise the LLM's "To be completed by
   * SME" filler shows up bright orange against an otherwise muted table.
   */
  colorizePlaceholders?: boolean;
  /**
   * Start embedded images on a fresh line when text has already been emitted
   * in the same paragraph. Used by keystroke tables so screenshots do not sit
   * directly after the step description.
   */
  imageBreakBefore?: boolean;
};

/** Inline run builder — splits on `![alt](image://…)`, then on placeholder
 *  tokens (when colourising is enabled), then handles **bold** spans. */
function inlineRunsXml(
  text: string,
  ctx?: ImageRenderCtx,
  opts: InlineRunsOpts = {},
): string {
  if (!text) return '<w:r><w:t xml:space="preserve"></w:t></w:r>';
  const colorize = opts.colorizePlaceholders !== false;

  if (ctx && ctx.resolved.size > 0 && /!\[[^\]]*\]\(image:\/\//.test(text)) {
    const parts: string[] = [];
    const imgRe = /!\[([^\]]*)\]\((image:\/\/[^/\s)"']+\/[^\s)"']+)\)/g;
    let last = 0;
    let emittedContent = false;
    let m: RegExpExecArray | null;
    while ((m = imgRe.exec(text)) !== null) {
      if (m.index > last) {
        const beforeImage = text.slice(last, m.index);
        parts.push(textRunsXml(beforeImage, colorize));
        if (beforeImage.trim().length > 0) emittedContent = true;
      }
      const resolved = ctx.resolved.get(m[2]!);
      if (resolved) {
        if (opts.imageBreakBefore && emittedContent) parts.push('<w:r><w:br/></w:r>');
        parts.push(makeDrawingRunXml(resolved, m[1] ?? '', ctx.maxWidthEmu));
        emittedContent = true;
      }
      last = m.index + m[0].length;
    }
    if (last < text.length) parts.push(textRunsXml(text.slice(last), colorize));
    const joined = parts.join('');
    return joined || '<w:r><w:t xml:space="preserve"></w:t></w:r>';
  }

  return textRunsXml(text, colorize);
}

function textRunsXml(text: string, colorize = true): string {
  if (!text) return '';
  if (!colorize) return plainRun(text);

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
 * blocks, plain paragraphs. When `ctx` is provided, `![alt](image://…)`
 * markdown is replaced with an inline `<w:drawing>` referencing the
 * pre-registered image relationship. When `tableTpl` is provided AND the
 * agent's table column count matches, the table inherits the template's
 * exact tblPr/tblGrid/header instead of our default styling.
 */
function bodyMarkdownToXml(
  body: string,
  ctx?: ImageRenderCtx,
  tableTpl?: AddTableTpl,
): string[] {
  const out: string[] = [];
  if (!body?.trim()) {
    out.push(makeParagraphXML(''));
    return out;
  }

  const wholeDiagram = MERMAID_FENCE_RE.test(body)
    ? undefined
    : ctx?.mermaid?.get(mermaidDiagramKey(body));
  if (wholeDiagram) {
    out.push(
      makeCenteredDrawingParagraphXml(
        wholeDiagram,
        'Mermaid diagram',
        A4_CONTENT_MAX_WIDTH_EMU,
        A4_CONTENT_MAX_HEIGHT_EMU,
      ),
    );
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
    const fenceMatch = /^(```|~~~)\s*(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1]!;
      const fenceLang = fenceMatch[2]!.trim();
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i]!.trim().startsWith(fenceMarker)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      const code = codeLines.join('\n');
      if (isRenderableMermaidBlock(code, fenceLang)) {
        const diagram = ctx?.mermaid?.get(mermaidDiagramKey(code));
        if (diagram) {
          out.push(
            makeCenteredDrawingParagraphXml(
              diagram,
              'Mermaid diagram',
              A4_CONTENT_MAX_WIDTH_EMU,
              A4_CONTENT_MAX_HEIGHT_EMU,
            ),
          );
          continue;
        }
      }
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
        out.push(renderTableXml(tableLines, ctx, tableTpl));
        i = j;
        continue;
      }
    }

    // Bullet list
    if (/^[-*]\s+/.test(trimmed)) {
      while (i < lines.length && /^[-*]\s+/.test(lines[i]!.trim())) {
        const itemText = lines[i]!.trim().replace(/^[-*]\s+/, '');
        out.push(makeParagraphXML(itemText, true, ctx));
        i++;
      }
      continue;
    }

    // Blockquote
    if (/^>\s+/.test(trimmed)) {
      const qText = trimmed.replace(/^>\s+/, '');
      out.push(
        `<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr>${inlineRunsXml(qText, ctx)}</w:p>`,
      );
      i++;
      continue;
    }

    // Default paragraph — inlineRunsXml handles `![alt](image://…)` when ctx
    // is provided; otherwise image markdown is dropped (no binary to embed).
    out.push(makeParagraphXML(trimmed, false, ctx));
    i++;
  }

  return out;
}

function isManualNumberOnlyCell(value: string): boolean {
  const normalized = value
    .trim()
    .replace(/^\*\*(.*?)\*\*$/g, '$1')
    .replace(/^__(.*?)__$/g, '$1')
    .replace(/^`(.*?)`$/g, '$1')
    .trim();

  return /^\d+[.)]?$/.test(normalized);
}

type TableRenderOptions = {
  preserveOriginalImages?: boolean;
  centerImageCells?: boolean;
  imageBreakBefore?: boolean;
};

function tableCellImageCtx(
  ctx: ImageRenderCtx | undefined,
  opts: TableRenderOptions,
): ImageRenderCtx | undefined {
  if (!ctx) return undefined;
  return {
    resolved: ctx.resolved,
    mermaid: ctx.mermaid,
    maxWidthEmu: opts.preserveOriginalImages
      ? Number.POSITIVE_INFINITY
      : IMAGE_CELL_MAX_EMU,
  };
}

function containsImageMarkdown(value: string): boolean {
  return /!\[[^\]]*\]\(image:\/\//.test(value);
}

function centeredParagraphPr(pPr: string): string {
  if (!pPr.trim()) return '<w:pPr><w:jc w:val="center"/></w:pPr>';

  const centered = '<w:jc w:val="center"/>';
  const jcRe = /<w:jc\b[^>]*(?:\/>|>[\s\S]*?<\/w:jc>)/;
  if (jcRe.test(pPr)) return pPr.replace(jcRe, centered);
  if (/<\/w:pPr>\s*$/.test(pPr)) return pPr.replace(/<\/w:pPr>\s*$/, `${centered}</w:pPr>`);
  return `<w:pPr>${centered}</w:pPr>`;
}

function cellParagraphPr(cellText: string, pPr: string, opts: TableRenderOptions): string {
  return opts.centerImageCells && containsImageMarkdown(cellText)
    ? centeredParagraphPr(pPr)
    : pPr;
}

function normalizedTableHeader(value: string): string {
  return value
    .replace(/\*\*/g, '')
    .toLowerCase()
    .replace(/&amp;/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isKeystrokeStepsTable(headerRow: string[]): boolean {
  const headers = headerRow.map(normalizedTableHeader);
  return (
    headers.some((header) => header === 'step ref' || header === 'step reference') &&
    headers.includes('process step') &&
    headers.includes('input output') &&
    headers.includes('description')
  );
}

/**
 * Emit a table that reuses the template's tblPr / tblGrid / header row
 * verbatim, generating only the data rows from agent content. The data-row
 * cells inherit each column's <w:tcPr> from a representative template data
 * row, so cell widths and shading follow the template too. The agent's
 * own header row is dropped — the template's wording wins.
 */
function renderTableWithTemplate(
  tpl: AddTableTpl,
  agentDataRows: string[][],
  ctx?: ImageRenderCtx,
  opts: TableRenderOptions = {},
): string {
  const cellCtx = tableCellImageCtx(ctx, opts);
  const sizedHeader = applyRunFontSize(tpl.headerRow, TABLE_HEADER_FONT_HP);
  const parts: string[] = ['<w:tbl>', tpl.tblPr, tpl.tblGrid, sizedHeader];
  // The first captured shell (template's first data row) usually carries the
  // decorative top-border strip that sits between the header and the first
  // data row. We want that strip to appear EXACTLY ONCE — on agent row 0.
  // Subsequent rows zebra-cycle through the remaining shells so the strip
  // doesn't repeat every alternating row.
  const firstRowShells = tpl.rowShells[0] ?? [];
  const cycleShells =
    tpl.rowShells.length > 1 ? tpl.rowShells.slice(1) : tpl.rowShells;
  for (let r = 0; r < agentDataRows.length; r++) {
    const shells =
      r === 0
        ? firstRowShells
        : cycleShells[(r - 1) % cycleShells.length] ?? firstRowShells;
    const row = agentDataRows[r]!;
    parts.push('<w:tr>');
    for (let c = 0; c < tpl.colCount; c++) {
      const shell = shells[c] ?? { tcPr: '', pPr: '', autoNumbered: false };
      const rawCellText = row[c] ?? '';
      const cellText =
        shell.autoNumbered && isManualNumberOnlyCell(rawCellText) ? '' : rawCellText;
      const pPr = cellParagraphPr(cellText, shell.pPr, opts);
      // Suppress placeholder colourising inside template-styled cells —
      // the template's neutral aesthetic should win, otherwise "To be
      // completed by SME" / "TBD" tokens show up bright orange against
      // an otherwise muted table. Gap: stays red because it's an
      // actionable callout.
      const inner = inlineRunsXml(cellText, cellCtx, {
        colorizePlaceholders: false,
        imageBreakBefore: opts.imageBreakBefore,
      });
      const sizedInner = applyRunFontSize(inner, TABLE_BODY_FONT_HP);
      parts.push(`<w:tc>${shell.tcPr}<w:p>${pPr}${sizedInner}</w:p></w:tc>`);
    }
    parts.push('</w:tr>');
  }
  parts.push('</w:tbl>');
  // Empty paragraph after a table so Word doesn't merge content with it.
  parts.push('<w:p/>');
  return parts.join('');
}

function renderTableXml(
  lines: string[],
  ctx?: ImageRenderCtx,
  tableTpl?: AddTableTpl,
): string {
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

  // Defensive strip: any column whose header reads "Snapshot" gets dropped.
  // Pre-2026-04-add-v3 data still emits a 5th Snapshot column on the
  // keystrokes table; the prompt now puts screenshots inline in the
  // Description cell, so the column is dead weight (and renders empty).
  // Stripping at render time keeps old content_json blobs from showing the
  // empty trailing column without forcing a re-generate.
  const headerRow = dataRows[0]!;
  const dropCols = new Set<number>();
  headerRow.forEach((cell, i) => {
    if (cell.trim().toLowerCase() === 'snapshot') dropCols.add(i);
  });
  if (dropCols.size > 0) {
    for (let r = 0; r < dataRows.length; r++) {
      dataRows[r] = dataRows[r]!.filter((_, i) => !dropCols.has(i));
    }
  }

  const colCount = Math.max(...dataRows.map((r) => r.length));
  const isKeystrokeTable = isKeystrokeStepsTable(headerRow);
  const tableOpts: TableRenderOptions = isKeystrokeTable
    ? { preserveOriginalImages: true, centerImageCells: true, imageBreakBefore: true }
    : {};

  // Template-aware path: when we captured the section's existing template
  // table AND the agent's column count matches, reuse the template's
  // tblPr / tblGrid / header row verbatim and only fill data rows. That
  // gives us identical width, borders, header shading, and font choices
  // to the original template — the user-visible "make it look the same"
  // outcome. Otherwise fall through to the brand-default styling below.
  if (tableTpl && tableTpl.colCount === colCount) {
    return renderTableWithTemplate(tableTpl, dataRows.slice(1), ctx, tableOpts);
  }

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

  const fallbackCellCtx = tableCellImageCtx(ctx, tableOpts);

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
        xml += `<w:p><w:r><w:rPr><w:b/><w:color w:val="FFFFFF"/><w:sz w:val="${TABLE_HEADER_FONT_HP}"/><w:szCs w:val="${TABLE_HEADER_FONT_HP}"/></w:rPr><w:t xml:space="preserve">${xmlEscape(cellText)}</w:t></w:r></w:p>`;
      } else {
        // Non-keystroke cells get a tighter image cap so a 1200px screenshot
        // does not blow out regular tables. Keystroke screenshots preserve
        // their source dimensions per the template export requirement.
        const pPr = cellParagraphPr(cellText, '', tableOpts);
        const sized = applyRunFontSize(
          inlineRunsXml(cellText, fallbackCellCtx, {
            imageBreakBefore: tableOpts.imageBreakBefore,
          }),
          TABLE_BODY_FONT_HP,
        );
        xml += `<w:p>${pPr}${sized}</w:p>`;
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
  let visibleIndex = 0;
  for (const section of input.sections) {
    if (isDeletedSectionValue(section.body)) continue;
    visibleIndex++;
    const prefix = section.sectionNumber ? `${section.sectionNumber} ` : `${visibleIndex}. `;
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
