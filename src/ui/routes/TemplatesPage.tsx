import { useCallback, useEffect, useState } from 'react';
import {
  archiveTemplate,
  deactivateTemplate,
  deleteTemplateHard,
  listTemplatesByKind,
  setActiveTemplate,
} from '@/lib/api';
import { requestConfirm } from '../components/ConfirmDialog';
import { isAdminUser } from '../../auth/role';
import type { TemplateRecord } from '../../uipath/entities';
import type { TemplateKind } from '../../templates/types';
import { TemplateCard } from '../components/templates/TemplateCard';
import { UploadTemplateDialog } from '../components/templates/UploadTemplateDialog';

const KIND_TABS: ReadonlyArray<{ kind: TemplateKind; label: string }> = [
  { kind: 'add', label: 'ADD' },
  { kind: 'asdd', label: 'ASDD' },
  { kind: 'test_cases', label: 'Test Cases' },
];

export default function TemplatesPage() {
  const [activeTab, setActiveTab] = useState<TemplateKind>('add');
  const [rows, setRows] = useState<TemplateRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [admin, setAdmin] = useState(false);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listTemplatesByKind(activeTab);
      setRows(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [activeTab]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    void isAdminUser().then((v) => {
      if (!cancelled) setAdmin(v);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSetActive = async (id: string) => {
    setBusyRowId(id);
    try {
      await setActiveTemplate(id);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDeactivate = async (id: string) => {
    const row = rows.find((r) => r.Id === id);
    const ok = await requestConfirm({
      title: 'Deactivate this template?',
      label: row?.name,
      bullets: [
        'No template will be in use for this kind after this.',
        'New job creation is blocked until you activate a template again.',
        'The template row + bucket files are kept; activate any time to bring it back.',
      ],
      tone: 'default',
      confirmLabel: 'Deactivate',
    });
    if (!ok) return;
    setBusyRowId(id);
    try {
      await deactivateTemplate(id);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRowId(null);
    }
  };

  const handleArchive = async (id: string) => {
    const row = rows.find((r) => r.Id === id);
    const ok = await requestConfirm({
      title: 'Archive this template?',
      label: row?.name,
      bullets: [
        'Hidden from the active list — new jobs cannot pick it.',
        'Files in the bucket and the entity row are kept; you can restore later.',
      ],
      tone: 'default',
      confirmLabel: 'Archive',
    });
    if (!ok) return;
    setBusyRowId(id);
    try {
      await archiveTemplate(id);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDelete = async (id: string) => {
    const row = rows.find((r) => r.Id === id);
    const ok = await requestConfirm({
      title: 'Permanently delete this template?',
      label: row?.name,
      bullets: [
        'Entity row removed from Data Fabric.',
        'Both bucket files (template binary + definition.json) deleted.',
        'Any saved per-block edits and overrides are lost.',
      ],
      footnote: 'This cannot be undone.',
      tone: 'danger',
      confirmLabel: 'Delete permanently',
    });
    if (!ok) return;
    setBusyRowId(id);
    try {
      await deleteTemplateHard(id);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRowId(null);
    }
  };

  const activeRow = rows.find((r) => r.isActive);

  return (
    <div className="bg-gradient-to-b from-uipath-cloud/30 via-white to-white min-h-screen">
      <div className="page-shell py-8">
        {/* Hero header — friendlier copy + clear active-template callout */}
        <div className="mb-6 overflow-hidden rounded-2xl border border-uipath-line bg-white shadow-sm">
          <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-4">
              <span
                aria-hidden
                className="hidden h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-uipath-orange/10 text-uipath-orange sm:inline-flex"
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="9" y1="13" x2="15" y2="13" />
                  <line x1="9" y1="17" x2="13" y2="17" />
                </svg>
              </span>
              <div className="min-w-0">
                <h1 className="text-2xl font-bold text-uipath-ink">Templates</h1>
                <p className="mt-1 max-w-xl text-sm text-uipath-slate">
                  Pick the Word or Excel template the app uses to generate Agent Defination Document - ADD,
                  Agent Solution Defination Document - ASDD and Test Case documents. The one marked{' '}
                  <span className="font-semibold text-uipath-orange">
                    Currently in use
                  </span>{' '}
                  is what every new job runs against.
                </p>
                {!admin && (
                  <p className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-uipath-cloud px-2.5 py-1 text-xs text-uipath-slate">
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden
                    >
                      <rect x="3" y="11" width="18" height="11" rx="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    </svg>
                    Read-only view — contact an administrator to make changes
                  </p>
                )}
              </div>
            </div>
            {admin && (
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-uipath-orange px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-uipath-orangeDark"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  aria-hidden
                >
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                Upload new template
              </button>
            )}
          </div>
          {activeRow && (
            <div className="border-t border-uipath-orange/20 bg-uipath-orange/5 px-6 py-3 text-xs text-uipath-slate">
              <span className="font-semibold text-uipath-orange">In use right now:</span>{' '}
              <span className="font-semibold text-uipath-ink">{activeRow.name}</span>
              {' · '}
              <span className="text-uipath-muted">
                last edited {/* keep relative time consistent with the card */}
                {new Date(activeRow.updatedAt).toLocaleString(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </span>
            </div>
          )}
        </div>

        {/* Tab pills with per-kind counts */}
        <div className="mb-5 flex flex-wrap gap-2">
          {KIND_TABS.map(({ kind, label }) => (
            <button
              key={kind}
              type="button"
              onClick={() => setActiveTab(kind)}
              className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-medium transition ${
                activeTab === kind
                  ? 'border-uipath-orange bg-uipath-orange/10 text-uipath-orange'
                  : 'border-uipath-line bg-white text-uipath-slate hover:border-uipath-line2 hover:text-uipath-ink'
              }`}
            >
              {label}
              {activeTab === kind && rows.length > 0 && (
                <span className="rounded-full bg-uipath-orange px-1.5 text-[10px] font-bold text-white">
                  {rows.length}
                </span>
              )}
            </button>
          ))}
        </div>

      {error && (
        <div className="mb-4 rounded-md border border-uipath-danger/30 bg-uipath-danger/5 px-3 py-2 text-sm text-uipath-danger">
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-16 text-center text-sm text-uipath-muted">Loading…</div>
      ) : rows.length === 0 ? (
        <EmptyState kind={activeTab} admin={admin} onUpload={() => setUploadOpen(true)} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((row) => (
            <TemplateCard
              key={row.Id}
              record={row}
              isAdmin={admin}
              busy={busyRowId === row.Id}
              onSetActive={() => handleSetActive(row.Id)}
              onDeactivate={() => handleDeactivate(row.Id)}
              onArchive={() => handleArchive(row.Id)}
              onDelete={() => handleDelete(row.Id)}
            />
          ))}
        </div>
      )}

      {uploadOpen && (
        <UploadTemplateDialog
          kind={activeTab}
          onClose={() => setUploadOpen(false)}
          onUploaded={() => void reload()}
        />
      )}
      </div>
    </div>
  );
}

function EmptyState({
  kind,
  admin,
  onUpload,
}: {
  kind: TemplateKind;
  admin: boolean;
  onUpload: () => void;
}) {
  const kindLabel = kind === 'add' ? 'ADD' : kind === 'asdd' ? 'ASDD' : 'Test Cases';
  return (
    <div className="rounded-2xl border border-dashed border-uipath-line bg-white px-6 py-16 text-center shadow-sm">
      <span
        aria-hidden
        className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-full bg-uipath-orange/10 text-uipath-orange"
      >
        <svg
          width="28"
          height="28"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="17 8 12 3 7 8" />
          <line x1="12" y1="3" x2="12" y2="15" />
        </svg>
      </span>
      <h3 className="mt-4 text-base font-bold text-uipath-ink">
        No {kindLabel} template yet
      </h3>
      <p className="mx-auto mt-1 max-w-md text-sm text-uipath-slate">
        {admin
          ? kind === 'test_cases'
            ? 'Upload an Excel workbook to set the look and feel of generated Test Case files.'
            : `Upload a Word document to set the look and feel of generated ${kindLabel} files.`
          : `An administrator hasn't set up a ${kindLabel} template yet. Reach out to your admin to get started.`}
      </p>
      {admin && (
        <button
          type="button"
          onClick={onUpload}
          className="mt-5 inline-flex items-center gap-2 rounded-lg bg-uipath-orange px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-uipath-orangeDark"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            aria-hidden
          >
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          Upload your first {kindLabel} template
        </button>
      )}
    </div>
  );
}
