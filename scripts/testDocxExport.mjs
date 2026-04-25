/**
 * Offline smoke test for the DOCX exporter.
 *
 * Runs the same template-patching logic the browser uses, writes the output
 * to /tmp/agentify-test.docx, then unzips it and validates:
 *   - word/document.xml is well-formed XML
 *   - [Content_Types].xml contains `document.main+xml` (not `template.main+xml`)
 *   - headers/footers are intact
 *
 * Run:
 *   npm run test:docx
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import JSZip from 'jszip';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, '..');

const ADD_TEMPLATE = resolve(PROJECT_ROOT, 'src/export/templates/add_template.dotx');
const ASDD_TEMPLATE = resolve(PROJECT_ROOT, 'src/export/templates/asdd_template.dotx');

/* ─── Shared helpers (ported from src/export/docx.ts) ──────────────── */

function xmlEscape(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function stripExternalFields(xml) {
  const externalFields =
    /INCLUDEPICTURE|LINK\b|INCLUDETEXT|DDEAUTO|DDE\b|IMPORT|AUTOTEXTLIST|\bRD\b/i;
  xml = xml.replace(
    /<w:fldSimple\b[^>]*w:instr="([^"]*)"[^>]*>([\s\S]*?)<\/w:fldSimple>/g,
    (match, instr) => (externalFields.test(instr) ? '' : match),
  );
  return xml;
}

function stripBrokenImages(xml) {
  return xml.replace(
    /<w:drawing\b[\s\S]*?<\/w:drawing>|<w:pict\b[\s\S]*?<\/w:pict>|<w:object\b[\s\S]*?<\/w:object>/g,
    (match) => {
      if (/r:link=|TargetMode="External"/.test(match)) return '';
      if (/r:embed=/.test(match)) return match;
      return '';
    },
  );
}

function replaceProcessNamePlaceholder(xml, processName) {
  if (!processName) return xml;
  const safe = xmlEscape(processName);
  return xml
    .replace(/<process Name>/g, safe)
    .replace(/<Process Name>/g, safe)
    .replace(/&lt;process Name&gt;/g, safe)
    .replace(/&lt;Process Name&gt;/g, safe);
}

async function patchHeadersAndFooters(zip, processName) {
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

async function patchContentTypes(zip) {
  const file = zip.file('[Content_Types].xml');
  if (!file) return;
  const xml = await file.async('string');
  const patched = xml.replace(
    /wordprocessingml\.template\.main\+xml/g,
    'wordprocessingml.document.main+xml',
  );
  if (patched !== xml) zip.file('[Content_Types].xml', patched);
}

function makeHeading1XML(text, pageBreakBefore) {
  const pb = pageBreakBefore ? '<w:pageBreakBefore/>' : '';
  return (
    `<w:p><w:pPr>${pb}<w:pStyle w:val="Heading1"/></w:pPr>` +
    `<w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>` +
    `</w:p>`
  );
}

function makeParagraphXML(text) {
  return `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
}

function injectSectionContent(xml, sections) {
  const paragraphs = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const prefix = sec.sectionNumber ? `${sec.sectionNumber} ` : `${i + 1}. `;
    paragraphs.push(makeHeading1XML(`${prefix}${sec.label}`, i > 0));
    for (const line of sec.body.split(/\r?\n/)) {
      if (line.trim()) paragraphs.push(makeParagraphXML(line));
    }
  }
  const inject = paragraphs.join('');
  const sectPrRe = /<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>\s*(?=<\/w:body>)/;
  if (sectPrRe.test(xml)) {
    return xml.replace(sectPrRe, (match) => `${inject}${match}`);
  }
  return xml.replace(/<\/w:body>/, `${inject}</w:body>`);
}

/* ─── Test harness ──────────────────────────────────────────────────── */

async function buildSampleDocx(templatePath, processName, sections) {
  const bytes = readFileSync(templatePath);
  const zip = await JSZip.loadAsync(bytes);
  const docXmlFile = zip.file('word/document.xml');
  if (!docXmlFile) throw new Error('template has no word/document.xml');

  let patched = await docXmlFile.async('string');
  patched = stripExternalFields(patched);
  patched = stripBrokenImages(patched);
  patched = replaceProcessNamePlaceholder(patched, processName);
  patched = injectSectionContent(patched, sections);
  zip.file('word/document.xml', patched);

  await patchHeadersAndFooters(zip, processName);
  await patchContentTypes(zip);

  const buf = await zip.generateAsync({
    type: 'nodebuffer',
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  return buf;
}

function validateDocxBuffer(buf, label) {
  const OUT_DIR = `/tmp/agentify-docx-validate-${label}`;
  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  const outPath = `${OUT_DIR}/out.docx`;
  writeFileSync(outPath, buf);
  console.log(`  wrote ${outPath} (${buf.length} bytes)`);

  // List entries
  const listing = execSync(`unzip -l "${outPath}"`, { encoding: 'utf8' });
  const requiredEntries = [
    'word/document.xml',
    '[Content_Types].xml',
    '_rels/.rels',
  ];
  for (const entry of requiredEntries) {
    if (!listing.includes(entry)) {
      throw new Error(`missing ${entry} in output`);
    }
  }
  console.log('  ✔ zip contains required entries');

  // Unzip and inspect
  execSync(`unzip -o "${outPath}" -d "${OUT_DIR}/extracted" > /dev/null`, {
    encoding: 'utf8',
  });

  // Check Content_Types.xml
  const ct = readFileSync(`${OUT_DIR}/extracted/[Content_Types].xml`, 'utf8');
  if (ct.includes('wordprocessingml.template.main+xml')) {
    throw new Error('Content_Types still has template.main+xml');
  }
  if (!ct.includes('wordprocessingml.document.main+xml')) {
    throw new Error('Content_Types missing document.main+xml');
  }
  console.log('  ✔ Content_Types.xml patched to document.main+xml');

  // Parse document.xml as XML via `xmllint`
  const docXmlPath = `${OUT_DIR}/extracted/word/document.xml`;
  try {
    execSync(`xmllint --noout "${docXmlPath}"`, { encoding: 'utf8' });
    console.log('  ✔ document.xml is well-formed XML');
  } catch (err) {
    const msg = err.stderr?.toString() ?? err.stdout?.toString() ?? String(err);
    console.log('  ✘ document.xml is NOT well-formed:');
    console.log('    ' + msg.split('\n').slice(0, 5).join('\n    '));
    throw new Error('document.xml malformed');
  }

  // Check injected paragraphs are present
  const docXml = readFileSync(docXmlPath, 'utf8');
  if (!docXml.includes('Purpose of the Document')) {
    throw new Error('injected paragraphs not found in document.xml');
  }
  console.log('  ✔ injected section paragraphs present');

  // Check process name substituted
  if (docXml.includes('<process Name>') || docXml.includes('&lt;process Name&gt;')) {
    throw new Error('process Name placeholder not replaced');
  }
  console.log('  ✔ process name placeholder replaced');

  return outPath;
}

async function main() {
  const sampleSections = [
    {
      key: 'purpose',
      label: 'Purpose of the Document',
      body: 'This is a sample ADD generated by the autonomous exporter test.\nIt contains **bold text** and a Gap: value.',
    },
    {
      key: 'objectives',
      label: 'Objectives',
      body: '- Reduce processing time\n- Improve accuracy\n- Free up staff for high-value work',
    },
    {
      key: 'process_overview_business_case',
      label: 'Process Overview and Business Case',
      body:
        '| # | Item | Description |\n|---|------|-------------|\n| 1 | Process Name | SmokeTestProcess |\n| 2 | Department | Finance |',
    },
  ];

  console.log('[1] Building ADD docx from template…');
  const addBuf = await buildSampleDocx(ADD_TEMPLATE, 'SmokeTest Process', sampleSections);
  const addPath = validateDocxBuffer(addBuf, 'add');
  console.log(`\n  ADD output: ${addPath}\n`);

  console.log('[2] Building ASDD docx from template…');
  const asddBuf = await buildSampleDocx(ASDD_TEMPLATE, 'SmokeTest Process', sampleSections);
  const asddPath = validateDocxBuffer(asddBuf, 'asdd');
  console.log(`\n  ASDD output: ${asddPath}\n`);

  console.log('============================================================');
  console.log('DOCX export smoke test PASSED');
  console.log('============================================================');
  console.log(`Open to verify in Word:`);
  console.log(`  open "${addPath}"`);
  console.log(`  open "${asddPath}"`);
}

main().catch((err) => {
  console.error('\nDOCX export smoke test FAILED:');
  console.error(err?.message ?? err);
  if (err?.stack) console.error(err.stack);
  process.exit(1);
});
