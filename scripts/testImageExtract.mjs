/**
 * Offline smoke test for DOCX image extraction + smart section routing.
 *
 * Loads the sample UiBank BRD, runs the extractor, prints the caption for
 * each image (heading + surrounding context), then applies the same
 * routing rules src/stages/add.ts uses to show where each image would bind.
 *
 * Run:
 *   npm run test:images
 *   npm run test:images -- /path/to/custom.docx
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import JSZip from 'jszip';

const SAMPLE_CANDIDATES = [
  process.argv[2],
  '/Users/keyulshah/Documents/agentic-delivery-lifecycle-app/backend/app/storage/uploads/a42e5b86-35d7-4755-b355-72eca8c8ab7b/UiBank BRD.docx',
].filter(Boolean);

function pickSample() {
  for (const c of SAMPLE_CANDIDATES) if (c && existsSync(c)) return c;
  throw new Error('No sample .docx available. Pass one as argv[2].');
}

/* ─── Ported helpers from src/export/sourceExtract.ts ─────────────── */

function decodeXmlEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseRelationships(xml) {
  const map = new Map();
  const re = /<Relationship\b([^>]*)\/>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
    if (id && target && target.includes('media/')) {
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

function walkDocumentXmlForImages(xml, rels) {
  const hits = [];
  const paraRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let currentHeading = '';
  const contextWindow = [];
  let pm;
  while ((pm = paraRe.exec(xml)) !== null) {
    const paraInner = pm[1];
    const styleMatch = /<w:pStyle\s+w:val="([^"]+)"/.exec(paraInner);
    const style = styleMatch?.[1] ?? '';
    const textParts = [];
    const tRe = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
    let tm;
    while ((tm = tRe.exec(paraInner)) !== null) {
      textParts.push(decodeXmlEntities(tm[1]));
    }
    const paraText = textParts.join('').trim();
    if (style.startsWith('Heading') && paraText) {
      currentHeading = paraText;
      contextWindow.length = 0;
    } else if (paraText) {
      contextWindow.push(paraText);
      if (contextWindow.length > 3) contextWindow.shift();
    }
    const blipRe = /<a:blip\b[^>]*r:embed="([^"]+)"/g;
    let bm;
    while ((bm = blipRe.exec(paraInner)) !== null) {
      const rid = bm[1];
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

/* ─── Section routing (ported from src/stages/add.ts) ─────────────── */

const IMAGE_SECTION_RULES = [
  ['to-be process map', 'to_be_functional_map'],
  ['to be process map', 'to_be_functional_map'],
  ['to-be functional', 'to_be_functional_map'],
  ['to be functional', 'to_be_functional_map'],
  ['as-is process map', 'as_is_process_map'],
  ['as is process map', 'as_is_process_map'],
  ['process map', 'as_is_process_map'],
  ['flowchart', 'as_is_process_map'],
  ['flow diagram', 'as_is_process_map'],
  ['swim lane', 'as_is_process_map'],
  ['swimlane', 'as_is_process_map'],
  ['to-be', 'process_overview_to_be'],
  ['to be process', 'process_overview_to_be'],
  ['future state', 'process_overview_to_be'],
  ['applications used', 'applications_used'],
  ['application', 'applications_used'],
  ['login', 'applications_used'],
  ['home screen', 'applications_used'],
  ['dashboard', 'applications_used'],
  ['keystroke', 'keystrokes_as_is'],
  ['steps', 'keystrokes_as_is'],
  ['step-by-step', 'keystrokes_as_is'],
  ['as-is process description', 'keystrokes_as_is'],
  ['as is process description', 'keystrokes_as_is'],
  ['as-is', 'keystrokes_as_is'],
  ['as is', 'keystrokes_as_is'],
  ['current state', 'keystrokes_as_is'],
  ['manual process', 'keystrokes_as_is'],
  ['exception', 'known_business_exceptions'],
  ['error', 'known_technical_exceptions'],
  ['uat', 'uat_scope'],
  ['test', 'uat_scope'],
  ['report', 'reporting_requirements'],
];

function pickSectionForImage(caption) {
  const text = (caption || '').toLowerCase();
  for (const [needle, target] of IMAGE_SECTION_RULES) {
    if (text.includes(needle)) return target;
  }
  return 'keystrokes_as_is';
}

/* ─── Main ────────────────────────────────────────────────────────── */

async function main() {
  const samplePath = pickSample();
  console.log(`Sample: ${samplePath}\n`);

  const bytes = readFileSync(samplePath);
  const zip = await JSZip.loadAsync(bytes);

  const relsXml = await zip.file('word/_rels/document.xml.rels')?.async('string');
  const docXml = await zip.file('word/document.xml')?.async('string');
  if (!relsXml || !docXml) {
    throw new Error('missing document.xml or its rels');
  }

  const rels = parseRelationships(relsXml);
  console.log(`Relationships discovered: ${rels.size}`);
  console.log(`Sample rels:`);
  let n = 0;
  for (const [k, v] of rels) {
    if (n++ >= 5) break;
    console.log(`  ${k} → ${v}`);
  }
  console.log('');

  const hits = walkDocumentXmlForImages(docXml, rels);
  console.log(`Images walked (in document order): ${hits.length}\n`);

  const grouped = {};
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    const caption = [
      hit.heading ? `Section: ${hit.heading}` : '',
      hit.contextBefore
        ? `Context: ${hit.contextBefore.slice(0, 200)}${hit.contextBefore.length > 200 ? '…' : ''}`
        : '',
    ]
      .filter(Boolean)
      .join(' | ');
    const target = pickSectionForImage(caption);
    grouped[target] = (grouped[target] ?? 0) + 1;
    console.log(`[${String(i + 1).padStart(2)}] → ${target}`);
    console.log(`     media:   ${hit.mediaPath}`);
    console.log(`     heading: ${hit.heading || '(none)'}`);
    console.log(
      `     context: ${hit.contextBefore.slice(0, 120).replace(/\n/g, ' ') || '(none)'}`,
    );
    console.log('');
  }

  console.log('──────────────────────────────────────────────────');
  console.log('Binding summary:');
  for (const [target, count] of Object.entries(grouped).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${target}: ${count}`);
  }
  console.log('──────────────────────────────────────────────────');
}

main().catch((err) => {
  console.error(err?.message ?? err);
  if (err?.stack) console.error(err.stack);
  process.exit(1);
});
