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
  if (isPdf) return finalize(await extractPdf(blob), 'pdf', max);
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


async function extractPdf(blob: Blob): Promise<string> {
  // pdfjs needs a worker. The `?url` suffix tells Vite to bundle the worker
  // file and hand back its runtime URL.
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const arrayBuffer = await blob.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
  const doc = await loadingTask.promise;

  const parts: string[] = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const pageText = textContent.items
      .map((item) => ('str' in item ? (item as { str: string }).str : ''))
      .join(' ');
    parts.push(pageText);
  }
  return parts.join('\n\n');
}
