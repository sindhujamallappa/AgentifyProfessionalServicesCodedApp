
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { deleteJob, listJobs, type Job, type StageSummary } from "@/lib/api";
import { LIFECYCLE_STAGES } from "@/components/brand/lifecycle";
import { KanbanBoard } from "@/components/KanbanBoard";
import { InputTypeIcon } from "@/components/InputTypeIcon";

type Filter = "all" | Job["status"];

const statusMeta: Record<
  Job["status"],
  { label: string; chip: string; dot: string }
> = {
  uploaded: {
    label: "Uploaded",
    chip: "bg-uipath-line text-uipath-muted",
    dot: "bg-uipath-muted",
  },
  running: {
    label: "Running",
    chip: "bg-uipath-orangeSoft text-uipath-orangeDark",
    dot: "bg-uipath-orange",
  },
  awaiting_review: {
    label: "Awaiting Review",
    chip: "bg-uipath-orangeSoft text-uipath-orangeDark",
    dot: "bg-uipath-orange",
  },
  approved: {
    label: "Approved",
    chip: "bg-uipath-success/10 text-uipath-success",
    dot: "bg-uipath-success",
  },
  failed: {
    label: "Failed",
    chip: "bg-uipath-danger/10 text-uipath-danger",
    dot: "bg-uipath-danger",
  },
};

export default function JobsPage() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function handleDelete(jobId: string) {
    const job = jobs?.find((j) => j.id === jobId);
    const label = job?.project_name || job?.source_filename || job?.source_url || jobId.slice(0, 8);
    if (
      !window.confirm(
        `Delete this run permanently?\n\n${label}\n\nThis removes the job, its stages, generated images, and uploaded source files. This cannot be undone.`,
      )
    ) {
      return;
    }
    setDeletingId(jobId);
    try {
      await deleteJob(jobId);
      setJobs((prev) => (prev ? prev.filter((j) => j.id !== jobId) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeletingId(null);
    }
  }

  // Single polling loop:
  //   - chained setTimeout (no overlap on slow networks)
  //   - paused entirely while the tab is hidden
  //   - kicked immediately on visibilitychange → visible
  //   - awaiting_review counts as "active" so background stage transitions
  //     after an approval click stay visible without a manual refresh
  //   - errors back off to 15s and clear on the next successful tick
  const loadRef = useRef<((opts: { force: boolean }) => void) | null>(null);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let refetchPending = false;

    const isHidden = () =>
      typeof document !== "undefined" && document.hidden;

    const isActive = (js: Job[]) =>
      js.some(
        (j) =>
          j.status === "running" ||
          j.status === "uploaded" ||
          j.status === "awaiting_review",
      );

    const schedule = (delayMs: number) => {
      if (cancelled || timer !== null || isHidden()) return;
      timer = setTimeout(() => {
        timer = null;
        void load({ force: true });
      }, delayMs);
    };

    const load = async ({ force }: { force: boolean }) => {
      if (cancelled) return;
      if (inFlight) {
        if (force) refetchPending = true;
        return;
      }
      if (isHidden()) return;
      inFlight = true;
      try {
        const d = await listJobs(force ? { force: true } : undefined);
        if (cancelled) return;
        setJobs(d);
        setError(null);
        if (isActive(d)) schedule(5_000);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        schedule(15_000);
      } finally {
        inFlight = false;
        if (cancelled) return;
        if (refetchPending) {
          refetchPending = false;
          void load({ force: true });
        }
      }
    };
    loadRef.current = (opts) => void load(opts);

    const onVisible = () => {
      if (cancelled || isHidden()) return;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      void load({ force: true });
    };

    void load({ force: false });
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      loadRef.current = null;
    };
  }, []);

  const handleRetry = () => {
    loadRef.current?.({ force: true });
  };

  const counts = useMemo(() => {
    const base: Record<Filter, number> = {
      all: 0,
      uploaded: 0,
      running: 0,
      awaiting_review: 0,
      approved: 0,
      failed: 0,
    };
    if (!jobs) return base;
    base.all = jobs.length;
    for (const j of jobs) base[j.status] += 1;
    return base;
  }, [jobs]);

  // Debounce the search query so each keystroke doesn't re-filter the
  // entire job list. The input still echoes immediately via `query`;
  // only `debouncedQuery` flows into the filter.
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query), 150);
    return () => clearTimeout(id);
  }, [query]);

  // Precompute the lowercase haystack per job once, so search is a plain
  // .includes() lookup instead of a string concat + lowercase per row per
  // keystroke.
  const haystacks = useMemo(() => {
    const m = new Map<string, string>();
    if (!jobs) return m;
    for (const j of jobs) {
      m.set(
        j.id,
        `${j.project_name || ""} ${j.source_filename || ""} ${j.source_url || ""} ${j.input_type}`.toLowerCase(),
      );
    }
    return m;
  }, [jobs]);

  const filtered = useMemo(() => {
    if (!jobs) return [];
    const q = debouncedQuery.trim().toLowerCase();
    return jobs.filter((j) => {
      if (filter !== "all" && j.status !== filter) return false;
      if (!q) return true;
      return (haystacks.get(j.id) ?? "").includes(q);
    });
  }, [jobs, filter, debouncedQuery, haystacks]);

  return (
    <div className="relative">
      {/* Subtle brand accents */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="absolute -top-24 -right-16 h-72 w-72 rounded-full bg-uipath-orange/10 blur-3xl" />
        <div className="absolute -bottom-24 -left-16 h-80 w-80 rounded-full bg-uipath-navy/10 blur-3xl" />
      </div>

      <div className="relative mx-auto w-full max-w-[1600px] px-6 py-6">
        {/* =================================================================
            Header row — title + KPI chips + New Job button, all on a
            single horizontal strip.
           ================================================================= */}
        <div className="mb-5 flex flex-wrap items-center gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-uipath-ink leading-tight">
              Jobs
            </h1>
            <p className="text-xs text-uipath-muted mt-0.5">
              Delivery runs · click a row on the left to preview it
            </p>
          </div>

          {/* KPI chips — horizontal, compact, clickable as filters */}
          <div className="flex flex-wrap items-center gap-1.5 ml-auto">
            <KpiChip
              label="All"
              value={counts.all}
              tone="navy"
              active={filter === "all"}
              onClick={() => setFilter("all")}
            />
            <KpiChip
              label="Running"
              value={counts.running}
              tone="orange"
              pulse={counts.running > 0}
              active={filter === "running"}
              onClick={() => setFilter("running")}
            />
            <KpiChip
              label="Review"
              value={counts.awaiting_review}
              tone="orange"
              active={filter === "awaiting_review"}
              onClick={() => setFilter("awaiting_review")}
            />
            <KpiChip
              label="Approved"
              value={counts.approved}
              tone="success"
              active={filter === "approved"}
              onClick={() => setFilter("approved")}
            />
            <KpiChip
              label="Failed"
              value={counts.failed}
              tone="danger"
              active={filter === "failed"}
              onClick={() => setFilter("failed")}
            />
            <KpiChip
              label="Queued"
              value={counts.uploaded}
              tone="muted"
              active={filter === "uploaded"}
              onClick={() => setFilter("uploaded")}
            />
          </div>

          <Link to="/" className="btn-primary text-sm whitespace-nowrap">
            + New Job
          </Link>
        </div>

        {error && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-uipath-danger/30 bg-uipath-danger/5 px-3 py-2 text-sm text-uipath-danger">
            <div className="flex min-w-0 items-center gap-2">
              <svg
                aria-hidden
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="shrink-0"
              >
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <span className="truncate">Couldn't refresh runs: {error}</span>
            </div>
            <button
              type="button"
              onClick={handleRetry}
              className="shrink-0 rounded-md border border-uipath-danger/40 bg-white px-2.5 py-1 text-xs font-semibold text-uipath-danger transition hover:bg-uipath-danger/10"
            >
              Retry
            </button>
          </div>
        )}

        {/* =================================================================
            Kanban board — one column per lifecycle status. Each card
            surfaces the full 4-stage pipeline; hover for per-stage
            detail. Status still flows server-side — this is a
            visualization, not a drag-and-drop workflow.
           ================================================================= */}
        <div className="mb-3 flex items-center gap-3">
          <div className="relative flex-1 max-w-md">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search runs…"
              className="w-full rounded-xl border border-uipath-line bg-white/80 px-10 py-2.5 text-sm text-uipath-ink placeholder:text-uipath-muted backdrop-blur focus:border-uipath-orange focus:outline-none"
            />
            <svg
              aria-hidden
              className="pointer-events-none absolute left-3 top-3 text-uipath-muted"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-2 top-2 rounded-md px-1.5 py-0.5 text-[10px] text-uipath-muted hover:bg-uipath-line"
              >
                Clear
              </button>
            )}
          </div>
          <div className="text-[11px] text-uipath-muted whitespace-nowrap">
            {jobs === null
              ? "Loading…"
              : `${filtered.length} of ${counts.all} runs`}
          </div>
        </div>

        {jobs === null ? (
          // Suppress the skeleton if the first load failed — the error
          // banner above is already telling the story; an animated
          // skeleton next to a failure message is confusing.
          error === null ? <JobListSkeleton /> : null
        ) : filtered.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-uipath-line bg-white p-8">
            <EmptyState
              hasAny={(jobs?.length ?? 0) > 0}
              filter={filter}
              query={query}
            />
          </div>
        ) : (
          <KanbanBoard
            jobs={filtered}
            highlight={filter}
            onDelete={handleDelete}
            deletingId={deletingId}
          />
        )}
      </div>
    </div>
  );
}

// ---------- KPI chip ------------------------------------------------------

function KpiChip({
  label,
  value,
  tone,
  active,
  pulse,
  onClick,
}: {
  label: string;
  value: number;
  tone: "navy" | "orange" | "success" | "danger" | "muted";
  active: boolean;
  pulse?: boolean;
  onClick: () => void;
}) {
  const toneBadge: Record<typeof tone, string> = {
    navy: "bg-uipath-navy text-white",
    orange: "bg-uipath-orange text-white",
    success: "bg-uipath-success text-white",
    danger: "bg-uipath-danger text-white",
    muted: "bg-uipath-line text-uipath-slate",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
        active
          ? "border-uipath-orange bg-uipath-orange text-white shadow-sm shadow-uipath-orange/30"
          : "border-uipath-line bg-white text-uipath-slate hover:border-uipath-orange/60 hover:text-uipath-orange"
      }`}
    >
      {pulse && value > 0 && (
        <span className="relative inline-flex h-1.5 w-1.5 shrink-0">
          <span className="absolute inset-0 animate-ping rounded-full bg-uipath-orange opacity-70" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-uipath-orange" />
        </span>
      )}
      <span>{label}</span>
      <span
        className={`inline-flex min-w-[22px] justify-center rounded-full px-1.5 text-[10px] font-bold tabular-nums ${toneBadge[tone]}`}
      >
        {value}
      </span>
    </button>
  );
}

// ---------- Job list row (left column) ------------------------------------

function JobListRow({
  job,
  selected,
  onSelect,
}: {
  job: Job;
  selected: boolean;
  onSelect: () => void;
}) {
  const meta = statusMeta[job.status];
  const title = job.project_name || job.source_filename || job.source_url || "(no source)";
  const progress = useMemo(() => {
    const total = job.stages.length || 1;
    const done = job.stages.filter(
      (s) => s.status === "approved" || s.status === "awaiting_review",
    ).length;
    return Math.round((done / total) * 100);
  }, [job.stages]);

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`group relative flex w-full items-start gap-3 px-4 py-3 text-left transition ${
        selected
          ? "bg-uipath-orangeSoft/60"
          : "bg-transparent hover:bg-uipath-cloud"
      }`}
    >
      {/* Status dot — small indicator instead of a full-height bar. */}
      <span
        className={`absolute left-2 top-4 h-1.5 w-1.5 rounded-full ${meta.dot} ${
          selected ? "opacity-90" : "opacity-70"
        }`}
      />

      <div className="mt-0.5 ml-1 shrink-0">
        <InputTypeIcon type={job.input_type} />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <div
            className="truncate text-sm font-semibold text-uipath-ink group-hover:text-uipath-orangeDark"
            title={title}
          >
            {title}
          </div>
          {job.status === "running" && (
            <span className="relative inline-flex h-1.5 w-1.5 shrink-0">
              <span className="absolute inset-0 animate-ping rounded-full bg-uipath-orange opacity-70" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-uipath-orange" />
            </span>
          )}
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-uipath-muted">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0 text-[9px] font-semibold uppercase tracking-wider ${meta.chip}`}
          >
            {meta.label}
          </span>
          <span>{relativeTime(job.created_at)}</span>
        </div>
        {/* Progress bar */}
        <div className="mt-2 h-1 rounded-full bg-uipath-line overflow-hidden">
          <div
            className={`h-full rounded-full transition-all ${
              job.status === "approved"
                ? "bg-uipath-success"
                : job.status === "failed"
                  ? "bg-uipath-danger"
                  : "bg-uipath-orange"
            }`}
            style={{ width: `${Math.max(progress, job.status === "failed" ? 100 : 8)}%` }}
          />
        </div>
      </div>
    </button>
  );
}

function JobListSkeleton() {
  return (
    <div className="divide-y divide-uipath-line">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="px-4 py-3">
          <div className="h-4 w-2/3 animate-pulse rounded bg-uipath-line" />
          <div className="mt-2 h-3 w-1/3 animate-pulse rounded bg-uipath-line" />
          <div className="mt-2 h-1 w-full animate-pulse rounded bg-uipath-line" />
        </div>
      ))}
    </div>
  );
}

// ---------- Job detail pane (right column) --------------------------------

function JobDetailPane({
  job,
  loading,
  onDelete,
  deleting,
}: {
  job: Job | null;
  loading: boolean;
  onDelete: (jobId: string) => void;
  deleting: boolean;
}) {
  if (loading) {
    return (
      <div className="rounded-2xl border border-uipath-line bg-white/80 backdrop-blur p-6">
        <div className="h-6 w-1/3 animate-pulse rounded bg-uipath-line" />
        <div className="mt-3 h-4 w-2/3 animate-pulse rounded bg-uipath-line" />
        <div className="mt-6 flex gap-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="h-10 w-10 animate-pulse rounded-full bg-uipath-line"
            />
          ))}
        </div>
      </div>
    );
  }

  if (!job) {
    return (
      <div className="flex min-h-[360px] flex-col items-center justify-center rounded-2xl border border-dashed border-uipath-line bg-white px-6 py-10 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-uipath-orangeSoft text-uipath-orange">
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="10" />
            <path d="M12 8v4l3 2" />
          </svg>
        </div>
        <div className="text-sm font-semibold text-uipath-ink">
          Pick a run to preview
        </div>
        <div className="mt-1 text-xs text-uipath-muted">
          Click any row on the left and its details will appear here.
        </div>
      </div>
    );
  }

  const meta = statusMeta[job.status];
  const title = job.project_name || job.source_filename || job.source_url || "(no source)";

  return (
    <div className="rounded-2xl border border-uipath-line bg-white/90 backdrop-blur shadow-card overflow-hidden">
      {/* Header band */}
      <div className="relative px-6 py-5 border-b border-uipath-line">
        <div
          aria-hidden
          className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-uipath-orange via-uipath-orange to-uipath-orange/0"
        />
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <InputTypeIcon type={job.input_type} />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
                {labelForInput(job.input_type)}
              </span>
              <span
                className={`ml-1 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${meta.chip}`}
              >
                {meta.label}
              </span>
            </div>
            <div
              className="mt-2 truncate text-lg font-bold text-uipath-ink"
              title={title}
            >
              {title}
            </div>
            <div className="mt-1 text-[11px] text-uipath-muted">
              Created {relativeTime(job.created_at)} · Updated{" "}
              {relativeTime(job.updated_at)} ·{" "}
              <span className="font-mono">{job.id.slice(0, 12)}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              to={`/jobs/${job.id}`}
              className="btn-primary whitespace-nowrap text-sm"
            >
              Open workspace →
            </Link>
            <button
              type="button"
              onClick={() => onDelete(job.id)}
              disabled={deleting}
              title="Delete this run"
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-uipath-danger/30 bg-white px-3 py-1.5 text-xs font-semibold text-uipath-danger transition hover:bg-uipath-danger/10 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 6h18" />
                <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
              </svg>
              {deleting ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      </div>

      {/* Pipeline section */}
      <div className="px-6 py-5 border-b border-uipath-line">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-uipath-muted">
            Pipeline progress
          </h3>
          <span className="text-[11px] text-uipath-muted">
            {job.stages.length} stage{job.stages.length === 1 ? "" : "s"}
          </span>
        </div>
        <DetailPipeline job={job} />
      </div>

      {/* Error band (if failed) */}
      {job.status === "failed" && job.error && (
        <div className="px-6 py-4 border-b border-uipath-line bg-uipath-danger/5">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-uipath-danger mb-1">
            Error
          </h3>
          <pre className="text-[11px] text-uipath-slate whitespace-pre-wrap font-mono max-h-40 overflow-y-auto">
            {job.error}
          </pre>
        </div>
      )}

      {/* Footer — metadata grid */}
      <div className="px-6 py-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Meta label="Input type" value={labelForInput(job.input_type)} />
          <Meta label="Status" value={meta.label} />
          <Meta label="Stages" value={String(job.stages.length)} />
          <Meta
            label="Last update"
            value={relativeTime(job.updated_at)}
          />
        </div>
      </div>
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-uipath-line bg-uipath-cloud px-3 py-2">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-uipath-muted">
        {label}
      </div>
      <div className="mt-0.5 truncate text-xs font-semibold text-uipath-ink">
        {value}
      </div>
    </div>
  );
}

// Larger pipeline view for the detail pane — reuses LIFECYCLE_STAGES +
// the job's actual stage statuses.
function DetailPipeline({ job }: { job: Job }) {
  const byKind = new Map(job.stages.map((s) => [s.kind, s]));
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
      {LIFECYCLE_STAGES.map((ls, idx) => {
        const s = byKind.get(ls.kind);
        const status = s?.status;
        const bg =
          status === "approved"
            ? "bg-uipath-success text-white"
            : status === "awaiting_review"
              ? "bg-uipath-orange text-white"
              : status === "running"
                ? "bg-uipath-orange text-white animate-pulse"
                : status === "failed"
                  ? "bg-uipath-danger text-white"
                  : ls.available
                    ? "bg-white text-uipath-slate ring-2 ring-uipath-line"
                    : "bg-uipath-cloud text-uipath-muted ring-2 ring-uipath-line/60";
        return (
          <div
            key={ls.kind}
            className="flex shrink-0 items-center gap-1.5"
            title={ls.label}
          >
            <div className="flex flex-col items-center gap-1">
              <div
                className={`flex h-8 w-8 items-center justify-center rounded-full text-[11px] font-bold shadow-sm ${bg}`}
              >
                {idx + 1}
              </div>
              <div className="max-w-[80px] truncate text-[10px] leading-tight text-uipath-slate text-center">
                {ls.label}
              </div>
            </div>
            {idx < LIFECYCLE_STAGES.length - 1 && (
              <div
                className={`h-[2px] w-6 rounded ${
                  status === "approved"
                    ? "bg-uipath-success"
                    : status === "running" || status === "awaiting_review"
                      ? "bg-uipath-orange"
                      : "bg-uipath-line"
                } -mt-6`}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
// ---------- Stat strip card (retained for potential reuse) ---------------

type StatTone = "navy" | "orange" | "success" | "danger" | "muted";

function StatCard({
  label,
  value,
  tone,
  active,
  pulse,
  onClick,
}: {
  label: string;
  value: number;
  tone: StatTone;
  active: boolean;
  pulse?: boolean;
  onClick: () => void;
}) {
  const toneClasses: Record<StatTone, string> = {
    navy: "text-uipath-navy",
    orange: "text-uipath-orange",
    success: "text-uipath-success",
    danger: "text-uipath-danger",
    muted: "text-uipath-muted",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group relative rounded-xl border bg-white px-4 py-3 text-left shadow-sm transition hover:border-uipath-orange/60 hover:shadow-md ${
        active
          ? "border-uipath-orange ring-2 ring-uipath-orange/20"
          : "border-uipath-line"
      }`}
    >
      <div className="flex items-center justify-between">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
          {label}
        </div>
        {pulse && value > 0 && (
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-uipath-orange opacity-70"></span>
            <span className="relative inline-flex h-2 w-2 rounded-full bg-uipath-orange"></span>
          </span>
        )}
      </div>
      <div className={`mt-1 text-2xl font-bold tabular-nums ${toneClasses[tone]}`}>
        {value}
      </div>
    </button>
  );
}

// ---------- Job card ------------------------------------------------------

function JobCard({ job }: { job: Job }) {
  const meta = statusMeta[job.status];
  const title = job.project_name || job.source_filename || job.source_url || "(no source)";
  return (
    <Link
      to={`/jobs/${job.id}`}
      className="group relative flex flex-col overflow-hidden rounded-xl border border-uipath-line bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-uipath-orange/60 hover:shadow-lg"
    >
      {/* Thin top accent — colored by status. Replaces the old full-
          height left bar which read too heavy against the soft
          uipath-cloud canvas. */}
      <div
        className={`absolute inset-x-0 top-0 h-[3px] ${meta.dot} opacity-70`}
      />

      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <InputTypeIcon type={job.input_type} />
            <span className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
              {labelForInput(job.input_type)}
            </span>
          </div>
          <div
            className="mt-1 truncate text-sm font-semibold text-uipath-ink group-hover:text-uipath-orangeDark"
            title={title}
          >
            {title}
          </div>
          <div className="mt-0.5 text-[11px] text-uipath-muted">
            {relativeTime(job.created_at)}
            <span className="mx-1.5">·</span>
            <span className="font-mono">{job.id.slice(0, 8)}</span>
          </div>
        </div>
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider ${meta.chip}`}
        >
          {meta.label}
        </span>
      </div>

      {/* Mini pipeline progress */}
      <div className="mt-4">
        <MiniPipeline stages={job.stages} />
      </div>
    </Link>
  );
}

function MiniPipeline({ stages }: { stages: StageSummary[] }) {
  const byKind = new Map(stages.map((s) => [s.kind, s]));
  return (
    <div className="flex items-center gap-1">
      {LIFECYCLE_STAGES.map((ls, idx) => {
        const s = byKind.get(ls.kind);
        const status = s?.status;
        const cls =
          status === "approved"
            ? "bg-uipath-success"
            : status === "awaiting_review"
              ? "bg-uipath-orange"
              : status === "running"
                ? "bg-uipath-orange animate-pulse"
                : status === "failed"
                  ? "bg-uipath-danger"
                  : ls.available
                    ? "bg-uipath-line"
                    : "bg-uipath-line/60";
        return (
          <div key={ls.kind} className="flex items-center gap-1" title={ls.label}>
            <div
              className={`h-2 w-2 rounded-full ring-2 ring-white ${cls}`}
            />
            {idx < LIFECYCLE_STAGES.length - 1 && (
              <div
                className={`h-[2px] w-5 rounded ${
                  status === "approved"
                    ? "bg-uipath-success/60"
                    : "bg-uipath-line"
                }`}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------- Helpers -------------------------------------------------------

function labelForInput(t: Job["input_type"]) {
  switch (t) {
    case "pdd_doc":
      return "BRD/SOP Document";
    case "video":
      return "Video Recording";
    case "transcript":
      return "Transcript";
    case "meeting_url":
      return "Meeting URL";
  }
}


function relativeTime(iso: string): string {
  const d = new Date(iso);
  const diffMs = Date.now() - d.getTime();
  const sec = Math.max(1, Math.floor(diffMs / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return d.toLocaleDateString();
}

// ---------- Loading skeleton ----------------------------------------------

function JobsGridSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {Array.from({ length: 4 }).map((_, i) => (
        <div
          key={i}
          className="rounded-xl border border-uipath-line bg-white p-5"
        >
          <div className="h-3 w-24 animate-pulse rounded bg-uipath-line" />
          <div className="mt-3 h-4 w-3/4 animate-pulse rounded bg-uipath-line" />
          <div className="mt-2 h-3 w-1/3 animate-pulse rounded bg-uipath-line" />
          <div className="mt-5 flex gap-1">
            {Array.from({ length: 5 }).map((__, j) => (
              <div
                key={j}
                className="h-2 w-2 animate-pulse rounded-full bg-uipath-line"
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------- Empty state ---------------------------------------------------

function EmptyState({
  hasAny,
  filter,
  query,
}: {
  hasAny: boolean;
  filter: Filter;
  query: string;
}) {
  const filtered = hasAny && (filter !== "all" || query.length > 0);
  return (
    <div className="rounded-xl border border-dashed border-uipath-line bg-white px-6 py-12 text-center">
      <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-uipath-orangeSoft text-uipath-orange">
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
          <polyline points="17 8 12 3 7 8" />
          <line x1="12" y1="3" x2="12" y2="15" />
        </svg>
      </div>
      {filtered ? (
        <>
          <div className="text-sm font-semibold text-uipath-ink">
            No jobs match this view
          </div>
          <div className="mt-1 text-xs text-uipath-muted">
            Try clearing the filter or search above.
          </div>
        </>
      ) : (
        <>
          <div className="text-sm font-semibold text-uipath-ink">
            No jobs yet
          </div>
          <div className="mt-1 text-xs text-uipath-muted">
            Upload a process artifact to kick off your first delivery.
          </div>
          <Link to="/" className="btn-primary mt-4 inline-block">
            + New Job
          </Link>
        </>
      )}
    </div>
  );
}
