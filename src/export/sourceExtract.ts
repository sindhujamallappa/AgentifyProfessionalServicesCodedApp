/**
 * Browser-side text extraction for uploaded BRDs. Supports .docx, .pdf, and
 * plain text / markdown. Returns a plain string suitable for feeding to the
 * LLM. Heavy parsing libs (mammoth, pdfjs) are dynamically imported so the
 * initial bundle stays small.
 */

export interface ExtractOptions {
  /** Hard cap so we don't blow the LLM context. Defaults to 60k chars. */
  maxChars?: number;
}

export interface ExtractedImage {
  /** raw image bytes */
  data: Uint8Array;
  /** mime type — image/png, image/jpeg, etc. */
  mimeType: string;
  /** captionish text picked up near the image (best-effort) */
  caption: string;
  /** zero-based order of appearance in the document */
  index: number;
}

export interface ExtractResult {
  text: string;
  truncated: boolean;
  extractor: 'docx' | 'pdf' | 'text' | 'unsupported';
  images?: ExtractedImage[];
  note?: string;
}

const DEFAULT_MAX = 60_000;

export async function extractSource(
  blob: Blob,
  filename: string,
  mimeType: string,
  opts: ExtractOptions = {},
): Promise<ExtractResult> {
  const max = opts.maxChars ?? DEFAULT_MAX;
  const lowerName = filename.toLowerCase();
  const isDocx =
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerName.endsWith('.docx');
  const isPdf = mimeType === 'application/pdf' || lowerName.endsWith('.pdf');
  const isText =
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    lowerName.endsWith('.md') ||
    lowerName.endsWith('.txt') ||
    lowerName.endsWith('.rtf');

  if (isDocx) {
    const { text, images } = await extractDocx(blob);
    const finalised = finalize(text, 'docx', max);
    if (images.length > 0) finalised.images = images;
    return finalised;
  }
  if (isPdf) {
    const { text, images } = await extractPdf(blob);
    const finalised = finalize(text, 'pdf', max);
    if (images.length > 0) finalised.images = images;
    return finalised;
  }
  if (isText) return finalize(await blob.text(), 'text', max);

  return {
    text: `[Unsupported source: ${filename} (${mimeType}). Upload .docx, .pdf, .md, or .txt.]`,
    truncated: false,
    extractor: 'unsupported',
    note: `mimeType=${mimeType}`,
  };
}

function finalize(
  raw: string,
  extractor: ExtractResult['extractor'],
  max: number,
): ExtractResult {
  const trimmed = raw.trim();
  if (trimmed.length <= max) {
    return { text: trimmed, truncated: false, extractor };
  }
  return {
    text: trimmed.slice(0, max) + '\n\n[…source truncated to fit model context…]',
    truncated: true,
    extractor,
  };
}

async function extractDocx(
  blob: Blob,
): Promise<{ text: string; images: ExtractedImage[] }> {
  const arrayBuffer = await blob.arrayBuffer();
  const mammoth = await import('mammoth/mammoth.browser.js');
  const textResult = await mammoth.extractRawText({ arrayBuffer });
  const text = textResult.value ?? '';

  // Walk document.xml in order. For each `<w:drawing>` we encounter,
  // snapshot the nearest preceding heading + the last 2-3 paragraphs of
  // surrounding text — that becomes the caption the LLM (and the post-
  // generation router) uses to place the image in the correct ADD
  // section. Mirrors the reference Python extract._docx_images.
  const images: ExtractedImage[] = [];
  try {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(arrayBuffer);

    const relsFile = zip.file('word/_rels/document.xml.rels');
    const documentFile = zip.file('word/document.xml');
    if (!relsFile || !documentFile) {
      return { text, images: await fallbackUnorderedDocxImages(zip) };
    }

    const relsXml = await relsFile.async('string');
    const docXml = await documentFile.async('string');

    // rId → media/image1.png mapping from document.xml.rels.
    const rels = parseRelationships(relsXml);

    // Walk document.xml in document order, tracking the current heading +
    // a sliding window of recent paragraphs so each image gets context.
    const walked = walkDocumentXmlForImages(docXml, rels);

    // Extract image bytes for each walked reference.
    const seenMedia = new Map<string, number>();
    let imgCounter = 0;
    for (const hit of walked) {
      const full = `word/${hit.mediaPath}`;
      const entry = zip.file(full);
      if (!entry) continue;

      let index: number;
      if (seenMedia.has(full)) {
        index = seenMedia.get(full)!;
      } else {
        index = imgCounter;
        imgCounter++;
        seenMedia.set(full, index);
      }

      const data = await entry.async('uint8array');
      const mimeType = mimeTypeFromName(full);

      const parts: string[] = [];
      if (hit.heading) parts.push(`Section: ${hit.heading}`);
      if (hit.contextBefore) {
        const before = hit.contextBefore.length > 280
          ? hit.contextBefore.slice(0, 280) + '…'
          : hit.contextBefore;
        parts.push(`Context: ${before}`);
      }
      if (parts.length === 0) {
        parts.push(`Image ${index + 1} from uploaded document`);
      }

      images.push({
        data,
        mimeType,
        caption: parts.join(' | '),
        index,
      });
    }

    if (images.length === 0) {
      // Nothing found via the ordered walk — fall back to the bare
      // media/* scan so we at least surface every image.
      return { text, images: await fallbackUnorderedDocxImages(zip) };
    }
  } catch (err) {
    console.warn('[docx] image extraction failed:', err);
  }

  return { text, images };
}

async function fallbackUnorderedDocxImages(
  zip: import('jszip'),
): Promise<ExtractedImage[]> {
  const out: ExtractedImage[] = [];
  const mediaEntries = Object.values((zip as unknown as { files: Record<string, any> }).files).filter(
    (f: any) => typeof f.name === 'string' && f.name.startsWith('word/media/'),
  );
  mediaEntries.sort((a: any, b: any) => a.name.localeCompare(b.name));
  for (let i = 0; i < mediaEntries.length; i++) {
    const entry = mediaEntries[i] as any;
    const data = await entry.async('uint8array');
    out.push({
      data,
      mimeType: mimeTypeFromName(entry.name),
      caption: `Image ${i + 1} from uploaded document`,
      index: i,
    });
  }
  return out;
}

type ImageHit = { mediaPath: string; heading: string; contextBefore: string };

/**
 * Parse `word/_rels/document.xml.rels` into a rId → media-path map.
 *
 *   <Relationship Id="rId12" Target="media/image3.png" ... />
 * becomes:
 *   { rId12: 'media/image3.png' }
 */
function parseRelationships(xml: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /<Relationship\b([^>]*)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1]!;
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
    if (id && target && target.includes('media/')) {
      // Target might be "media/image1.png" or "/word/media/image1.png" —
      // normalise to the post-"word/" tail the caller prepends.
      const norm = target.startsWith('/word/')
        ? target.slice('/word/'.length)
        : target.startsWith('word/')
          ? target.slice('word/'.length)
          : target;
      map.set(id, norm);
    }
  }
  return map;
}

/**
 * Walk document.xml in document order and emit one ImageHit per embedded
 * picture, annotated with the current heading + the last 2 paragraphs of
 * surrounding text. Uses a regex-based parser because a full XML DOM in
 * the browser adds a large dep for negligible upside — the OOXML structure
 * we care about (`<w:p>` blocks with an optional `<w:pStyle w:val="Heading…"/>`
 * and `<a:blip r:embed="rId…"/>` inside `<w:drawing>`) has a very
 * predictable shape.
 */
function walkDocumentXmlForImages(xml: string, rels: Map<string, string>): ImageHit[] {
  const hits: ImageHit[] = [];
  // Split into <w:p>…</w:p> blocks — we evaluate headings + drawings per paragraph.
  const paraRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let currentHeading = '';
  const contextWindow: string[] = [];

  let pm: RegExpExecArray | null;
  while ((pm = paraRe.exec(xml)) !== null) {
    const paraInner = pm[1]!;

    const styleMatch = /<w:pStyle\s+w:val="([^"]+)"/.exec(paraInner);
    const style = styleMatch?.[1] ?? '';

    // Collect paragraph text (every <w:t>...</w:t>).
    const textParts: string[] = [];
    const tRe = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(paraInner)) !== null) {
      textParts.push(decodeXmlEntities(tm[1]!));
    }
    const paraText = textParts.join('').trim();

    if (style.startsWith('Heading') && paraText) {
      currentHeading = paraText;
      contextWindow.length = 0; // headings reset the running context
    } else if (paraText) {
      contextWindow.push(paraText);
      if (contextWindow.length > 3) contextWindow.shift();
    }

    // Any drawings in this paragraph?
    const blipRe = /<a:blip\b[^>]*r:embed="([^"]+)"/g;
    let bm: RegExpExecArray | null;
    while ((bm = blipRe.exec(paraInner)) !== null) {
      const rid = bm[1]!;
      const media = rels.get(rid);
      if (!media) continue;
      hits.push({
        mediaPath: media,
        heading: currentHeading,
        contextBefore: contextWindow.slice(-2).join(' '),
      });
    }
  }
  return hits;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function mimeTypeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}


const MAX_PDF_SNAPSHOT_PAGES = 20;
const PDF_SNAPSHOT_MAX_WIDTH_PX = 1200;
const PDF_SNAPSHOT_MAX_SCALE = 1.4;
const PDF_MIN_CROP_WIDTH_PX = 90;
const PDF_MIN_CROP_HEIGHT_PX = 70;
const PDF_CROP_PADDING_PX = 8;

type PdfViewportLike = { width: number; height: number };
type PdfRenderTaskLike = { promise: Promise<unknown> };
type PdfOperatorListLike = { fnArray: number[]; argsArray: unknown[][] };
type PdfPageLike = {
  getTextContent(): Promise<{ items: unknown[] }>;
  getOperatorList(): Promise<PdfOperatorListLike>;
  getViewport(opts: { scale: number }): PdfViewportLike & { transform?: PdfTransform };
  render(opts: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfViewportLike;
  }): PdfRenderTaskLike;
  cleanup?: () => void;
};

async function extractPdf(
  blob: Blob,
): Promise<{ text: string; images: ExtractedImage[] }> {
  // pdfjs needs a worker. The `?url` suffix tells Vite to bundle the worker
  // file and hand back its runtime URL.
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const arrayBuffer = await blob.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
  const doc = await loadingTask.promise;

  const parts: string[] = [];
  const images: ExtractedImage[] = [];
  const ops = (pdfjs as unknown as { OPS?: Record<string, number> }).OPS ?? {};
  let imageIndex = 0;
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = (await doc.getPage(pageNum) as unknown) as PdfPageLike;
    const textContent = await page.getTextContent();
    const pageText = textContent.items
      .map((item) =>
        item !== null &&
        typeof item === 'object' &&
        'str' in item &&
        typeof (item as { str?: unknown }).str === 'string'
          ? (item as { str: string }).str
          : '',
      )
      .join(' ');
    parts.push(`--- Page ${pageNum} ---\n${pageText}`);

    if (images.length >= MAX_PDF_SNAPSHOT_PAGES) {
      page.cleanup?.();
      continue;
    }

    try {
      const shouldSnapshot =
        pageText.trim().length === 0 || (await pdfPageHasRasterImage(page, ops));
      if (!shouldSnapshot) continue;

      const snapshots = await extractPdfPageImageCrops(
        page,
        pageNum,
        pageText,
        ops,
        imageIndex,
        MAX_PDF_SNAPSHOT_PAGES - images.length,
      );
      if (snapshots.length > 0) {
        images.push(...snapshots);
        imageIndex += snapshots.length;
        continue;
      }

      const snapshot = await renderPdfPageSnapshot(page, pageNum, pageText, imageIndex);
      if (snapshot) {
        images.push(snapshot);
        imageIndex++;
      }
    } catch (err) {
      console.warn(`[pdf] page ${pageNum} snapshot extraction failed:`, err);
    } finally {
      page.cleanup?.();
    }
  }
  return { text: parts.join('\n\n'), images };
}

async function pdfPageHasRasterImage(
  page: PdfPageLike,
  ops: Record<string, number>,
): Promise<boolean> {
  const imageOps = new Set(
    [
      'paintImageXObject',
      'paintImageXObjectRepeat',
      'paintJpegXObject',
      'paintInlineImageXObject',
      'paintInlineImageXObjectGroup',
      'paintImageMaskXObject',
      'paintImageMaskXObjectGroup',
      'paintImageMaskXObjectRepeat',
      'paintSolidColorImageMask',
    ]
      .map((name) => ops[name])
      .filter((value): value is number => typeof value === 'number'),
  );
  if (imageOps.size === 0) return false;
  const opList = await page.getOperatorList();
  return opList.fnArray.some((fn) => imageOps.has(fn));
}

type PdfTransform = [number, number, number, number, number, number];

type PdfImageCropBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

async function extractPdfPageImageCrops(
  page: PdfPageLike,
  pageNum: number,
  pageText: string,
  ops: Record<string, number>,
  startIndex: number,
  maxImages: number,
): Promise<ExtractedImage[]> {
  if (maxImages <= 0) return [];
  if (typeof document === 'undefined') {
    console.warn('[pdf] cannot render image crops outside a browser document');
    return [];
  }

  const baseViewport = page.getViewport({ scale: 1 });
  const scale = pdfRenderScale(baseViewport);
  const viewport = page.getViewport({ scale });
  const fallbackViewportTransform: PdfTransform = [scale, 0, 0, -scale, 0, viewport.height];
  const viewportTransform = isPdfTransform(viewport.transform)
    ? viewport.transform
    : fallbackViewportTransform;
  const opList = await page.getOperatorList();
  const boxes = collectPdfImageBoxes(opList, ops, viewportTransform)
    .map((box) => clampCropBox(box, viewport.width, viewport.height))
    .filter(isUsablePdfCropBox);

  if (boxes.length === 0) return [];

  const merged = mergeOverlappingCropBoxes(boxes)
    .filter(isUsablePdfCropBox)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .slice(0, maxImages);
  if (merged.length === 0) return [];

  const canvas = await renderPdfPageToCanvas(page, viewport);
  const out: ExtractedImage[] = [];
  for (let i = 0; i < merged.length; i++) {
    const box = expandCropBox(merged[i]!, PDF_CROP_PADDING_PX, canvas.width, canvas.height);
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = Math.max(1, Math.ceil(box.width));
    cropCanvas.height = Math.max(1, Math.ceil(box.height));
    const cropCtx = cropCanvas.getContext('2d');
    if (!cropCtx) continue;
    cropCtx.drawImage(
      canvas,
      box.x,
      box.y,
      box.width,
      box.height,
      0,
      0,
      cropCanvas.width,
      cropCanvas.height,
    );
    const blob = await canvasToBlob(cropCanvas, 'image/jpeg', 0.88);
    cropCanvas.width = 0;
    cropCanvas.height = 0;
    if (!blob) continue;

    const context = pageText.trim().replace(/\s+/g, ' ').slice(0, 220);
    const caption = context
      ? `PDF page ${pageNum} image ${i + 1} | Context: ${context}`
      : `PDF page ${pageNum} image ${i + 1}`;
    out.push({
      data: new Uint8Array(await blob.arrayBuffer()),
      mimeType: 'image/jpeg',
      caption,
      index: startIndex + out.length,
    });
  }
  canvas.width = 0;
  canvas.height = 0;
  return out;
}

async function renderPdfPageSnapshot(
  page: PdfPageLike,
  pageNum: number,
  pageText: string,
  index: number,
): Promise<ExtractedImage | null> {
  if (typeof document === 'undefined') {
    console.warn('[pdf] cannot render page snapshots outside a browser document');
    return null;
  }

  const baseViewport = page.getViewport({ scale: 1 });
  const scale = pdfRenderScale(baseViewport);
  const viewport = page.getViewport({ scale });
  const canvas = await renderPdfPageToCanvas(page, viewport);

  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.86);
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) return null;

  const context = pageText.trim().replace(/\s+/g, ' ').slice(0, 280);
  const caption = context
    ? `PDF page ${pageNum} | Context: ${context}`
    : `PDF page ${pageNum} screenshot`;
  return {
    data: new Uint8Array(await blob.arrayBuffer()),
    mimeType: 'image/jpeg',
    caption,
    index,
  };
}

async function renderPdfPageToCanvas(
  page: PdfPageLike,
  viewport: PdfViewportLike,
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const canvasContext = canvas.getContext('2d');
  if (!canvasContext) throw new Error('Could not create canvas context');
  canvasContext.fillStyle = '#ffffff';
  canvasContext.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext, viewport }).promise;
  return canvas;
}

function pdfRenderScale(baseViewport: PdfViewportLike): number {
  return Math.min(
    PDF_SNAPSHOT_MAX_SCALE,
    PDF_SNAPSHOT_MAX_WIDTH_PX / Math.max(baseViewport.width, 1),
  );
}

function collectPdfImageBoxes(
  opList: PdfOperatorListLike,
  ops: Record<string, number>,
  viewportTransform: PdfTransform,
): PdfImageCropBox[] {
  const saveOp = ops.save;
  const restoreOp = ops.restore;
  const transformOp = ops.transform;
  const inlineImageOp = ops.paintInlineImageXObject;
  const imageXObjectOp = ops.paintImageXObject;
  const imageRepeatOp = ops.paintImageXObjectRepeat;
  const inlineGroupOp = ops.paintInlineImageXObjectGroup;
  const boxes: PdfImageCropBox[] = [];
  let ctm = viewportTransform;
  const stack: PdfTransform[] = [];

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i]!;
    const args = opList.argsArray[i] ?? [];
    if (fn === saveOp) {
      stack.push(ctm);
      continue;
    }
    if (fn === restoreOp) {
      ctm = stack.pop() ?? viewportTransform;
      continue;
    }
    if (fn === transformOp && isPdfTransform(args)) {
      ctm = multiplyPdfTransform(ctm, args);
      continue;
    }

    if (fn === inlineImageOp || fn === imageXObjectOp) {
      boxes.push(boxFromUnitSquare(ctm));
      continue;
    }

    if (fn === imageRepeatOp) {
      const scaleX = asFiniteNumber(args[1]);
      const scaleY = asFiniteNumber(args[2]);
      const positions = Array.isArray(args[3]) ? args[3] : [];
      if (scaleX === null || scaleY === null) continue;
      for (let p = 0; p + 1 < positions.length; p += 2) {
        const x = asFiniteNumber(positions[p]);
        const y = asFiniteNumber(positions[p + 1]);
        if (x === null || y === null) continue;
        boxes.push(boxFromUnitSquare(multiplyPdfTransform(ctm, [scaleX, 0, 0, scaleY, x, y])));
      }
      continue;
    }

    if (fn === inlineGroupOp) {
      const map = Array.isArray(args[1]) ? args[1] : [];
      for (const entry of map) {
        const transform = (entry as { transform?: unknown }).transform;
        if (isPdfTransform(transform)) {
          boxes.push(boxFromUnitSquare(multiplyPdfTransform(ctm, transform)));
        }
      }
    }
  }

  return boxes;
}

function boxFromUnitSquare(transform: PdfTransform): PdfImageCropBox {
  const points = [
    applyPdfTransform([0, 0], transform),
    applyPdfTransform([1, 0], transform),
    applyPdfTransform([0, 1], transform),
    applyPdfTransform([1, 1], transform),
  ];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function multiplyPdfTransform(a: PdfTransform, b: PdfTransform): PdfTransform {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function applyPdfTransform(
  point: [number, number],
  transform: PdfTransform,
): [number, number] {
  return [
    point[0] * transform[0] + point[1] * transform[2] + transform[4],
    point[0] * transform[1] + point[1] * transform[3] + transform[5],
  ];
}

function clampCropBox(
  box: PdfImageCropBox,
  maxWidth: number,
  maxHeight: number,
): PdfImageCropBox {
  const x1 = Math.max(0, Math.min(maxWidth, box.x));
  const y1 = Math.max(0, Math.min(maxHeight, box.y));
  const x2 = Math.max(0, Math.min(maxWidth, box.x + box.width));
  const y2 = Math.max(0, Math.min(maxHeight, box.y + box.height));
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

function expandCropBox(
  box: PdfImageCropBox,
  padding: number,
  maxWidth: number,
  maxHeight: number,
): PdfImageCropBox {
  return clampCropBox(
    {
      x: box.x - padding,
      y: box.y - padding,
      width: box.width + padding * 2,
      height: box.height + padding * 2,
    },
    maxWidth,
    maxHeight,
  );
}

function isUsablePdfCropBox(box: PdfImageCropBox): boolean {
  return box.width >= PDF_MIN_CROP_WIDTH_PX && box.height >= PDF_MIN_CROP_HEIGHT_PX;
}

function mergeOverlappingCropBoxes(boxes: PdfImageCropBox[]): PdfImageCropBox[] {
  const out: PdfImageCropBox[] = [];
  for (const box of boxes) {
    let merged = false;
    for (let i = 0; i < out.length; i++) {
      const existing = out[i]!;
      if (!cropBoxesOverlapOrTouch(existing, box)) continue;
      out[i] = unionCropBoxes(existing, box);
      merged = true;
      break;
    }
    if (!merged) out.push(box);
  }
  return out;
}

function cropBoxesOverlapOrTouch(a: PdfImageCropBox, b: PdfImageCropBox): boolean {
  const margin = 4;
  return !(
    a.x + a.width + margin < b.x ||
    b.x + b.width + margin < a.x ||
    a.y + a.height + margin < b.y ||
    b.y + b.height + margin < a.y
  );
}

function unionCropBoxes(a: PdfImageCropBox, b: PdfImageCropBox): PdfImageCropBox {
  const x1 = Math.min(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.width, b.x + b.width);
  const y2 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function isPdfTransform(value: unknown): value is PdfTransform {
  return (
    Array.isArray(value) &&
    value.length === 6 &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item))
  );
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality));
}
