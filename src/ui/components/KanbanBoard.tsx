
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { Job, StageSummary } from "@/lib/api";
import { LIFECYCLE_STAGES } from "@/components/brand/lifecycle";
import { InputTypeIcon } from "@/components/InputTypeIcon";
import { getInputTypeLabel } from "@/lib/statusLabels";
import { formatRelativeTime, formatDuration } from "@/lib/dateFormat";

// =======================================================================
//  Kanban board view for the jobs list. Columns are the 4 lifecycle
//  STAGES (ADD → ASDD → Test → Code). Each job lands in the column
//  for whichever stage is currently active — i.e., the first stage
//  that isn't yet approved. All-approved runs sit in the Code column.
//  Each card shows the full 4-stage pipeline so reviewers can see the
//  whole journey at a glance. Hovering a card (250 ms delay) reveals
//  a floating popover with per-stage status + timing.
//
//  Status is derived from the backend; users still click into a job
//  to approve/restart, so this is a visualization — no drag-and-drop.
// =======================================================================

type JobStatus = Job["status"];
type JobListHighlight = "all" | "in_progress" | JobStatus;

// Column = stage kind. Order matches the pipeline.
const COLUMN_ORDER: string[] = ["add", "asdd", "test_cases", "code_gen"];

const COLUMN_META: Record<
  string,
  { label: string; accent: string; short: string; sublabel: string }
> = {
  add: {
    label: "Agent Design Document",
    accent: "bg-uipath-navy",
    short: "ADD",
    sublabel: "ADD design draft",
  },
  asdd: {
    label: "Agentic Solution Design Document",
    accent: "bg-uipath-orange",
    short: "ASDD",
    sublabel: "ASDD solution design",
  },
  test_cases: { label: "Test Cases", accent: "bg-uipath-success", short: "TEST", sublabel: "Validation" },
  code_gen: { label: "Code Gen", accent: "bg-uipath-ink", short: "CODE", sublabel: "Studio handoff" },
};

// Cap per column to keep DOM size bounded. Without this, an idle
// system with hundreds of jobs in a single stage column could mount
// thousands of card+pill DOM nodes and stutter the page.
const PER_COLUMN_VISIBLE_LIMIT = 100;

/**
 * Return the stage kind a job is currently sitting on — i.e. the first
 * stage whose status isn't `approved`. If every stage is approved, the
 * job lives in the last column (Code) as a completed run.
 */
function currentStageKind(job: Job): string {
  const sorted = [...job.stages].sort((a, b) => a.order - b.order);
  const active = sorted.find((s) => s.status !== "approved");
  if (active) return normalizeStageKind(active.kind);
  const last = sorted[sorted.length - 1];
  return normalizeStageKind(last?.kind) ?? COLUMN_ORDER[0];
}

type Props = {
  jobs: Job[];
  highlight: JobListHighlight;
  onDelete: (jobId: string) => void | Promise<void>;
  deletingId: string | null;
};

export function KanbanBoard({
  jobs,
  highlight,
  onDelete,
  deletingId,
}: Props) {
  const grouped = useMemo(() => {
    // Pair each job with its parsed updated_at once so the comparator
    // doesn't re-parse on every comparison (sort is O(N log N)).
    type Bucket = { j: Job; t: number };
    const buckets: Record<string, Bucket[]> = {
      add: [],
      asdd: [],
      test_cases: [],
      code_gen: [],
    };
    for (const j of jobs) {
      const kind = currentStageKind(j);
      const t = Date.parse(j.updated_at) || 0;
      const target = kind in buckets ? buckets[kind] : buckets[COLUMN_ORDER[0]];
      target.push({ j, t });
    }
    const out: Record<string, Job[]> = {
      add: [],
      asdd: [],
      test_cases: [],
      code_gen: [],
    };
    for (const key of COLUMN_ORDER) {
      buckets[key].sort((a, b) => b.t - a.t); // most recent first
      out[key] = buckets[key].map((x) => x.j);
    }
    return out;
  }, [jobs]);

  // Hover popover — one instance for the whole board, repositioned per
  // card via the triggering element's bounding rect.
  const [hovered, setHovered] = useState<{
    job: Job;
    rect: DOMRect;
  } | null>(null);
  const hoverShowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const onCardEnter = useCallback((job: Job, rect: DOMRect) => {
    if (hoverHideTimer.current) {
      clearTimeout(hoverHideTimer.current);
      hoverHideTimer.current = null;
    }
    if (hoverShowTimer.current) clearTimeout(hoverShowTimer.current);
    hoverShowTimer.current = setTimeout(() => setHovered({ job, rect }), 250);
  }, []);

  const onCardLeave = useCallback(() => {
    if (hoverShowTimer.current) {
      clearTimeout(hoverShowTimer.current);
      hoverShowTimer.current = null;
    }
    if (hoverHideTimer.current) clearTimeout(hoverHideTimer.current);
    hoverHideTimer.current = setTimeout(() => setHovered(null), 200);
  }, []);

  // Cancel any pending timers when the component unmounts (e.g. during
  // auto-refresh). Otherwise a delayed setHovered could fire after the
  // element is gone and position against a stale rect.
  useEffect(() => {
    return () => {
      if (hoverShowTimer.current) clearTimeout(hoverShowTimer.current);
      if (hoverHideTimer.current) clearTimeout(hoverHideTimer.current);
    };
  }, []);

  return (
    <div className="relative">
      {/* Grid with equal columns — 1 stacked on mobile, 2 on small
          screens, all 4 side-by-side on lg+ so the board always fits
          the viewport without horizontal scroll. min-w-0 on columns
          lets titles truncate instead of pushing out. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {COLUMN_ORDER.map((kind) => {
          const items = grouped[kind] ?? [];
          const hiddenCount =
            items.length > PER_COLUMN_VISIBLE_LIMIT
              ? items.length - PER_COLUMN_VISIBLE_LIMIT
              : 0;
          const visible =
            hiddenCount > 0 ? items.slice(0, PER_COLUMN_VISIBLE_LIMIT) : items;

          return (
            <KanbanColumn
              key={kind}
              kind={kind}
              label={COLUMN_META[kind].label}
              sublabel={COLUMN_META[kind].sublabel}
              accent={COLUMN_META[kind].accent}
              count={items.length}
              hiddenCount={hiddenCount}
            >
              {visible.length === 0 ? (
                <EmptyColumn kind={kind} />
              ) : (
                visible.map((job) => {
                  // Dim cards whose JOB STATUS doesn't match the
                  // currently-active KPI chip filter (e.g. "Failed"
                  // dims non-failed cards across every stage column).
                  const dimmed =
                    highlight !== "all" &&
                    !(
                      highlight === "in_progress" &&
                      (job.status === "running" || job.status === "uploaded")
                    ) &&
                    highlight !== job.status;
                  return (
                    <KanbanCard
                      key={job.id}
                      job={job}
                      dimmed={dimmed}
                      deleting={deletingId === job.id}
                      onDelete={() => void onDelete(job.id)}
                      onHover={(rect) => onCardEnter(job, rect)}
                      onUnhover={onCardLeave}
                    />
                  );
                })
              )}
            </KanbanColumn>
          );
        })}
      </div>

      {hovered && (
        <HoverDetail
          job={hovered.job}
          anchor={hovered.rect}
          onEnter={() => {
            if (hoverHideTimer.current) clearTimeout(hoverHideTimer.current);
          }}
          onLeave={onCardLeave}
        />
      )}
    </div>
  );
}

// ---------- KanbanColumn ---------------------------------------------

function KanbanColumn({
  kind,
  label,
  sublabel,
  accent,
  count,
  hiddenCount,
  children,
}: {
  kind: string;
  label: string;
  sublabel: string;
  accent: string;
  count: number;
  hiddenCount: number;
  children: React.ReactNode;
}) {
  const [bumping, setBumping] = useState(false);
  const prevCountRef = useRef(count);
  useEffect(() => {
    if (prevCountRef.current !== count) {
      prevCountRef.current = count;
      setBumping(true);
      const t = setTimeout(() => setBumping(false), 300);
      return () => clearTimeout(t);
    }
  }, [count]);

  return (
    <section
      aria-label={label}
      className="min-w-0 flex flex-col overflow-hidden rounded-lg border border-line2 bg-surface shadow-sm"
    >
      <div className={`h-1 ${accent}`} aria-hidden />
      <header className="z-10 flex items-center justify-between gap-2 border-b border-line2 bg-surface px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${accent}`} aria-hidden />
            <span className="text-[11px] font-bold uppercase leading-snug tracking-wider text-uipath-ink">
              {label}
            </span>
          </div>
          <div className="mt-0.5 truncate text-[10px] text-uipath-muted">
            {sublabel}
          </div>
        </div>
        <span
          className={`shrink-0 rounded-md border border-line2 bg-canvas px-2 py-0.5 text-[11px] font-semibold tabular-nums text-uipath-muted ${
            bumping ? "animate-count-bump inline-block" : ""
          }`}
        >
          {count}
        </span>
      </header>
      <div className="min-h-[240px] flex-1 space-y-2 overflow-y-auto p-2 max-h-[calc(100vh-240px)]">
        {children}
        {hiddenCount > 0 && (
          <div className="text-center text-[11px] text-uipath-muted py-1">
            + {hiddenCount} more runs
          </div>
        )}
      </div>
    </section>
  );
}

// ---------- KanbanCard -----------------------------------------------

function KanbanCard({
  job,
  dimmed,
  deleting,
  onDelete,
  onHover,
  onUnhover,
}: {
  job: Job;
  dimmed: boolean;
  deleting: boolean;
  onDelete: () => void;
  onHover: (rect: DOMRect) => void;
  onUnhover: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const handleEnter = () => {
    if (ref.current) onHover(ref.current.getBoundingClientRect());
  };
  const title = job.project_name || job.source_filename || job.source_url || `#${job.id.slice(0, 8)}`;
  const subtitle = job.project_name
    ? job.source_filename || job.source_url || `#${job.id.slice(0, 8)}`
    : `#${job.id.slice(0, 8)}`;

  // Shimmer the card when *this* job is awaiting review — orthogonal to
  // the column kind now that columns represent stages, not statuses.
  const shimmer = job.status === "awaiting_review";

  return (
    <div
      ref={ref}
      onMouseEnter={handleEnter}
      onMouseLeave={onUnhover}
      className={`group relative animate-kanban-card-in overflow-hidden rounded-lg border border-line2 bg-surface transition-all hover:-translate-y-0.5 hover:border-uipath-orange/50 hover:shadow-card ${
        dimmed ? "opacity-50" : "opacity-100"
      }`}
    >
      {shimmer && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 overflow-hidden"
        >
          <div className="absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-uipath-orange/15 to-transparent animate-shimmer-once" />
        </div>
      )}
      <Link
        to={`/jobs/${job.id}`}
        className="block rounded-lg px-2.5 pb-2 pt-2 focus:outline-none focus:ring-2 focus:ring-uipath-orange/40"
      >
        <div className="flex items-start gap-2 min-w-0">
          <InputTypeIcon type={job.input_type} size="sm" />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-uipath-ink truncate leading-tight">
              {title}
            </div>
            <div className="text-[10px] text-uipath-muted truncate mt-0.5">
              {subtitle} · {formatRelativeTime(job.updated_at)}
            </div>
          </div>
        </div>

        <div className="mt-1.5 flex items-center gap-1 flex-wrap">
          {LIFECYCLE_STAGES.map((ls) => {
            const stage = job.stages.find((s) => normalizeStageKind(s.kind) === ls.kind);
            return (
              <StagePill
                key={ls.kind}
                kind={ls.kind}
                label={shortLabel(ls.kind)}
                status={stage?.status ?? "pending"}
              />
            );
          })}
        </div>
      </Link>

      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onDelete();
        }}
        disabled={deleting}
        className="absolute top-1.5 right-1.5 w-6 h-6 rounded-md text-uipath-muted opacity-0 group-hover:opacity-100 hover:bg-uipath-danger/10 hover:text-uipath-danger transition disabled:opacity-60 disabled:cursor-not-allowed"
        title="Delete run"
        aria-label="Delete run"
      >
        {deleting ? (
          <span className="block w-3 h-3 mx-auto rounded-full border-2 border-uipath-muted border-t-transparent animate-spin" />
        ) : (
          <svg
            viewBox="0 0 20 20"
            fill="currentColor"
            className="w-3.5 h-3.5 mx-auto"
            aria-hidden
          >
            <path
              fillRule="evenodd"
              d="M8.75 1.5a1.25 1.25 0 00-1.25 1.25v.5H4a.75.75 0 000 1.5h.417l.79 11.062A2.75 2.75 0 007.95 18.5h4.1a2.75 2.75 0 002.743-2.688L15.583 4.75H16a.75.75 0 000-1.5h-3.5v-.5A1.25 1.25 0 0011.25 1.5h-2.5zM9 4.25v-.5a.25.25 0 01.25-.25h1.5a.25.25 0 01.25.25v.5H9z"
              clipRule="evenodd"
            />
          </svg>
        )}
      </button>
    </div>
  );
}

// ---------- StagePill ------------------------------------------------

type StageStatus = StageSummary["status"] | "pending";

function StagePill({
  kind,
  label,
  status,
}: {
  kind: string;
  label: string;
  status: StageStatus;
}) {
  const meta = STAGE_PILL_META[status];
  // No `title` attribute — the card's hover popover is the one source
  // of truth for stage details, and a native title tooltip competing
  // with a custom popover makes the UI feel doubled-up.
  return (
    <div
      className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-bold uppercase tracking-wider ${meta.className}`}
      aria-label={`${label}: ${meta.a11y}`}
    >
      <StageIcon status={status} />
      <span>{label}</span>
    </div>
  );
}

const STAGE_PILL_META: Record<
  StageStatus,
  { className: string; a11y: string }
> = {
  pending: {
    className: "border-uipath-line bg-uipath-cloud/50 text-uipath-muted",
    a11y: "Pending",
  },
  running: {
    className:
      "border-uipath-orange/40 text-uipath-orangeDark animate-pipeline-pulse",
    a11y: "Running",
  },
  awaiting_review: {
    className:
      "border-uipath-orange bg-uipath-orangeSoft text-uipath-orangeDark",
    a11y: "Awaiting review",
  },
  approved: {
    className:
      "border-uipath-success/40 bg-uipath-success/10 text-uipath-success",
    a11y: "Approved",
  },
  failed: {
    className: "border-uipath-danger/40 bg-uipath-danger/10 text-uipath-danger",
    a11y: "Failed",
  },
};

function StageIcon({ status }: { status: StageStatus }) {
  switch (status) {
    case "approved":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="currentColor"
          className="w-3 h-3"
          aria-hidden
        >
          <path
            fillRule="evenodd"
            d="M16.7 5.3a1 1 0 010 1.4l-7.4 7.4a1 1 0 01-1.4 0l-3.6-3.6a1 1 0 111.4-1.4L9 12.19l6.3-6.3a1 1 0 011.4 0z"
            clipRule="evenodd"
          />
        </svg>
      );
    case "running":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          className="w-3 h-3 animate-spin"
          aria-hidden
        >
          <path d="M10 2a8 8 0 018 8" />
        </svg>
      );
    case "awaiting_review":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="currentColor"
          className="w-3 h-3"
          aria-hidden
        >
          <circle cx="10" cy="10" r="5" />
        </svg>
      );
    case "failed":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="currentColor"
          className="w-3 h-3"
          aria-hidden
        >
          <path
            fillRule="evenodd"
            d="M10 18a8 8 0 100-16 8 8 0 000 16zM7.28 6.22a.75.75 0 00-1.06 1.06L8.94 10l-2.72 2.72a.75.75 0 101.06 1.06L10 11.06l2.72 2.72a.75.75 0 101.06-1.06L11.06 10l2.72-2.72a.75.75 0 00-1.06-1.06L10 8.94 7.28 6.22z"
            clipRule="evenodd"
          />
        </svg>
      );
    case "pending":
    default:
      return <span aria-hidden className="w-1 h-1 rounded-full bg-current" />;
  }
}

// ---------- HoverDetail ----------------------------------------------

function HoverDetail({
  job,
  anchor,
  onEnter,
  onLeave,
}: {
  job: Job;
  anchor: DOMRect;
  onEnter: () => void;
  onLeave: () => void;
}) {
  // Position below the card. Flip above if near the bottom of the
  // viewport; flip to the left if near the right edge.
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const pw = node.offsetWidth;
    const ph = node.offsetHeight;
    const GAP = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let top = anchor.bottom + GAP;
    let left = anchor.left;
    if (top + ph > vh - 12) top = Math.max(12, anchor.top - ph - GAP);
    if (left + pw > vw - 12) left = Math.max(12, vw - pw - 12);
    setPos({ top, left });
  }, [anchor]);

  return (
    <div
      ref={ref}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{ position: "fixed", top: pos.top, left: pos.left, zIndex: 50 }}
      className="w-[340px] rounded-lg border border-uipath-line bg-white shadow-card px-4 py-3 text-xs animate-node-enter"
      role="dialog"
      aria-label={`Run ${job.project_name || job.id} details`}
    >
      {/* Header — full metadata the card doesn't have room for. */}
      <div className="pb-2 border-b border-uipath-line">
        <div className="text-sm font-semibold text-uipath-ink truncate">
          {job.project_name || job.source_filename || job.source_url || "Untitled run"}
        </div>
        {(job.source_filename || job.source_url) && job.project_name && (
          <div className="text-[11px] text-uipath-muted truncate mt-0.5">
            {job.source_filename || job.source_url}
          </div>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-uipath-muted">
          <span>#{job.id.slice(0, 8)}</span>
          <span>·</span>
          <span>{getInputTypeLabel(job.input_type)}</span>
          <span>·</span>
          <span>Created {formatRelativeTime(job.created_at)}</span>
          {job.updated_at !== job.created_at && (
            <>
              <span>·</span>
              <span>Updated {formatRelativeTime(job.updated_at)}</span>
            </>
          )}
        </div>
      </div>

      {/* Stage timings — the detail the card's pills don't show.
          No pill icons here; status is already visible on the card. */}
      <ul className="mt-2 space-y-1.5">
        {LIFECYCLE_STAGES.map((ls) => {
          const stage = job.stages.find((s) => normalizeStageKind(s.kind) === ls.kind);
          const status: StageStatus = stage?.status ?? "pending";
          return (
            <li
              key={ls.kind}
              className="flex items-baseline justify-between gap-2"
            >
              <span className="text-uipath-ink font-medium truncate">
                {ls.label}
              </span>
              <span className={`text-[10px] whitespace-nowrap ${STAGE_DETAIL_TONE[status]}`}>
                {stageDetailLabel(stage, status)}
              </span>
            </li>
          );
        })}
      </ul>

      {job.error && (
        <div className="mt-2 rounded-md border border-uipath-danger/30 bg-uipath-danger/5 px-2 py-1 text-[11px] text-uipath-danger">
          {job.error}
        </div>
      )}
      <div className="mt-2 text-[10px] text-uipath-muted">Click card to open run →</div>
    </div>
  );
}

// Colour the per-stage timing text to carry a hint of status without
// re-drawing the pill the card already shows.
const STAGE_DETAIL_TONE: Record<StageStatus, string> = {
  pending: "text-uipath-muted",
  running: "text-uipath-orangeDark",
  awaiting_review: "text-uipath-orangeDark",
  approved: "text-uipath-success",
  failed: "text-uipath-danger",
};

// ---------- EmptyColumn ----------------------------------------------

function EmptyColumn({ kind }: { kind: string }) {
  const hint: Record<string, string> = {
    add: "No runs currently in the Agent Design Document stage.",
    asdd: "No runs currently in the Agentic Solution Design Document stage.",
    test_cases: "No runs currently in the Test Cases stage.",
    code_gen: "No completed runs yet.",
  };
  return (
    <div className="text-center text-[11px] text-uipath-muted italic py-6 px-3">
      {hint[kind] ?? "No runs here."}
    </div>
  );
}

// ---------- Helpers ---------------------------------------------------

function shortLabel(kind: string): string {
  if (kind === "add" || kind === "pdd") return "ADD";
  if (kind === "asdd" || kind === "sdd") return "ASDD";
  if (kind === "test_cases") return "Test";
  if (kind === "code_gen") return "Code";
  return kind;
}

function normalizeStageKind(kind: string | undefined): string {
  if (kind === "pdd" || kind === "add") return "add";
  if (kind === "sdd" || kind === "asdd") return "asdd";
  return kind ?? "add";
}

function stageDetailLabel(stage: StageSummary | undefined, status: StageStatus): string {
  if (!stage) return "Pending";
  if (status === "running") {
    if (!stage.started_at) return "Running";
    const startedMs = new Date(stage.started_at).getTime();
    if (!Number.isFinite(startedMs)) return "Running";
    return `Running · ${formatDuration(Date.now() - startedMs)}`;
  }
  if (status === "approved") {
    if (stage.completed_at)
      return `Approved · ${new Date(stage.completed_at).toLocaleTimeString()}`;
    return "Approved";
  }
  if (status === "awaiting_review") return "Awaiting review";
  if (status === "failed")
    return stage.error ? `Failed — ${stage.error.slice(0, 40)}` : "Failed";
  return "Pending";
}
