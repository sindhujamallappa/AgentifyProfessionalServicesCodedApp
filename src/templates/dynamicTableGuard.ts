import type { DynamicTableBlockSpec } from './types';

export interface DynamicTableGuardResult {
  markdown: string;
  changed: boolean;
  reason?: string;
}

/**
 * Normalizes an LLM-generated markdown table against the table captured from
 * the uploaded template. This is intentionally rule-gated: generic dynamic
 * tables like Applications Used may add/drop rows, while template-owned tables
 * whose rules say "preserve rows" must be protected from LLM trimming.
 */
export function guardDynamicTableMarkdown(
  markdown: string,
  block: DynamicTableBlockSpec,
): DynamicTableGuardResult {
  if (!shouldGuardTable(block)) return { markdown, changed: false };
  const reference = block.referenceContent;
  if (!reference || reference.kind !== 'table' || reference.rows.length < 2) {
    return { markdown, changed: false };
  }
  if (reference.truncated) {
    return {
      markdown,
      changed: false,
      reason: 'reference table was truncated in template preview',
    };
  }

  const referenceRows = normalizeRows(reference.rows);
  if (referenceRows.length < 2) return { markdown, changed: false };

  const headers =
    block.columns.length > 0
      ? block.columns.map((c) => c.name)
      : referenceRows[0] ?? [];
  if (headers.length === 0) return { markdown, changed: false };

  const referenceBodyRows = referenceRows.slice(1);
  const parsedRows = parseMarkdownTable(markdown);
  const llmBodyRows = parsedRows ? stripHeaderRow(parsedRows, headers) : [];
  const lockedColumns = inferLockedColumns(block, headers, referenceBodyRows);
  const byLockedSignature =
    lockedColumns.size > 0 ? indexRowsByLockedSignature(llmBodyRows, lockedColumns) : null;

  const guardedRows: string[][] = [headers];
  for (let i = 0; i < referenceBodyRows.length; i++) {
    const referenceRow = padRow(referenceBodyRows[i] ?? [], headers.length);
    const signature = rowSignature(referenceRow, lockedColumns);
    const llmRow =
      (signature ? byLockedSignature?.get(signature) : undefined) ??
      (i < llmBodyRows.length ? llmBodyRows[i] : undefined);
    guardedRows.push(
      mergeReferenceAndGeneratedRow(referenceRow, llmRow, headers.length, lockedColumns),
    );
  }

  const guardedMarkdown = rowsToMarkdownTable(guardedRows);
  const changed = normalizeMarkdownTableText(markdown) !== normalizeMarkdownTableText(guardedMarkdown);
  return {
    markdown: guardedMarkdown,
    changed,
    reason: changed ? 'normalized generated table against template reference rows' : undefined,
  };
}

function shouldGuardTable(block: DynamicTableBlockSpec): boolean {
  if (block.fixedFirstColumn && block.fixedFirstColumn.length > 0) return true;
  const rules = (block.rules ?? '').toLowerCase();
  return (
    /\blocked\b/.test(rules) ||
    /preserve[^.]{0,80}\b(row|rows|item|items|value|values)\b/.test(rules) ||
    /keep[^.]{0,80}\b(row|rows|item|items|value|values)\b/.test(rules) ||
    /do\s+not[^.]{0,80}\b(add|delete|remove|reorder|rename|rewrite|merge)\b[^.]{0,80}\b(row|rows|item|items|value|values)\b/.test(
      rules,
    )
  );
}

function inferLockedColumns(
  block: DynamicTableBlockSpec,
  headers: string[],
  referenceBodyRows: string[][],
): Set<number> {
  const locked = new Set<number>();
  if (block.fixedFirstColumn && block.fixedFirstColumn.length > 0) locked.add(0);

  const rules = block.rules ?? '';
  for (const name of extractExplicitLockedColumnNames(rules)) {
    const idx = findHeaderIndex(headers, name);
    if (idx >= 0) locked.add(idx);
  }

  const lowerRules = rules.toLowerCase();
  if (/item\s+values?/.test(lowerRules)) {
    const itemIdx = findHeaderIndex(headers, 'item');
    if (itemIdx >= 0) locked.add(itemIdx);
    const numberIdx = findHeaderIndex(headers, '#');
    if (numberIdx >= 0) locked.add(numberIdx);
  }

  if (locked.size === 0 && /(preserve|keep)[^.]{0,80}\b(row|rows)\b/.test(lowerRules)) {
    const structural = firstUniqueNonEmptyColumn(referenceBodyRows);
    if (structural >= 0) locked.add(structural);
  }

  return locked;
}

function extractExplicitLockedColumnNames(rules: string): string[] {
  const names: string[] = [];
  const quotedBeforeLocked =
    /(?:column|columns)\s+([\s\S]{0,160}?)\s+(?:is|are)\s+locked/gi;
  let m: RegExpExecArray | null;
  while ((m = quotedBeforeLocked.exec(rules)) !== null) {
    names.push(...extractQuotedNames(m[1] ?? ''));
  }

  const lockedList = /locked\s+(?:column|columns)\s*:?\s*([^\n.]+)/gi;
  while ((m = lockedList.exec(rules)) !== null) {
    names.push(...extractQuotedNames(m[1] ?? ''));
  }

  return names;
}

function extractQuotedNames(text: string): string[] {
  const names: string[] = [];
  const quoted = /["'`](.+?)["'`]/g;
  let m: RegExpExecArray | null;
  while ((m = quoted.exec(text)) !== null) {
    const name = (m[1] ?? '').trim();
    if (name) names.push(name);
  }
  return names;
}

function findHeaderIndex(headers: string[], name: string): number {
  const target = normalizeHeader(name);
  return headers.findIndex((header) => normalizeHeader(header) === target);
}

function firstUniqueNonEmptyColumn(rows: string[][]): number {
  const colCount = Math.max(...rows.map((row) => row.length), 0);
  for (let c = 0; c < colCount; c++) {
    const values = rows.map((row) => (row[c] ?? '').trim()).filter(Boolean);
    if (values.length !== rows.length) continue;
    if (new Set(values.map(normalizeCell)).size === values.length) return c;
  }
  return -1;
}

function parseMarkdownTable(markdown: string): string[][] | null {
  const lines = markdown.split(/\r?\n/).map((line) => line.trim());
  const start = lines.findIndex(isMarkdownTableRow);
  if (start < 0) return null;

  const tableLines: string[] = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!isMarkdownTableRow(line)) break;
    tableLines.push(line);
  }
  if (tableLines.length === 0) return null;

  const rows = tableLines
    .map(splitMarkdownTableRow)
    .filter((row) => row.length > 0 && !isSeparatorRow(row));
  return rows.length > 0 ? rows : null;
}

function stripHeaderRow(rows: string[][], expectedHeaders: string[]): string[][] {
  if (rows.length === 0) return rows;
  const first = rows[0] ?? [];
  const expected = expectedHeaders.map(normalizeHeader);
  const actual = first.map(normalizeHeader);
  const matches = expected.filter((h, i) => h && actual[i] === h).length;
  return matches >= Math.max(1, Math.ceil(expected.length / 2)) ? rows.slice(1) : rows;
}

function isMarkdownTableRow(line: string): boolean {
  return line.startsWith('|') && line.endsWith('|') && line.includes('|');
}

function splitMarkdownTableRow(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  let escaped = false;
  for (const ch of trimmed) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      current += ch;
      continue;
    }
    if (ch === '|') {
      cells.push(cleanCell(current));
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(cleanCell(current));
  return cells;
}

function isSeparatorRow(row: string[]): boolean {
  return row.length > 0 && row.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function mergeReferenceAndGeneratedRow(
  referenceRow: string[],
  llmRow: string[] | undefined,
  colCount: number,
  lockedColumns: Set<number>,
): string[] {
  const out: string[] = [];
  const generated = llmRow ? padRow(llmRow, colCount) : undefined;
  for (let c = 0; c < colCount; c++) {
    const referenceCell = referenceRow[c] ?? '';
    if (lockedColumns.has(c)) {
      out.push(referenceCell);
      continue;
    }
    const generatedCell = generated?.[c];
    if (generatedCell !== undefined && generatedCell.trim().length > 0) {
      out.push(generatedCell);
      continue;
    }
    out.push(generated ? generatedCell ?? '' : referenceCell);
  }
  return out;
}

function indexRowsByLockedSignature(
  rows: string[][],
  lockedColumns: Set<number>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const row of rows) {
    const signature = rowSignature(row, lockedColumns);
    if (signature && !out.has(signature)) out.set(signature, row);
  }
  return out;
}

function rowSignature(row: string[], lockedColumns: Set<number>): string {
  if (lockedColumns.size === 0) return '';
  return [...lockedColumns]
    .sort((a, b) => a - b)
    .map((idx) => normalizeCell(row[idx] ?? ''))
    .join('|');
}

function normalizeRows(rows: string[][]): string[][] {
  return rows
    .map((row) => row.map((cell) => cleanCell(cell ?? '')))
    .filter((row) => row.some((cell) => cell.trim().length > 0));
}

function padRow(row: string[], colCount: number): string[] {
  return Array.from({ length: colCount }, (_, i) => row[i] ?? '');
}

function rowsToMarkdownTable(rows: string[][]): string {
  const colCount = Math.max(...rows.map((row) => row.length), 1);
  const padded = rows.map((row) => padRow(row, colCount).map(escapeMarkdownTableCell));
  const header = padded[0] ?? Array.from({ length: colCount }, (_, i) => `Column ${i + 1}`);
  const body = padded.slice(1);
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...body.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

function cleanCell(value: string): string {
  return value.trim().replace(/\\\|/g, '|');
}

function escapeMarkdownTableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function normalizeHeader(value: string): string {
  return normalizeCell(value).replace(/\s+/g, ' ');
}

function normalizeCell(value: string): string {
  return value.trim().toLowerCase().replace(/<br\s*\/?>/gi, '\n').replace(/\s+/g, ' ');
}

function normalizeMarkdownTableText(value: string): string {
  return value.trim().replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '');
}
