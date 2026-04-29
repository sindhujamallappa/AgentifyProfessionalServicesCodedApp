import { Link } from 'react-router-dom';
import type { TemplateRecord } from '../../../uipath/entities';
import { formatRelativeTime } from '../../lib/dateFormat';

interface Props {
  record: TemplateRecord;
  isAdmin: boolean;
  onSetActive: () => void;
  onDeactivate: () => void;
  onArchive: () => void;
  onDelete: () => void;
  busy?: boolean;
}

const KIND_LABEL: Record<TemplateRecord['kind'], string> = {
  add: 'ADD',
  asdd: 'ASDD',
  test_cases: 'Test Cases',
};

export function TemplateCard({
  record,
  isAdmin,
  onSetActive,
  onDeactivate,
  onArchive,
  onDelete,
  busy,
}: Props) {
  const archived = record.status === 'archived';
  const isXlsx = record.kind === 'test_cases';
  return (
    <div
      className={`group relative overflow-hidden rounded-2xl border bg-white shadow-sm transition hover:shadow-md ${
        record.isActive
          ? 'border-uipath-orange/50 ring-1 ring-uipath-orange/20'
          : 'border-uipath-line hover:border-uipath-line2'
      } ${archived ? 'opacity-60' : ''}`}
    >
      {/* Left accent bar — orange stripe for active, neutral for others */}
      <div
        className={`absolute inset-y-0 left-0 w-1 ${
          record.isActive ? 'bg-uipath-orange' : 'bg-uipath-line'
        }`}
      />

      <div className="p-5 pl-6">
        {/* Top row: file icon + kind chip + active badge */}
        <div className="flex items-start gap-3">
          <span
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
              isXlsx
                ? 'bg-uipath-success/10 text-uipath-success'
                : 'bg-uipath-navy/10 text-uipath-navy'
            }`}
          >
            <FileIcon isSpreadsheet={isXlsx} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-uipath-cloud px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-uipath-slate">
                {KIND_LABEL[record.kind]}
              </span>
              {record.isActive && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-uipath-orange px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white shadow-sm">
                  <span className="relative inline-flex h-1.5 w-1.5">
                    <span className="absolute inset-0 animate-ping rounded-full bg-white/70" />
                    <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-white" />
                  </span>
                  Currently in use
                </span>
              )}
              {archived && (
                <span className="rounded-md bg-uipath-line2 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-uipath-slate">
                  Archived
                </span>
              )}
            </div>
            <h3 className="mt-2 truncate text-base font-bold text-uipath-ink">
              {record.name}
            </h3>
            <p
              className="mt-1 text-xs text-uipath-muted"
              title={`Internal version tag: ${record.promptVersion}`}
            >
              Last edited {formatRelativeTime(record.updatedAt)}
            </p>
          </div>
        </div>

        {/* Action grid */}
        <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Link
            to={`/templates/${record.Id}/edit`}
            className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-md border bg-white px-3 py-1.5 text-xs font-semibold transition ${
              record.isActive
                ? 'border-uipath-orange/40 text-uipath-orange hover:bg-uipath-orange/5'
                : 'border-uipath-line text-uipath-ink hover:border-uipath-line2 hover:bg-uipath-cloud'
            }`}
          >
            <EditIcon />
            <span className="truncate">
              {isXlsx ? 'View setup' : isAdmin ? 'Edit content' : 'View content'}
            </span>
          </Link>
          {isAdmin && !archived && !record.isActive && (
            <button
              type="button"
              onClick={onSetActive}
              disabled={busy}
              className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded-md bg-uipath-orange px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-uipath-orangeDark disabled:opacity-50"
            >
              <CheckIcon />
              <span className="truncate">Use this template</span>
            </button>
          )}
          {isAdmin && record.isActive && (
            <button
              type="button"
              onClick={onDeactivate}
              disabled={busy}
              title="Take this template offline. New jobs will be blocked until you activate a template again."
              className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded-md border border-uipath-line bg-white px-3 py-1.5 text-xs font-semibold text-uipath-slate transition hover:bg-uipath-cloud disabled:opacity-50"
            >
              <PauseIcon />
              <span className="truncate">Deactivate</span>
            </button>
          )}
          {isAdmin && !archived && !record.isActive && (
            <button
              type="button"
              onClick={onArchive}
              disabled={busy}
              title="Hide from the active list — files are kept and can be restored later"
              className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded-md border border-uipath-line bg-white px-3 py-1.5 text-xs font-semibold text-uipath-slate transition hover:bg-uipath-cloud disabled:opacity-50"
            >
              <ArchiveIcon />
              <span className="truncate">Archive</span>
            </button>
          )}
          {isAdmin && !record.isActive && (
            <button
              type="button"
              onClick={onDelete}
              disabled={busy}
              title="Permanently remove this template and its files"
              className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded-md border border-uipath-danger/25 bg-white px-3 py-1.5 text-xs font-semibold text-uipath-danger transition hover:border-uipath-danger/50 hover:bg-uipath-danger/5 disabled:opacity-50"
            >
              <TrashIcon />
              <span className="truncate">Delete</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ─── icons ───────────────────────────────────────────────────────────── */

function FileIcon({ isSpreadsheet }: { isSpreadsheet: boolean }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      {isSpreadsheet ? (
        <>
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="16" y2="17" />
          <line x1="12" y1="13" x2="12" y2="17" />
        </>
      ) : (
        <>
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="16" y2="17" />
        </>
      )}
    </svg>
  );
}

function EditIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="6" y="4" width="4" height="16" rx="0.5" />
      <rect x="14" y="4" width="4" height="16" rx="0.5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function ArchiveIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="21 8 21 21 3 21 3 8" />
      <rect x="1" y="3" width="22" height="5" />
      <line x1="10" y1="12" x2="14" y2="12" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      width="13"
      height="13"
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
