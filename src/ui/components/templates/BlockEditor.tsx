import type {
  BlockSpec,
  DynamicTableBlockSpec,
  StaticBlockSpec,
  StaticOverrideContent,
  TemplateReferenceContent,
} from '../../../templates/types';
import type { ParsedDocxBlock } from '../../../templates/parseDocxBlocks';

interface Props {
  parsed: ParsedDocxBlock;
  spec: BlockSpec;
  onChange: (next: BlockSpec) => void;
  readOnly?: boolean;
  /** Section-aware fallback output key. Used when the user toggles this
   *  block from Static → Dynamic and the spec doesn't carry its own
   *  outputKey yet. Without this, all "first blocks of each section" would
   *  collide on the same default key (block_0) and content_json mappings
   *  would clash across sections. */
  suggestedOutputKey?: string;
}

/**
 * One row in the authoring page — shows the parsed-from-docx preview on
 * the left and the editable spec controls on the right. Toggling between
 * static/dynamic swaps the spec shape; flipping prose ↔ table ↔ diagram
 * preserves common fields (id, index, outputKey).
 */
export function BlockEditor({
  parsed,
  spec,
  onChange,
  readOnly,
  suggestedOutputKey,
}: Props) {
  const isStatic = spec.kind === 'static';
  const removed = spec.removed === true;
  const blockKindLabel =
    spec.kind === 'static'
      ? 'Static'
      : spec.kind === 'dynamic_prose'
        ? 'Paragraph'
        : spec.kind === 'dynamic_table'
          ? 'Table'
          : 'Diagram';
  const blockTypeIcon =
    parsed.kind === 'table' ? <TableTypeIcon /> : <ParagraphTypeIcon />;

  return (
    <div
      className={`group relative overflow-hidden rounded-xl border bg-white shadow-sm transition hover:shadow-md ${
        removed
          ? 'border-uipath-line2 bg-uipath-cloud/30 opacity-60'
          : isStatic
            ? 'border-uipath-navy/25 hover:border-uipath-navy/50'
            : 'border-uipath-orange/30 hover:border-uipath-orange/60'
      }`}
    >
      {/* Top header bar: type icon + name + status badge + delete */}
      <div
        className={`flex items-center justify-between gap-2 border-b px-4 py-2 ${
          removed
            ? 'border-uipath-line2 bg-uipath-cloud/40'
            : isStatic
              ? 'border-uipath-navy/15 bg-uipath-navy/5'
              : 'border-uipath-orange/20 bg-uipath-orange/5'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${
              parsed.kind === 'table'
                ? 'bg-uipath-navy/10 text-uipath-navy'
                : 'bg-uipath-slate/10 text-uipath-slate'
            }`}
          >
            {blockTypeIcon}
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
            {parsed.kind === 'table' ? 'Table' : 'Paragraph'}
          </span>
          <span className="text-uipath-line2">·</span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
              removed
                ? 'bg-uipath-line2 text-uipath-slate'
                : isStatic
                  ? 'bg-uipath-navy/10 text-uipath-navy'
                  : 'bg-uipath-orange/15 text-uipath-orange'
            }`}
          >
            {!removed && (
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isStatic ? 'bg-uipath-navy' : 'bg-uipath-orange'
                }`}
              />
            )}
            {removed ? 'Removed' : blockKindLabel}
          </span>
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={() => onChange({ ...spec, removed: !removed })}
            aria-label={removed ? 'Restore this block' : 'Delete this block'}
            title={removed ? 'Restore this block' : 'Delete this block (skipped on export)'}
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition ${
              removed
                ? 'border-uipath-orange bg-white text-uipath-orange hover:bg-uipath-orange/5'
                : 'border-uipath-line bg-white text-uipath-slate hover:border-uipath-danger/40 hover:text-uipath-danger'
            }`}
          >
            {removed ? <RestoreIcon /> : <TrashIcon />}
          </button>
        )}
      </div>

      <div className="lg:grid lg:grid-cols-[1fr_1fr] divide-y lg:divide-y-0 lg:divide-x divide-uipath-line">
        <div className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
            <span>Template content</span>
            {parsed.kind === 'table' && (
              <span className="font-normal normal-case tracking-normal text-uipath-slate">
                {parsed.preview}
              </span>
            )}
          </div>
          <StaticEditableContent
            parsed={parsed}
            spec={spec}
            onChange={onChange}
            readOnly={!!readOnly || removed}
          />
        </div>

        <div className="p-4">
          <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
            Mapping
          </div>

          <div className="mb-2 inline-flex rounded-md border border-uipath-line p-0.5 text-xs font-semibold">
            <button
              type="button"
              disabled={readOnly}
              onClick={() => switchKind(spec, 'static', onChange, parsed, suggestedOutputKey)}
              className={`rounded px-3 py-1 transition ${
                isStatic ? 'bg-uipath-cloud text-uipath-ink' : 'text-uipath-slate hover:text-uipath-ink'
              }`}
            >
              Static
            </button>
            <button
              type="button"
              disabled={readOnly}
              onClick={() =>
                switchKind(
                  spec,
                  parsed.kind === 'table' ? 'dynamic_table' : 'dynamic_prose',
                  onChange,
                  parsed,
                  suggestedOutputKey,
                )
              }
              className={`rounded px-3 py-1 transition ${
                !isStatic ? 'bg-uipath-orange text-white' : 'text-uipath-slate hover:text-uipath-ink'
              }`}
            >
              Dynamic
            </button>
          </div>

          {isStatic ? (
            <p className="text-[11px] leading-relaxed text-uipath-muted">
              Static — the content on the left is exported verbatim into the
              generated document. The LLM does not touch this block. Edit the
              left pane to customise it; switch to <strong>Dynamic</strong> if
              you want the LLM to fill it in for each job.
            </p>
          ) : (
            <DynamicEditor
              spec={spec as Exclude<BlockSpec, { kind: 'static' }>}
              parsed={parsed}
              onChange={onChange}
              readOnly={readOnly}
              suggestedOutputKey={suggestedOutputKey}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function switchKind(
  current: BlockSpec,
  next: BlockSpec['kind'],
  onChange: (b: BlockSpec) => void,
  parsed: ParsedDocxBlock,
  suggestedOutputKey: string | undefined,
) {
  const base = { id: current.id, index: current.index };
  if (next === 'static') {
    // Static = "use the template's verbatim content". The review screen
    // and exporter both source it from the parsed docx by block.index, so
    // there's nothing to bake in here.
    onChange({ ...base, kind: 'static' });
    return;
  }
  const carriedKey =
    'outputKey' in current
      ? current.outputKey
      : suggestedOutputKey ?? `block_${parsed.index}`;
  if (next === 'dynamic_prose') {
    onChange({
      ...base,
      kind: 'dynamic_prose',
      outputKey: carriedKey,
      referenceContent: referenceContentFromParsedBlock(parsed),
      maxChars: 2000,
    });
    return;
  }
  if (next === 'dynamic_table') {
    const cols =
      parsed.tableHeaders && parsed.tableHeaders.length > 0
        ? parsed.tableHeaders.map((name) => ({ name }))
        : [{ name: 'Column 1' }];
    onChange({
      ...base,
      kind: 'dynamic_table',
      outputKey: carriedKey,
      columns: cols,
      referenceContent: referenceContentFromParsedBlock(parsed),
    });
    return;
  }
  onChange({
    ...base,
    kind: 'dynamic_diagram',
    outputKey: carriedKey,
    referenceContent: referenceContentFromParsedBlock(parsed),
    diagramType: 'flowchart_td',
  });
}

function referenceContentFromParsedBlock(
  parsed: ParsedDocxBlock,
): TemplateReferenceContent | undefined {
  if (parsed.kind === 'paragraph') {
    const text = parsed.text ?? '';
    return text.trim().length > 0 ? { kind: 'paragraph', text } : undefined;
  }

  const headers = parsed.tableHeaders ?? [];
  const rows = parsed.tableRows ?? [];
  const allRows = rows.length > 0 ? rows : headers.length > 0 ? [headers] : [];
  if (allRows.length === 0) return undefined;
  return {
    kind: 'table',
    rows: allRows.map((row) => row.map((cell) => cell ?? '')),
    ...(parsed.tableRowsTruncated ? { truncated: true } : {}),
  };
}

function DynamicEditor({
  spec,
  parsed,
  onChange,
  readOnly,
  suggestedOutputKey,
}: {
  spec: Exclude<BlockSpec, { kind: 'static' }>;
  parsed: ParsedDocxBlock;
  onChange: (b: BlockSpec) => void;
  readOnly?: boolean;
  suggestedOutputKey?: string;
}) {
  return (
    <div className="space-y-3">
      <label className="block text-xs">
        <span className="font-semibold uppercase tracking-wider text-uipath-muted">Type</span>
        <select
          value={spec.kind}
          disabled={readOnly}
          onChange={(e) =>
            switchKind(spec, e.target.value as BlockSpec['kind'], onChange, parsed, suggestedOutputKey)
          }
          className="mt-1 w-full rounded-md border border-uipath-line px-2 py-1 text-xs"
        >
          <option value="dynamic_prose">Paragraph</option>
          <option value="dynamic_table">Table (markdown)</option>
          <option value="dynamic_diagram">Mermaid diagram</option>
        </select>
      </label>

      <label className="block text-xs">
        <span className="font-semibold uppercase tracking-wider text-uipath-muted">
          Output key (content_json field)
        </span>
        <input
          type="text"
          value={spec.outputKey}
          disabled={readOnly}
          onChange={(e) => onChange({ ...spec, outputKey: e.target.value.trim() })}
          className="mt-1 w-full rounded-md border border-uipath-line px-2 py-1 font-mono text-[11px]"
        />
      </label>

      {spec.kind === 'dynamic_prose' && (
        <label className="block text-xs">
          <span className="font-semibold uppercase tracking-wider text-uipath-muted">
            Length cap (chars)
          </span>
          <input
            type="number"
            value={spec.maxChars ?? 2000}
            disabled={readOnly}
            onChange={(e) =>
              onChange({ ...spec, maxChars: Math.max(100, Number(e.target.value) || 2000) })
            }
            className="mt-1 w-full rounded-md border border-uipath-line px-2 py-1 text-xs"
          />
        </label>
      )}

      {spec.kind === 'dynamic_table' && <TableColumnsEditor spec={spec} onChange={onChange} readOnly={readOnly} />}

      <label className="block text-xs">
        <span className="font-semibold uppercase tracking-wider text-uipath-muted">
          Block rules (fed to LLM)
        </span>
        <textarea
          rows={4}
          value={spec.rules ?? ''}
          disabled={readOnly}
          onChange={(e) => onChange({ ...spec, rules: e.target.value })}
          placeholder={
            spec.kind === 'dynamic_table'
              ? 'e.g. "exactly 6 rows; Status ∈ {Open, Closed}"'
              : spec.kind === 'dynamic_diagram'
                ? 'e.g. "include exception paths and decision diamonds"'
                : 'e.g. "2-3 sentence boilerplate; mention process by name"'
          }
          className="mt-1 w-full rounded-md border border-uipath-line px-2 py-1 text-xs leading-relaxed"
        />
      </label>
    </div>
  );
}

function ParagraphTypeIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="18" x2="14" y2="18" />
    </svg>
  );
}

function TableTypeIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3" y="4" width="18" height="16" rx="1" />
      <line x1="3" y1="10" x2="21" y2="10" />
      <line x1="9" y1="4" x2="9" y2="20" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

function RestoreIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <polyline points="3 4 3 10 9 10" />
    </svg>
  );
}

/**
 * Renders the left-hand "Template content" panel. For static blocks it's a
 * live editor backed by `overrideContent` on the spec — paragraphs become
 * a textarea, tables become a grid of cell inputs. For dynamic blocks
 * we show the parsed preview unchanged (the LLM generates the content).
 */
function StaticEditableContent({
  parsed,
  spec,
  onChange,
  readOnly,
}: {
  parsed: ParsedDocxBlock;
  spec: BlockSpec;
  onChange: (next: BlockSpec) => void;
  readOnly: boolean;
}) {
  const isStatic = spec.kind === 'static';
  const overrideContent = isStatic
    ? (spec as StaticBlockSpec).overrideContent
    : undefined;

  const setOverride = (next: StaticOverrideContent | undefined) => {
    if (!isStatic) return;
    const base = spec as StaticBlockSpec;
    if (next === undefined) {
      const { overrideContent: _drop, ...rest } = base;
      onChange(rest);
    } else {
      onChange({ ...base, overrideContent: next });
    }
  };

  if (parsed.kind === 'paragraph') {
    if (!isStatic) {
      return (
        <div className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md border border-uipath-line bg-uipath-cloud/40 p-3 text-xs leading-relaxed text-uipath-slate">
          {parsed.text || '(empty paragraph)'}
        </div>
      );
    }
    const value = overrideContent?.kind === 'paragraph'
      ? overrideContent.text
      : parsed.text;
    const dirty = overrideContent?.kind === 'paragraph';
    return (
      <div className="space-y-2">
        <textarea
          value={value}
          disabled={readOnly}
          onChange={(e) => setOverride({ kind: 'paragraph', text: e.target.value })}
          rows={6}
          placeholder="Type the static text that should appear in this block. It will be exported verbatim — nothing the LLM produces replaces it."
          className="w-full rounded-md border border-uipath-line bg-white p-3 text-xs leading-relaxed text-uipath-slate placeholder:text-uipath-muted/70 focus:border-uipath-orange focus:outline-none"
        />
        {dirty && !readOnly && (
          <button
            type="button"
            onClick={() => setOverride(undefined)}
            className="text-[11px] font-semibold text-uipath-orange hover:underline"
          >
            ↺ Reset to template content
          </button>
        )}
      </div>
    );
  }

  // Table
  const baseRows = parsed.tableRows ?? [];
  if (!isStatic) {
    return (
      <div className="overflow-hidden rounded-md border border-uipath-line bg-white text-xs text-uipath-slate">
        <TablePreview rows={baseRows} truncated={parsed.tableRowsTruncated} />
      </div>
    );
  }
  const rows =
    overrideContent?.kind === 'table' ? overrideContent.rows : baseRows;
  const dirty = overrideContent?.kind === 'table';

  const updateCell = (r: number, c: number, value: string) => {
    const next = rows.map((row) => [...row]);
    if (!next[r]) next[r] = [];
    next[r]![c] = value;
    setOverride({ kind: 'table', rows: next });
  };
  const addRow = () => {
    const colCount = Math.max(...rows.map((r) => r.length), 1);
    setOverride({
      kind: 'table',
      rows: [...rows, Array.from({ length: colCount }, () => '')],
    });
  };
  const removeRow = (r: number) => {
    setOverride({ kind: 'table', rows: rows.filter((_, i) => i !== r) });
  };

  return (
    <div className="space-y-2">
      <EditableTable
        rows={rows}
        readOnly={readOnly}
        onCellChange={updateCell}
        onRemoveRow={removeRow}
      />
      {!readOnly && (
        <div className="flex items-center gap-2 text-[11px]">
          <button
            type="button"
            onClick={addRow}
            className="rounded-md border border-uipath-line bg-white px-2 py-1 font-semibold text-uipath-slate hover:bg-uipath-cloud"
          >
            + add row
          </button>
          {dirty && (
            <button
              type="button"
              onClick={() => setOverride(undefined)}
              className="font-semibold text-uipath-orange hover:underline"
            >
              ↺ Reset to template content
            </button>
          )}
          {parsed.tableRowsTruncated && !dirty && (
            <span className="text-uipath-muted">
              (preview was truncated — editing locks rows to first {baseRows.length})
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function EditableTable({
  rows,
  readOnly,
  onCellChange,
  onRemoveRow,
}: {
  rows: string[][];
  readOnly: boolean;
  onCellChange: (r: number, c: number, value: string) => void;
  onRemoveRow: (r: number) => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="rounded-md border border-uipath-line bg-uipath-cloud/40 p-3 text-xs italic text-uipath-muted">
        Empty table.
      </div>
    );
  }
  const colCount = Math.max(...rows.map((r) => r.length), 1);
  return (
    <div className="max-h-72 overflow-auto rounded-md border border-uipath-line">
      <table className="w-full table-auto border-collapse text-[11px]">
        <thead className="sticky top-0 bg-uipath-cloud text-uipath-ink">
          <tr>
            {(rows[0] ?? []).map((cell, c) => (
              <th
                key={c}
                className="border border-uipath-line/40 px-1 py-0.5 text-left font-semibold"
              >
                <input
                  type="text"
                  value={cell}
                  disabled={readOnly}
                  onChange={(e) => onCellChange(0, c, e.target.value)}
                  className="w-full bg-transparent px-1 py-0.5 text-uipath-ink placeholder:text-uipath-muted focus:bg-white focus:outline-none"
                />
              </th>
            ))}
            {!readOnly && <th className="w-10 border border-uipath-line/40 bg-uipath-cloud" />}
          </tr>
        </thead>
        <tbody>
          {rows.slice(1).map((row, r) => (
            <tr key={r + 1} className={r % 2 === 0 ? 'bg-uipath-cloud/30' : 'bg-white'}>
              {Array.from({ length: colCount }).map((_, c) => (
                <td
                  key={c}
                  className="border border-uipath-line/40 align-top text-uipath-slate"
                >
                  <input
                    type="text"
                    value={row[c] ?? ''}
                    disabled={readOnly}
                    onChange={(e) => onCellChange(r + 1, c, e.target.value)}
                    className="w-full bg-transparent px-1 py-1 focus:bg-white/40 focus:outline-none"
                  />
                </td>
              ))}
              {!readOnly && (
                <td className="border border-uipath-line/40 text-center align-middle">
                  <button
                    type="button"
                    onClick={() => onRemoveRow(r + 1)}
                    title="Remove row"
                    className="px-2 py-1 text-[10px] text-uipath-muted hover:text-uipath-danger"
                  >
                    ×
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TablePreview({
  rows,
  truncated,
}: {
  rows: string[][];
  truncated?: boolean;
}) {
  if (rows.length === 0) {
    return (
      <div className="bg-uipath-cloud/40 p-3 text-xs italic text-uipath-muted">
        Empty table.
      </div>
    );
  }
  const colCount = Math.max(...rows.map((r) => r.length));
  return (
    <div className="max-h-72 overflow-auto">
      <table className="w-full table-auto border-collapse text-[11px]">
        <thead className="sticky top-0 bg-uipath-cloud text-uipath-ink">
          <tr>
            {(rows[0] ?? []).map((cell, c) => (
              <th
                key={c}
                className="border border-uipath-line/40 px-2 py-1 text-left font-semibold"
              >
                {cell || ' '}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(1).map((row, r) => (
            <tr key={r} className={r % 2 === 0 ? 'bg-uipath-cloud/30' : 'bg-white'}>
              {Array.from({ length: colCount }).map((_, c) => (
                <td
                  key={c}
                  className="border border-uipath-line/40 px-2 py-1 align-top text-uipath-slate"
                >
                  {row[c] || ' '}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="border-t border-uipath-line bg-uipath-cloud/40 px-2 py-1 text-[10px] italic text-uipath-muted">
        Preview · the exported .docx keeps the template's colours, borders, and fonts.{truncated && ` (truncated to first ${rows.length} rows)`}
      </div>
    </div>
  );
}

function TableColumnsEditor({
  spec,
  onChange,
  readOnly,
}: {
  spec: DynamicTableBlockSpec;
  onChange: (b: BlockSpec) => void;
  readOnly?: boolean;
}) {
  return (
    <div className="text-xs">
      <div className="mb-1 font-semibold uppercase tracking-wider text-uipath-muted">
        Columns
      </div>
      <div className="space-y-1">
        {spec.columns.map((col, idx) => (
          <div key={idx} className="flex items-center gap-2">
            <input
              type="text"
              value={col.name}
              disabled={readOnly}
              onChange={(e) => {
                const next = [...spec.columns];
                next[idx] = { ...col, name: e.target.value };
                onChange({ ...spec, columns: next });
              }}
              className="flex-1 rounded-md border border-uipath-line px-2 py-1 text-xs"
              placeholder="Column header"
            />
            {!readOnly && spec.columns.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  const next = spec.columns.filter((_, i) => i !== idx);
                  onChange({ ...spec, columns: next });
                }}
                className="rounded-md border border-uipath-line px-2 py-1 text-[11px] text-uipath-slate hover:bg-uipath-cloud"
              >
                ×
              </button>
            )}
          </div>
        ))}
      </div>
      {!readOnly && (
        <button
          type="button"
          onClick={() =>
            onChange({
              ...spec,
              columns: [...spec.columns, { name: `Column ${spec.columns.length + 1}` }],
            })
          }
          className="mt-1 rounded-md border border-uipath-line px-2 py-1 text-[11px] font-semibold text-uipath-slate hover:bg-uipath-cloud"
        >
          + add column
        </button>
      )}
    </div>
  );
}
