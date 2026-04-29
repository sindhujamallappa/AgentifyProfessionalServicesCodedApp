import { useState } from 'react';
import ExcelJS from 'exceljs';
import type { TemplateKind } from '../../../templates/types';
import { parseDocxBlocks } from '../../../templates/parseDocxBlocks';
import { buildDefaultDefinition } from '../../../templates/defaultDefinition';
import { uploadTemplate } from '../../../uipath/dataAdapter';

interface Props {
  kind: TemplateKind;
  onClose: () => void;
  onUploaded: () => void;
}

export function UploadTemplateDialog({ kind, onClose, onUploaded }: Props) {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isTestCases = kind === 'test_cases';
  const acceptExt = isTestCases
    ? '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const fileExtLabel = isTestCases ? '.xlsx' : '.docx';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setError('Pick a file first.');
      return;
    }
    if (!name.trim()) {
      setError('Give the template a name.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let definition;
      if (kind === 'test_cases') {
        await validateTestCasesWorkbook(file);
        definition = {
          schemaVersion: 1 as const,
          name: name.trim(),
          kind,
          promptVersion: `${new Date().toISOString().slice(0, 10)}-default`,
          sections: [],
        };
      } else {
        // Parse the body fully — sections + their blocks (paragraphs and
        // tables). The richer parse lets buildDefaultDefinition auto-detect
        // table sections and prefill columns + per-block rules, so a fresh
        // upload runs end-to-end without manual block authoring.
        const sections = await parseDocxBlocks(file);
        const real = sections.filter((s) => !s.synthetic);
        if (real.length === 0) {
          throw new Error(
            'No Heading 1/2/3 paragraphs found in this document. Apply Word headings before uploading.',
          );
        }
        definition = buildDefaultDefinition({
          name: name.trim(),
          kind,
          sections,
        });
      }
      await uploadTemplate({
        name: name.trim(),
        kind,
        binary: file,
        definition,
        setActive: false,
      });
      onUploaded();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
      >
        <h2 className="text-lg font-bold text-uipath-ink">
          Upload {kind === 'add' ? 'ADD' : kind === 'asdd' ? 'ASDD' : 'Test Cases'} template
        </h2>
        <p className="mt-1 text-sm text-uipath-slate">
          {isTestCases
            ? 'Upload an Excel workbook for Test Case export. It must include the "UAT Test Cases" sheet, and may include "Test Plan" for UAT plan content.'
            : "The file's headings become section anchors. Each heading is initially a dynamic prose block — refine per-block in the editor before activating."}
        </p>

        <label className="mt-4 block">
          <span className="text-xs font-semibold uppercase tracking-wider text-uipath-muted">
            Template name
          </span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={
              isTestCases
                ? 'e.g. Test Cases Template v1.0'
                : 'e.g. Agent Defination Document v1.0'
            }
            className="mt-1 w-full rounded-md border border-uipath-line px-3 py-2 text-sm focus:border-uipath-orange focus:outline-none"
          />
        </label>

        <label className="mt-3 block">
          <span className="text-xs font-semibold uppercase tracking-wider text-uipath-muted">
            File ({fileExtLabel})
          </span>
          <input
            type="file"
            accept={acceptExt}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="mt-1 block w-full text-sm text-uipath-slate file:mr-3 file:rounded-md file:border-0 file:bg-uipath-orange file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-uipath-orangeDark"
          />
        </label>

        {error && (
          <div className="mt-3 rounded-md border border-uipath-danger/40 bg-uipath-danger/5 px-3 py-2 text-xs text-uipath-danger">
            {error}
          </div>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-md border border-uipath-line bg-white px-3 py-1.5 text-sm font-semibold text-uipath-slate transition hover:bg-uipath-cloud disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !file || !name.trim()}
            className="rounded-md bg-uipath-orange px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-uipath-orangeDark disabled:opacity-50"
          >
            {busy ? 'Uploading…' : 'Upload'}
          </button>
        </div>
      </form>
    </div>
  );
}

async function validateTestCasesWorkbook(file: File): Promise<void> {
  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    throw new Error('Test Case template must be an .xlsx Excel workbook.');
  }

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(await file.arrayBuffer());
  } catch (err) {
    throw new Error(
      `Could not read Excel workbook: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!wb.getWorksheet('UAT Test Cases')) {
    throw new Error('Excel template must include a sheet named "UAT Test Cases".');
  }
}
