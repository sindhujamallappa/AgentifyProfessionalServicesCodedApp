/**
 * Test Cases XLSX exporter. Loads the active uploaded Excel template when
 * configured, otherwise falls back to the bundled `tests_template.xlsx`.
 * Writes rows into the existing "UAT Test Cases" + "Test Plan" sheets so
 * the output keeps the workbook branding + cell styling. Falls back to a
 * bare-bones workbook if no usable template can be loaded.
 */
import ExcelJS from 'exceljs';
import testsTemplateUrl from './templates/tests_template.xlsx?url';
import { defaultBucketContext, downloadArtifact } from '../uipath/buckets';
import { loadActiveTemplate } from '../uipath/dataAdapter';

export interface TestCaseRow {
  case_id: string;
  category: 'Functional' | 'NFR';
  source_section: string;
  requirement: string;
  additional_details: string;
  type: 'Positive' | 'Negative';
  expected_result: string;
}

export interface UatPlanShape {
  purpose?: string;
  in_scope?: string;
  out_of_scope?: string;
  entry_criteria?: string;
  exit_criteria?: string;
  test_environment?: string;
  schedule?: string;
  risks_mitigations?: string;
  execution_team?: { role: string; responsibilities: string; name: string; contact: string }[];
  support_team?: { role: string; responsibilities: string; name: string; contact: string }[];
}

export interface BuildTestXlsxInput {
  processName: string;
  testCases: TestCaseRow[];
  uatPlan: UatPlanShape;
}

const HEADER_ROW = 7;
const FIRST_DATA_ROW = 8;
const EXAMPLE_ROWS = [8, 9]; // rows the reference template ships with

export async function buildTestCasesXlsx(input: BuildTestXlsxInput): Promise<Blob> {
  const wb = await loadTemplateWorkbook();
  const testCasesSheet = wb.getWorksheet('UAT Test Cases');
  if (wb.worksheets.length === 0 || !testCasesSheet) {
    return buildScratchWorkbook(input);
  }

  fillUatTestCasesSheet(testCasesSheet, input);
  if (wb.getWorksheet('Test Plan')) {
    fillTestPlanSheet(wb.getWorksheet('Test Plan')!, input.uatPlan);
  }

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

async function loadTemplateWorkbook(): Promise<ExcelJS.Workbook> {
  const active = await loadActiveTestCasesWorkbook();
  if (active) return active;

  const wb = new ExcelJS.Workbook();
  try {
    const res = await fetch(testsTemplateUrl);
    if (!res.ok) throw new Error(`template fetch ${res.status}`);
    const buf = await res.arrayBuffer();
    await wb.xlsx.load(buf);
    return wb;
  } catch (err) {
    console.warn('[xlsx] falling back to scratch workbook:', err);
    return wb;
  }
}

async function loadActiveTestCasesWorkbook(): Promise<ExcelJS.Workbook | null> {
  try {
    const active = await loadActiveTemplate('test_cases');
    if (!active) return null;

    const blob = await downloadArtifact(
      defaultBucketContext(),
      active.record.bucketTemplatePath,
    );
    const buf = await blob.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    if (!wb.getWorksheet('UAT Test Cases')) {
      console.warn(
        '[xlsx] active test_cases template has no "UAT Test Cases" sheet; falling back to bundled',
      );
      return null;
    }
    return wb;
  } catch (err) {
    console.warn('[xlsx] active test_cases template failed; falling back to bundled:', err);
    return null;
  }
}

function fillUatTestCasesSheet(ws: ExcelJS.Worksheet, input: BuildTestXlsxInput): void {
  // Header metadata — reference template has literals in B1..B4.
  ws.getCell('B1').value = input.processName || 'TBD';
  ws.getCell('B2').value = 'Agentify Delivery lifecycle';
  ws.getCell('B3').value = 'TBD';
  ws.getCell('B4').value = 'TBD';

  // Wipe the example rows the template ships with so our real data slots
  // in cleanly. Only the two literal example rows — no max_row scan.
  for (const row of EXAMPLE_ROWS) {
    for (let col = 1; col <= 18; col++) {
      ws.getRow(row).getCell(col).value = null;
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  input.testCases.forEach((c, idx) => {
    const r = FIRST_DATA_ROW + idx;
    ws.getCell(`A${r}`).value = idx + 1;
    ws.getCell(`B${r}`).value = c.requirement;
    ws.getCell(`C${r}`).value = c.additional_details;
    ws.getCell(`D${r}`).value = c.case_id || `TC-${String(idx + 1).padStart(3, '0')}`;
    ws.getCell(`E${r}`).value = c.type;
    ws.getCell(`F${r}`).value = 'Not Run';
    ws.getCell(`H${r}`).value = c.expected_result;
    ws.getCell(`I${r}`).value = c.source_section;
    ws.getCell(`J${r}`).value = c.category;
    ws.getCell(`M${r}`).value = 'Agentify';
    ws.getCell(`N${r}`).value = today;
    ws.getRow(r).alignment = { wrapText: true, vertical: 'middle' };
    ws.getRow(r).font = { name: 'Arial', size: 10 };
  });

  void HEADER_ROW;
}

function normalise(s: string): string {
  return (s ?? '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

const TEST_PLAN_ANCHORS: { needle: string; key: keyof UatPlanShape }[] = [
  { needle: 'purpose of document', key: 'purpose' },
  { needle: 'in scope for testing', key: 'in_scope' },
  { needle: 'out of scope', key: 'out_of_scope' },
  { needle: 'entry criteria', key: 'entry_criteria' },
  { needle: 'exit criteria', key: 'exit_criteria' },
  { needle: 'test environment', key: 'test_environment' },
  { needle: 'schedule', key: 'schedule' },
  { needle: 'risks', key: 'risks_mitigations' },
];

function fillTestPlanSheet(ws: ExcelJS.Worksheet, uat: UatPlanShape): void {
  // Walk column A looking for anchor text; write the plan value one row below.
  for (let r = 1; r <= Math.min(ws.rowCount + 20, 200); r++) {
    const cell = ws.getCell(`A${r}`).value;
    const text = typeof cell === 'string' ? normalise(cell) : '';
    if (!text) continue;
    for (const anchor of TEST_PLAN_ANCHORS) {
      if (text.includes(anchor.needle)) {
        const value = uat[anchor.key];
        if (typeof value === 'string' && value.trim()) {
          ws.getCell(`A${r + 1}`).value = value;
          ws.getCell(`A${r + 1}`).alignment = { wrapText: true, vertical: 'top' };
        }
        break;
      }
    }
  }

  // Team tables — append rows below the detected team headers if present.
  fillTeamRows(ws, 'test execution team', uat.execution_team ?? []);
  fillTeamRows(ws, 'test support team', uat.support_team ?? []);
}

function fillTeamRows(
  ws: ExcelJS.Worksheet,
  needle: string,
  members: { role: string; responsibilities: string; name: string; contact: string }[],
): void {
  for (let r = 1; r <= Math.min(ws.rowCount + 20, 200); r++) {
    const txt = ws.getCell(`A${r}`).value;
    if (typeof txt !== 'string') continue;
    if (!normalise(txt).includes(needle)) continue;
    members.forEach((m, i) => {
      const rr = r + 2 + i;
      ws.getCell(`A${rr}`).value = m.role;
      ws.getCell(`B${rr}`).value = m.responsibilities;
      ws.getCell(`C${rr}`).value = m.name;
      ws.getCell(`D${rr}`).value = m.contact;
      ws.getRow(rr).alignment = { wrapText: true, vertical: 'top' };
    });
    return;
  }
}

async function buildScratchWorkbook(input: BuildTestXlsxInput): Promise<Blob> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('UAT Test Cases');
  ws.addRow(['#', 'Case ID', 'Category', 'Source', 'Type', 'Requirement', 'Details', 'Expected']);
  ws.getRow(1).font = { bold: true };
  input.testCases.forEach((c, i) =>
    ws.addRow([
      i + 1,
      c.case_id,
      c.category,
      c.source_section,
      c.type,
      c.requirement,
      c.additional_details,
      c.expected_result,
    ]),
  );
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export async function downloadTestCasesXlsx(
  filename: string,
  input: BuildTestXlsxInput,
): Promise<void> {
  const blob = await buildTestCasesXlsx(input);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2_000);
}
