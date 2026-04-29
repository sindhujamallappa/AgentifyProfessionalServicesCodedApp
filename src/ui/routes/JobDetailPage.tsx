
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { Link } from "react-router-dom";

import {
  approveStage,
  cloneJob,
  deleteJob,
  fetchHealth,
  getJob,
  getStage,
  resolveImageUrlsInMarkdownAsync,
  rewriteImageUrlsForRender,
  restartStage,
  stageDocxUrl,
  stageXlsxUrl,
  type HealthInfo,
  type Job,
  type StageDetail,
  type StageSummary,
} from "@/lib/api";
import { lazy, Suspense } from "react";
import { subscribeJobEvents } from "@/lib/sse";
import { pingStageLive } from "@/lib/stageLiveness";
import { StudioHandoffView } from "@/components/StudioHandoffView";
import { getStageLabel, LIFECYCLE_STAGES } from "@/components/brand/lifecycle";
import { getInputTypeLabel } from "@/lib/statusLabels";
import { formatDuration } from "@/lib/dateFormat";
import { confirmDeleteJob } from "@/lib/confirms";
import {
  markJobDeleteDone,
  markJobDeleteFailed,
  markJobDeletePending,
} from "@/lib/pendingJobDeletes";

// Lazy-load the heavy review/edit surfaces so the JobDetail chunk stays
// small. None of these are needed for the streaming-while-running view
// that the page first paints — they only mount once a stage has output.
const ImageGallery = lazy(() =>
  import("@/components/ImageGallery").then((m) => ({ default: m.ImageGallery })),
);
const DocumentEditor = lazy(() =>
  import("@/components/DocumentEditor").then((m) => ({
    default: m.DocumentEditor,
  })),
);
const TestCaseEditor = lazy(() =>
  import("@/components/TestCaseEditor").then((m) => ({
    default: m.TestCaseEditor,
  })),
);

function PanelFallback({ title = "Opening review" }: { title?: string }) {
  return (
    <div className="rounded-lg border border-line2 bg-surface p-6">
      <div className="mb-4 truncate text-sm font-semibold text-uipath-ink" title={title}>
        {title}
      </div>
      <div className="h-4 w-1/3 animate-pulse rounded bg-uipath-line" />
      <div className="mt-3 h-3 w-2/3 animate-pulse rounded bg-uipath-line" />
      <div className="mt-3 h-3 w-1/2 animate-pulse rounded bg-uipath-line" />
    </div>
  );
}

const RESTART_STALE_GUARD_MS = 20_000;

function parseMaybeTime(value?: string | null): number {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

function isRestartVisibleOnSummary(s: StageSummary, requestedAt: number): boolean {
  const startedAt = parseMaybeTime(s.started_at);
  if (s.status === "running" && (!Number.isFinite(startedAt) || startedAt >= requestedAt - 1_000)) {
    return true;
  }

  const completedAt = parseMaybeTime(s.completed_at);
  if (
    (s.status === "awaiting_review" || s.status === "approved" || s.status === "failed") &&
    Number.isFinite(completedAt) &&
    completedAt >= requestedAt - 1_000
  ) {
    return true;
  }

  return false;
}

function isRestartVisibleOnDetail(s: StageDetail, requestedAt: number): boolean {
  const startedAt = parseMaybeTime(s.started_at);
  if (s.status === "running" && (!Number.isFinite(startedAt) || startedAt >= requestedAt - 1_000)) {
    return true;
  }

  const completedAt = parseMaybeTime(s.completed_at);
  if (
    (s.status === "awaiting_review" || s.status === "approved" || s.status === "failed") &&
    Number.isFinite(completedAt) &&
    completedAt >= requestedAt - 1_000
  ) {
    return true;
  }

  return false;
}

function keepOptimisticRestart(job: Job, guards: Map<string, number>): Job {
  if (guards.size === 0) return job;
  const now = Date.now();
  let changed = false;
  const stages = job.stages.map((s) => {
    const requestedAt = guards.get(s.id);
    if (!requestedAt) return s;
    if (isRestartVisibleOnSummary(s, requestedAt)) {
      if (s.status !== "running") guards.delete(s.id);
      return s;
    }
    if (now - requestedAt > RESTART_STALE_GUARD_MS) {
      guards.delete(s.id);
      return s;
    }
    changed = true;
    return {
      ...s,
      status: "running" as const,
      started_at: new Date(requestedAt).toISOString(),
      completed_at: null,
      error: null,
    };
  });
  return changed ? { ...job, status: "running", stages } : job;
}

// Labels for the per-stage download buttons in the Hero. Keys must
// match a stage `kind` in the backend. Adding a new downloadable
// stage = add an entry here + extend the kinds array in the Hero.
const STAGE_DOWNLOAD_LABELS: Record<string, string> = {
  add: "Download ADD",
  asdd: "Download ASDD",
  pdd: "Download ADD",
  sdd: "Download ASDD",
  test_cases: "Download Test Case",
  // code_gen intentionally omitted — the stage is now a Studio handoff
  // with no file artifact to download. The panel itself has the
  // "Open in UiPath Studio" action.
};

// Labels for the per-stage "view inline draft" buttons in the Hero.
const STAGE_VIEW_LABELS: Record<string, string> = {
  add: "View ADD",
  asdd: "View ASDD",
  pdd: "View ADD",
  sdd: "View ASDD",
  test_cases: "View Test Cases",
  code_gen: "View Studio Handoff",
};

const STAGE_DOCUMENT_TITLES: Record<string, string> = {
  add: "Agent Design Document (ADD)",
  asdd: "Agentic Solution Design Document (ASDD)",
  pdd: "Agent Design Document (ADD)",
  sdd: "Agentic Solution Design Document (ASDD)",
  test_cases: "Test Cases",
  code_gen: "Studio Handoff",
};

function runDisplayName(job: Job): string {
  return job.project_name || job.source_filename || job.source_url || `Run ${job.id.slice(0, 8)}`;
}

function documentTitleForStage(kind: string | undefined): string {
  if (!kind) return "Generated Output";
  return STAGE_DOCUMENT_TITLES[kind] ?? getStageLabel(kind);
}

function stageKindMatches(actual: string | undefined, expected: string): boolean {
  if (actual === expected) return true;
  if (expected === "add") return actual === "pdd";
  if (expected === "asdd") return actual === "sdd";
  return false;
}

function isDocumentStage(kind: string | undefined): boolean {
  return kind === "add" || kind === "asdd" || kind === "pdd" || kind === "sdd";
}

function isAddStage(kind: string | undefined): boolean {
  return kind === "add" || kind === "pdd";
}

function reviewDocumentTitle(job: Job, kind: string | undefined): string {
  return `${runDisplayName(job)} - ${documentTitleForStage(kind)}`;
}
import "streamdown/styles.css";

export default function JobDetailPage() {
  const params = useParams<{ id: string }>();
  const jobId = params.id ?? "";
  const navigate = useNavigate();
  const location = useLocation();

  // Fail fast if the route param is missing — every fetch downstream would
  // otherwise return "job not found" and confuse the user.
  if (!params.id) {
    return (
      <div className="page-shell py-12 text-sm text-uipath-danger">
        Missing job id in URL.
      </div>
    );
  }

  // UploadForm passes the just-created Job via router state so we can
  // paint the hero + stage rail without waiting for the first poll tick.
  // Gated on fromUpload so a browser-forward with stale history is ignored.
  const [job, setJob] = useState<Job | null>(() => {
    const s = location.state as { job?: Job; fromUpload?: boolean } | null;
    return s?.fromUpload && s.job?.id === jobId ? s.job : null;
  });
  const [stage, setStage] = useState<StageDetail | null>(null);
  const [activeStageId, setActiveStageId] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [approving, setApproving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Stages that no live tab is currently executing. Detected via the
  // BroadcastChannel ping in stageLiveness — see also runStage's responder.
  const [orphanStages, setOrphanStages] = useState<Set<string>>(() => new Set());
  const [dismissedOrphans, setDismissedOrphans] = useState<Set<string>>(() => new Set());
  const lastPingedAt = useRef<Map<string, number>>(new Map());
  const restartRequestedAtRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    fetchHealth()
      .then(setHealth)
      .catch((err) => console.debug("[JobDetailPage] fetchHealth failed:", err));
  }, []);

  // Detect orphaned `running` stages: a stage whose row says "running" but
  // no tab is actually executing it (the original tab refreshed/closed
  // mid-LLM-call). Skips the first 30s after `started_at` to avoid
  // false-positives on legitimate slow calls.
  useEffect(() => {
    if (!job) return;
    const GRACE_MS = 30_000;
    const PING_THROTTLE_MS = 10_000;
    const now = Date.now();
    const pings: Promise<void>[] = [];
    for (const s of job.stages) {
      if (s.status !== "running") {
        if (orphanStages.has(s.id)) {
          setOrphanStages((prev) => {
            const next = new Set(prev);
            next.delete(s.id);
            return next;
          });
        }
        continue;
      }
      const startedAt = s.started_at ? Date.parse(s.started_at) : now;
      if (!Number.isFinite(startedAt) || now - startedAt < GRACE_MS) continue;
      const lastPing = lastPingedAt.current.get(s.id) ?? 0;
      if (now - lastPing < PING_THROTTLE_MS) continue;
      lastPingedAt.current.set(s.id, now);
      pings.push(
        pingStageLive(s.id).then((alive) => {
          setOrphanStages((prev) => {
            const has = prev.has(s.id);
            if (alive && has) {
              const next = new Set(prev);
              next.delete(s.id);
              return next;
            }
            if (!alive && !has) {
              const next = new Set(prev);
              next.add(s.id);
              return next;
            }
            return prev;
          });
        }),
      );
    }
    // Fire-and-forget; effect cleanup unnecessary (the ping helper closes
    // its own BroadcastChannel after timeout).
    void Promise.all(pings).catch((err) =>
      console.warn("[JobDetailPage] orphan ping failed:", err),
    );
  }, [job, orphanStages]);

  // Manual refresh used by mutation handlers and the error-banner Retry
  // button. Polling is owned by subscribeJobEvents below; this just bursts
  // a single fresh getJob through the same cache + state path.
  const handleRefresh = useCallback(async () => {
    try {
      const j = await getJob(jobId, { force: true });
      setJob(j);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [jobId]);

  // Restart by stage id, used by the orphan banner. Mirrors onRestart but
  // doesn't depend on the active stage. Optimistically flips the row to
  // `running` so the UI moves immediately; the polling tick reconciles.
  const onRestartOrphan = useCallback(
    async (stageId: string) => {
      setError(null);
      const requestedAt = Date.now();
      const startedAt = new Date(requestedAt).toISOString();
      restartRequestedAtRef.current.set(stageId, requestedAt);
      setOrphanStages((prev) => {
        const next = new Set(prev);
        next.delete(stageId);
        return next;
      });
      setJob((prev) =>
        prev
          ? {
              ...prev,
              stages: prev.stages.map((s) =>
                s.id === stageId
                  ? {
                      ...s,
                      status: "running" as const,
                      started_at: startedAt,
                      completed_at: null,
                      error: null,
                    }
                  : s,
              ),
            }
          : prev,
      );
      setRestarting(true);
      try {
        await restartStage(stageId);
      } catch (e) {
        restartRequestedAtRef.current.delete(stageId);
        setError(e instanceof Error ? e.message : String(e));
        void handleRefresh();
      } finally {
        setRestarting(false);
      }
    },
    [handleRefresh],
  );

  const onApprove = async () => {
    if (!stage || !job) return;
    // Optimistic update: flip the current stage to approved and jump to the
    // next stage's canvas immediately. Previously we awaited approveStage +
    // getJob serially before moving the UI, which produced a visible
    // multi-second pause. The polling subscription reconciles any drift
    // a tick later.
    const approvedId = stage.id;
    const completedAt = new Date().toISOString();
    const optimisticStages = job.stages.map((s) =>
      s.id === approvedId
        ? { ...s, status: "approved" as const, completed_at: completedAt }
        : s,
    );
    const nextStage =
      optimisticStages.find((s) => s.status !== "approved") ??
      optimisticStages[optimisticStages.length - 1];
    const previousJob = job;
    setJob({ ...job, stages: optimisticStages });
    if (nextStage) setActiveStageId(nextStage.id);
    setError(null);
    setApproving(true);
    try {
      await approveStage(approvedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      // Roll back the optimistic state so the user can retry.
      setJob(previousJob);
    } finally {
      setApproving(false);
    }
  };

  // Switch the active stage to a previously-completed one. The fetch is
  // handled by the [activeStageId] effect below; clicking a stage button
  // is a pure state update.
  const onSelectStage = useCallback((stageId: string) => {
    setActiveStageId(stageId);
  }, []);

  // Restart the current stage (used by "Restart" on failed stages and
  // "Reject & retry" during HITL review). Optimistic: flip the active row
  // to `running` immediately and drop its output so the canvas swaps to
  // the running-state placeholder; let the polling tick reconcile.
  const onRestart = useCallback(
    async (confirmMessage?: string) => {
      if (!stage) return;
      if (confirmMessage && !window.confirm(confirmMessage)) return;
      const stageId = stage.id;
      const requestedAt = Date.now();
      const startedAt = new Date(requestedAt).toISOString();
      restartRequestedAtRef.current.set(stageId, requestedAt);
      setError(null);
      setStage((prev) =>
        prev && prev.id === stageId
          ? {
              ...prev,
              status: "running",
              error: null,
              output: null,
              started_at: startedAt,
              completed_at: null,
            }
          : prev,
      );
      setJob((prev) =>
        prev
          ? {
              ...prev,
              stages: prev.stages.map((s) =>
                s.id === stageId
                  ? {
                      ...s,
                      status: "running" as const,
                      started_at: startedAt,
                      completed_at: null,
                      error: null,
                    }
                  : s,
              ),
            }
          : prev,
      );
      setRestarting(true);
      try {
        await restartStage(stageId);
      } catch (e) {
        restartRequestedAtRef.current.delete(stageId);
        setError(e instanceof Error ? e.message : String(e));
        void handleRefresh();
      } finally {
        setRestarting(false);
      }
    },
    [handleRefresh, stage],
  );

  // Start a brand-new job using the same source file. Redirects to the
  // new job's workspace on success.
  const onStartFresh = useCallback(async () => {
    if (!job) return;
    if (
      !window.confirm(
        "Start a fresh run? This creates a new job using the same source file — the current job will stay as-is.",
      )
    ) {
      return;
    }
    setCloning(true);
    setError(null);
    try {
      const res = await cloneJob(job.id);
      navigate(`/jobs/${res.job_id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCloning(false);
    }
  }, [job, navigate]);

  // Delete can take a while because the backend purges bucket files and
  // related entity rows. Mark it pending and leave immediately; JobsPage hides
  // the run while cleanup continues and restores it if deletion fails.
  const onDelete = useCallback(async () => {
    if (!job) return;
    const label = job.project_name || job.source_filename || job.source_url || job.id.slice(0, 8);
    if (!(await confirmDeleteJob(label))) {
      return;
    }
    const jobIdToDelete = job.id;
    setDeleting(true);
    setError(null);
    markJobDeletePending(jobIdToDelete);
    navigate("/jobs", { replace: true });
    void deleteJob(jobIdToDelete)
      .then(() => markJobDeleteDone(jobIdToDelete))
      .catch((e) => {
        const message = e instanceof Error ? e.message : String(e);
        console.warn("[JobDetailPage] delete failed:", e);
        markJobDeleteFailed(jobIdToDelete, label, message);
      });
  }, [job, navigate]);

  // Subscribe to the polling job-event stream. This is the page's *only*
  // getJob source — `onJob` updates state on every tick. The synthetic
  // event channel (`onEvent`) used to feed a live timeline + token preview
  // that have been removed; we ignore it now. `subscribeJobEvents` is
  // visibility-aware (paused while the tab is hidden) and overlap-safe.
  useEffect(() => {
    const unsub = subscribeJobEvents(
      jobId,
      () => {},
      {
        onJob: (j) => {
          const nextJob = keepOptimisticRestart(j, restartRequestedAtRef.current);
          setJob(nextJob);
          setError(null);
          // Pick the active stage on the first tick. User-driven
          // selection via onSelectStage afterwards is preserved.
          setActiveStageId((curr) => {
            if (curr) return curr;
            const current =
              nextJob.stages.find((s) => s.status !== "approved") ??
              nextJob.stages[nextJob.stages.length - 1];
            return current?.id ?? null;
          });
        },
        onError: (err) => {
          setError(err instanceof Error ? err.message : String(err));
        },
      },
    );
    return unsub;
  }, [jobId]);

  // Refetch trigger: a primitive string of the active row's status +
  // start/completion timestamps. Depending on `job?.stages` directly re-ran the
  // effect every poll tick (new array ref each time) even when nothing
  // about the active stage had changed; this collapses it to a single
  // primitive so the effect only fires when state that actually matters
  // for the StageDetail flips.
  const activeRow = job?.stages.find((s) => s.id === activeStageId);
  const activeStageForDisplay = (() => {
    if (!stage) return activeRow ?? null;
    if (!activeRow || stage.id !== activeRow.id) return stage;
    if (
      stage.status !== activeRow.status ||
      stage.started_at !== activeRow.started_at ||
      stage.completed_at !== activeRow.completed_at
    ) {
      return activeRow;
    }
    return stage;
  })();
  const activeRowVersion = activeRow
    ? `${activeRow.status}:${activeRow.started_at ?? ""}:${activeRow.completed_at ?? ""}`
    : "";

  useEffect(() => {
    if (!activeStageId) return;
    let cancelled = false;
    getStage(activeStageId)
      .then((s) => {
        if (cancelled) return;
        const restartRequestedAt = restartRequestedAtRef.current.get(activeStageId);
        if (
          restartRequestedAt &&
          !isRestartVisibleOnDetail(s, restartRequestedAt) &&
          Date.now() - restartRequestedAt <= RESTART_STALE_GUARD_MS
        ) {
          return;
        }
        if (restartRequestedAt && isRestartVisibleOnDetail(s, restartRequestedAt)) {
          restartRequestedAtRef.current.delete(activeStageId);
        }
        setStage(s);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [activeStageId, activeRowVersion]);

  // "What is the agent doing right now" — drives Hero's status line and
  // the running-canvas loader subtitle. Derived from the stage's status
  // and kind; no event feed needed.
  const currentActivity = useMemo(() => {
    if (!activeStageForDisplay) return "";
    switch (activeStageForDisplay.status) {
      case "running":
        return runningSubtitle(activeStageForDisplay.kind);
      case "awaiting_review":
        return "Awaiting your review";
      case "approved":
        return "Approved";
      case "failed":
        return "Failed";
      default:
        return "";
    }
  }, [activeStageForDisplay]);

  useEffect(() => {
    const kind = activeStageForDisplay?.kind;
    const status = activeStageForDisplay?.status;
    if (!isDocumentStage(kind) || status === "pending") return;
    void import("@/components/DocumentEditor")
      .then((m) => m.preloadDocumentEditorSchema(kind))
      .catch((err) => console.debug("[JobDetailPage] document editor preload failed:", err));
  }, [activeStageForDisplay?.kind, activeStageForDisplay?.status]);

  // First-load failure: no job state to render. Show a focused error block
  // with retry — this is the only path that fully replaces the workspace.
  if (!job && error) {
    return (
      <div className="page-shell py-12">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-uipath-danger/30 bg-uipath-danger/5 px-4 py-3 text-sm text-uipath-danger">
          <span className="truncate">Couldn't load this run: {error}</span>
          <button
            type="button"
            onClick={handleRefresh}
            className="shrink-0 rounded-md border border-uipath-danger/40 bg-white px-2.5 py-1 text-xs font-semibold text-uipath-danger transition hover:bg-uipath-danger/10"
          >
            Retry
          </button>
        </div>
        <Link to="/jobs" className="btn-ghost mt-4 inline-block">
          ← Back to Jobs
        </Link>
      </div>
    );
  }

  if (!job) {
    return (
      <div className="page-shell py-16">
        <div className="animate-pulse space-y-4">
          <div className="h-8 w-48 rounded bg-uipath-line" />
          <div className="h-48 rounded-lg bg-uipath-line/60" />
        </div>
      </div>
    );
  }

  const processName = runDisplayName(job);
  const status = activeStageForDisplay?.status ?? job.status;
  const isRunning = status === "running" || status === "uploaded" || status === "pending";
  const isReview = status === "awaiting_review";
  const isApproved = status === "approved";
  const isFailed = status === "failed" || job.status === "failed";

  return (
    <div className="relative min-h-screen">
      <Hero
        job={job}
        stage={stage}
        startedAtMs={new Date(job.created_at).getTime()}
        clockRunning={isRunning || isReview}
        isRunning={isRunning}
        isReview={isReview}
        isApproved={isApproved}
        isFailed={isFailed}
        approving={approving}
        restarting={restarting}
        cloning={cloning}
        deleting={deleting}
        onApprove={onApprove}
        onRestart={onRestart}
        onStartFresh={onStartFresh}
        onDelete={onDelete}
        onSelectStage={onSelectStage}
        currentActivity={currentActivity}
        health={health}
      />

      <div className="page-shell py-5">
        {/* Non-blocking error banner — workspace stays usable while polling
            retries on backoff. */}
        {error && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-uipath-danger/30 bg-uipath-danger/5 px-3 py-2 text-sm text-uipath-danger">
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
              <span className="truncate">Couldn't refresh: {error}</span>
            </div>
            <button
              type="button"
              onClick={handleRefresh}
              className="shrink-0 rounded-md border border-uipath-danger/40 bg-white px-2.5 py-1 text-xs font-semibold text-uipath-danger transition hover:bg-uipath-danger/10"
            >
              Retry
            </button>
          </div>
        )}

        {/* Orphan-stage banner — surfaces stages whose row says "running"
            but no live tab is executing them (refresh / tab-close mid-run).
            Shows within ~2s of mount via the pingStageLive probe; the
            10-min STALE_RUNNING_THRESHOLD_MS in dataAdapter.ts is the
            backstop, this gives the user a fast manual recovery. */}
        {(() => {
          const visibleOrphans = job.stages.filter(
            (s) => orphanStages.has(s.id) && !dismissedOrphans.has(s.id),
          );
          if (visibleOrphans.length === 0) return null;
          return (
            <div className="mb-4 space-y-2">
              {visibleOrphans.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-uipath-warning/30 bg-uipath-warning/5 px-3 py-2 text-sm text-uipath-warning"
                >
                  <div className="min-w-0">
                    <span className="font-semibold">{s.kind.toUpperCase()} stage stopped.</span>{" "}
                    <span>
                      Started in another session and is no longer running. The LLM
                      response was lost when the tab refreshed or closed.
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onRestartOrphan(s.id)}
                      disabled={restarting}
                      className="rounded-md border border-uipath-warning/40 bg-white px-2.5 py-1 text-xs font-semibold text-uipath-warning transition hover:bg-uipath-warning/10 disabled:opacity-50"
                    >
                      Restart
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDismissedOrphans((prev) => {
                          const next = new Set(prev);
                          next.add(s.id);
                          return next;
                        })
                      }
                      className="rounded-md px-2.5 py-1 text-xs font-semibold text-uipath-muted transition hover:text-uipath-ink"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))}
            </div>
          );
        })()}

        <div className="space-y-4">
          {/* Approved stages swap the running loader for an inline
              read-only draft view. At awaiting_review we render the
              EDITABLE editor directly inline so the user can scroll,
              edit, and save without going through a slide-up drawer.

              Special case: code_gen is a Studio-handoff stage with no
              LLM output — render the static handoff panel inline at
              every status. */}
          {stage?.kind === "code_gen" ? (
            <StudioHandoffView stage={stage} readOnly={isApproved} />
          ) : (stage?.status === "approved" || stage?.status === "awaiting_review") && stage.output ? (
            // Both approved (View) and awaiting_review (Edit) modes use
            // the same editor layout — only the readOnly flag differs.
            // This keeps the section TOC / left rail consistent across
            // View and Edit. test_cases has a different schema, so it
            // routes to its dedicated editor.
            stage.kind === "test_cases" ? (
              <Suspense fallback={<PanelFallback />}>
                <TestCaseEditor stage={stage} readOnly={stage.status === "approved"} />
              </Suspense>
            ) : (
              <Suspense fallback={<PanelFallback title={`Opening ${reviewDocumentTitle(job, stage.kind)}`} />}>
                <DocumentEditor
                  stage={stage}
                  readOnly={stage.status === "approved"}
                  documentTitle={reviewDocumentTitle(job, stage.kind)}
                />
              </Suspense>
            )
          ) : activeStageForDisplay?.status === "running" ? (
            <RunningStageCard
              kind={activeStageForDisplay.kind}
              startedAt={activeStageForDisplay.started_at ?? null}
              processName={processName}
            />
          ) : (
            // Catch-all: stage is awaiting_review/approved but bucket
            // content is still loading (refresh on review page), or the
            // stage hasn't started yet (pending/uploaded), or it's failed.
            // Skeleton placeholder — visually distinct from the running
            // card so the user reads it as "data loading", not "agent at
            // work".
            <StagePlaceholderCard stage={activeStageForDisplay} processName={processName} />
          )}

          {/* Extracted images are sourced from the BRD/transcript during
              the PDD ingest step, so they only make sense on the PDD
              stage. SDD and test_cases derive from the approved PDD
              content_json, not the original media. */}
          {isAddStage(stage?.kind) && !isApproved && (
            <Suspense fallback={null}>
              <ImageGallery jobId={job.id} />
            </Suspense>
          )}
        </div>
      </div>

      <ScrollToTopButton />
    </div>
  );
}

// =======================================================================
//  Mission Control Hero
// =======================================================================

function Hero({
  job,
  stage,
  startedAtMs,
  clockRunning,
  isRunning,
  isReview,
  isApproved,
  isFailed,
  approving,
  restarting,
  cloning,
  deleting,
  onApprove,
  onRestart,
  onStartFresh,
  onDelete,
  onSelectStage,
  currentActivity,
  health,
}: {
  job: Job;
  stage: StageDetail | null;
  startedAtMs: number;
  clockRunning: boolean;
  isRunning: boolean;
  isReview: boolean;
  isApproved: boolean;
  isFailed: boolean;
  approving: boolean;
  restarting: boolean;
  cloning: boolean;
  deleting: boolean;
  onApprove: () => void;
  onRestart: (confirmMessage?: string) => void;
  onStartFresh: () => void;
  onDelete: () => void;
  onSelectStage: (stageId: string) => void;
  currentActivity: string;
  health: HealthInfo | null;
}) {
  // Progress derived from the percentage of stages that have been completed
  // up to-and-including the current one.
  const totalSteps = LIFECYCLE_STAGES.length;
  const currentIdx = LIFECYCLE_STAGES.findIndex((ls) => stageKindMatches(stage?.kind, ls.kind));
  const stepCount = Math.max(0, currentIdx);
  const progressPct = useMemo(() => {
    // While running: show the progress bar filling up within the current step.
    // On review/approved: full. On failed: halt at current step position.
    if (isApproved) return Math.round(((stepCount + 1) / totalSteps) * 100);
    if (isRunning || isReview) {
      const base = (stepCount / totalSteps) * 100;
      const within =
        stage?.status === "awaiting_review" ? 0.95 : isRunning ? 0.6 : 0.3;
      return Math.round(base + (within * 100) / totalSteps);
    }
    return Math.round(((stepCount + 0.4) / totalSteps) * 100);
  }, [currentIdx, totalSteps, isRunning, isReview, isApproved, stage?.status]);

  const statusLabel = isApproved
    ? "APPROVED"
    : isFailed
      ? "FAILED"
      : isReview
        ? "AWAITING REVIEW"
        : isRunning
          ? "RUNNING"
          : "QUEUED";
  const statusColor = isApproved
    ? "bg-uipath-success"
    : isFailed
      ? "bg-uipath-danger"
      : "bg-uipath-orange";
  const llmCallCount =
    stage?.output?.run_count ?? (stage?.output?.token_usage ? 1 : 0);
  const llmModelLabel = health
    ? `${health.llm_provider === "uipath" ? "UiPath LLM" : "Anthropic"} · ${formatModelDisplay(
        health.model_display,
      )}`
    : "LLM · ...";

  return (
    <div className="relative overflow-hidden border-b border-uipath-orange/25 bg-uipath-navy text-white">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.08]"
        style={{
          backgroundImage:
            "linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg, #fff 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-uipath-orange/80 to-transparent" />
        <div
          className="absolute inset-y-0 left-0 w-[42%] animate-pulse"
          style={{
            background:
              "linear-gradient(90deg, rgba(250,70,22,0.24), rgba(250,70,22,0.08) 46%, transparent)",
          }}
        />
        <div
          className="absolute left-0 top-1/2 h-[2px] w-full -translate-y-1/2 animate-pulse"
          style={{
            background:
              "linear-gradient(90deg, transparent, rgba(250,70,22,0.45), transparent)",
          }}
        />
        <div className="absolute inset-0 overflow-hidden opacity-70">
          <div
            className="h-full w-1/3 animate-flow-right"
            style={{
              background:
                "linear-gradient(90deg, transparent, rgba(250,70,22,0.16), transparent)",
            }}
          />
        </div>
      </div>

      <div className="page-shell relative py-4">
        {/* Breadcrumb row */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <Link
            to="/jobs"
            className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/60 hover:text-uipath-orange"
          >
            Back to Jobs
          </Link>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {/* Per-stage "View" buttons — only for APPROVED stages.
                Clicking switches the active stage to that phase, which
                triggers the inline read-only DocumentEditor (or
                TestCaseEditor) in the body. The currently-viewed stage
                is shown as visually pressed. */}
            {(["add", "asdd", "test_cases", "code_gen"] as const).map((kind) => {
              const s = job.stages.find((js) => stageKindMatches(js.kind, kind));
              if (!s) return null;
              // Show a View button for any stage that has produced output
              // (approved OR awaiting_review) AND for the currently-active
              // running stage, so the user can always jump back to where
              // they were after peeking at an earlier phase.
              const viewable =
                s.status === "approved" ||
                s.status === "awaiting_review" ||
                s.status === "running";
              if (!viewable) return null;
              const label = STAGE_VIEW_LABELS[kind] ?? `View ${kind}`;
              const isActive = stage?.id === s.id;
              const badge =
                s.status === "awaiting_review"
                  ? " · Review"
                  : s.status === "running"
                    ? " · Live"
                    : "";
              return (
                <button
                  key={`view-${kind}`}
                  type="button"
                  onClick={() => onSelectStage(s.id)}
                  className={`inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-semibold transition ${
                    isActive
                      ? "border-uipath-orange bg-uipath-orange/20 text-uipath-orange"
                      : "border-white/20 bg-white/10 text-white hover:border-uipath-orange hover:text-uipath-orange"
                  }`}
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="shrink-0"
                    aria-hidden
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="16" y1="13" x2="8" y2="13" />
                    <line x1="16" y1="17" x2="8" y2="17" />
                    <line x1="10" y1="9" x2="8" y2="9" />
                  </svg>
                  {label}
                  {badge && (
                    <span className="ml-0.5 text-[10px] opacity-75">{badge}</span>
                  )}
                </button>
              );
            })}

            {/* Per-stage download buttons. We render one button per
                completed (or under-review) stage that has produced
                output, so the user can re-download the PDD / SDD /
                Test Case at any time without navigating back to the
                stage detail. Label and URL are picked off the stage
                kind so adding a new stage just needs an entry in
                `STAGE_DOWNLOAD_LABELS`. */}
            {(["add", "asdd", "test_cases"] as const).map((kind) => {
              const s = job.stages.find((js) => stageKindMatches(js.kind, kind));
              if (!s) return null;
              if (s.status !== "approved" && s.status !== "awaiting_review") {
                return null;
              }
              const label = STAGE_DOWNLOAD_LABELS[kind] ?? `Download ${kind}`;
              const href =
                kind === "test_cases"
                  ? stageXlsxUrl(s.id)
                  : stageDocxUrl(s.id);
              return (
                <a
                  key={kind}
                  href={href}
                  download
                  className="inline-flex items-center gap-1 rounded-md border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white hover:border-uipath-orange hover:text-uipath-orange transition"
                >
                  {label}
                </a>
              );
            })}

            {/* Restart — only on failed stages. The review case is handled
                by the Reject button which calls the same endpoint with a
                review-specific confirmation. */}
            {stage && isFailed && (
              <button
                type="button"
                onClick={() =>
                  onRestart(
                    "Restart the failed stage? Existing outputs and events for this stage will be cleared and the agent will run it again.",
                  )
                }
                disabled={restarting}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/30 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white/90 hover:border-uipath-orange hover:text-uipath-orange transition disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-uipath-orange"
                title="Wipe this stage's outputs and re-run it from scratch"
              >
                {restarting ? "Restarting..." : "Restart"}
              </button>
            )}

            {/* Start fresh — always available; creates a new job from
                the same source file and redirects to it. */}
            <button
              type="button"
              onClick={onStartFresh}
              disabled={cloning}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/30 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white/90 hover:border-uipath-orange hover:text-uipath-orange transition disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-uipath-orange"
              title="Create a brand new job using the same uploaded source"
            >
              {cloning ? "Cloning..." : "Start fresh"}
            </button>

            {/* Delete — permanently removes the job, its stages, events,
                generated images, and uploaded source files. Returns to
                the jobs list on success. */}
            <button
              type="button"
              onClick={onDelete}
              disabled={deleting}
              className="inline-flex items-center gap-1.5 rounded-md border border-red-400/60 bg-red-500/20 px-3 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-500/35 hover:border-red-400/80 transition disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
              title="Permanently delete this run and all its data"
            >
              {deleting ? "Deleting..." : "Delete"}
            </button>

            {/* Reject + Approve are paired side-by-side during HITL review.
                Reject discards the draft and re-runs the stage; Approve
                marks it complete and triggers the next stage. */}
            {isReview && (
              <div className="inline-flex items-center gap-1.5 rounded-md bg-white/5 p-0.5">
                <button
                  type="button"
                  onClick={() =>
                    onRestart(
                      "Reject the current draft and ask the agent to regenerate it from scratch?",
                    )
                  }
                  disabled={restarting || approving}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/30 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white/90 hover:border-red-400/60 hover:bg-red-500/20 hover:text-red-200 transition disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
                  title="Discard this draft and re-run the stage"
                >
                  {restarting ? "Rejecting..." : "Reject"}
                </button>
                <button
                  type="button"
                  onClick={onApprove}
                  disabled={approving || restarting}
                  className="inline-flex items-center gap-1 rounded-md bg-uipath-orange px-4 py-1.5 text-xs font-bold text-white shadow-lg shadow-uipath-orange/30 hover:bg-uipath-orangeDark transition disabled:opacity-60"
                >
                  {approving ? "Approving..." : "Approve"}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Main hero content */}
        <div className="mt-4 grid gap-2 xl:grid-cols-[410px_minmax(0,1fr)]">
          {/* Big status pill */}
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative flex h-11 w-11 items-center justify-center rounded-md bg-white/5 shadow-[0_0_28px_rgba(250,70,22,0.22)] ring-1 ring-white/20">
              {(isRunning || isReview) && (
                <span className="absolute inset-1 animate-ping rounded-md bg-uipath-orange/25" />
              )}
              <span
                className={`relative h-3.5 w-3.5 rounded-full ${statusColor} shadow-[0_0_14px_rgba(250,70,22,0.75)]`}
              />
            </div>
            <div className="min-w-0">
              <div
                className="truncate text-[10px] font-semibold uppercase tracking-[0.22em] text-white/50"
                title={`Stage ${(currentIdx >= 0 ? currentIdx : 0) + 1} · ${
                  LIFECYCLE_STAGES[currentIdx >= 0 ? currentIdx : 0]?.label ??
                  "ADD"
                }`}
              >
                Stage {(currentIdx >= 0 ? currentIdx : 0) + 1} ·{" "}
                {LIFECYCLE_STAGES[currentIdx >= 0 ? currentIdx : 0]?.label ??
                  "ADD"}
              </div>
              <div className="mt-0.5 truncate text-sm font-bold uppercase tracking-[0.18em] text-white">
                {statusLabel}
              </div>
            </div>
          </div>

          {/* Project name + details */}
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/50">
              {getInputTypeLabel(job.input_type)}
            </div>
            <div
              className="mt-1 truncate text-2xl font-bold leading-tight"
              title={
                job.project_name ||
                job.source_filename ||
                job.source_url ||
                undefined
              }
            >
              {job.project_name ||
                job.source_filename ||
                job.source_url ||
                "(no source)"}
            </div>
            {job.project_name && (job.source_filename || job.source_url) && (
              <div
                className="mt-0.5 truncate text-[11px] text-white/50"
                title={job.source_filename || job.source_url || undefined}
              >
                Source: {job.source_filename || job.source_url}
              </div>
            )}
            <div className="mt-1 space-y-1 text-[11px] text-white/60">
              <div className="grid grid-cols-1 items-center gap-x-3 gap-y-1 sm:grid-cols-[108px_minmax(0,1fr)]">
                <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap tabular-nums">
                  <ClockIcon />
                  <ElapsedClock startedAtMs={startedAtMs} running={clockRunning} />
                </span>
                <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
                  <AgentIcon />
                  <span className="truncate" title={llmModelLabel}>
                    {llmModelLabel}
                  </span>
                </span>
              </div>
              <div className="grid grid-cols-1 items-center gap-x-3 gap-y-1 sm:grid-cols-2 xl:grid-cols-[270px_280px_minmax(0,1fr)]">
                <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap tabular-nums" title="Input · Output · Total tokens">
                  <TokenIcon />
                  {stage?.output?.token_usage ? (
                    <>
                      <span className="text-white/40">in</span>
                      {stage.output.token_usage.input_tokens.toLocaleString()}
                      <span className="text-white/30">·</span>
                      <span className="text-white/40">out</span>
                      {stage.output.token_usage.output_tokens.toLocaleString()}
                      <span className="text-white/30">·</span>
                      <span className="text-white/40">total</span>
                      <span className="text-white/80">{stage.output.token_usage.total_tokens.toLocaleString()}</span>
                    </>
                  ) : (
                    <span className="truncate text-white/35">tokens pending</span>
                  )}
                </span>
                <span
                  className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap tabular-nums"
                  title={
                    stage?.output?.run_count && stage.output.run_count > 1
                      ? `LLM generation time across ${stage.output.run_count} calls`
                      : "LLM generation time"
                  }
                >
                  <SparkIcon />
                  <span className="text-white/40">LLM time</span>
                  {stage?.output?.generation_ms != null && stage.output.generation_ms > 0 ? (
                    <>
                      <span className="text-white/80">{formatDuration(stage.output.generation_ms)}</span>
                      {stage.output.token_usage && stage.output.generation_ms > 0 && (
                        <>
                          <span className="text-white/30">·</span>
                          <span className="text-white/40">
                            {Math.round(
                              stage.output.token_usage.output_tokens /
                                (stage.output.generation_ms / 1000),
                            )}
                            <span className="ml-0.5 text-white/30">tok/s</span>
                          </span>
                        </>
                      )}
                      {llmCallCount >= 1 && (
                        <>
                          <span className="text-white/30">·</span>
                          <span className="text-white/80">{llmCallCount}</span>
                          <span className="text-white/40">LLM {llmCallCount === 1 ? "call" : "calls"}</span>
                        </>
                      )}
                    </>
                  ) : (
                    <span className="truncate text-white/35">pending</span>
                  )}
                </span>
                <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap tabular-nums">
                  {(() => {
                    if (!stage || stage.status !== "approved") {
                      return <span className="text-white/25">&nbsp;</span>;
                    }
                    const row = job.stages.find((s) => s.id === stage.id);
                    if (!row?.started_at || !row.completed_at) {
                      return <span className="text-white/25">&nbsp;</span>;
                    }
                    const startMs = new Date(row.started_at).getTime();
                    const endMs = new Date(row.completed_at).getTime();
                    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
                      return <span className="text-white/25">&nbsp;</span>;
                    }
                    const wrapMs = endMs - startMs;
                    if (wrapMs <= 0) return <span className="text-white/25">&nbsp;</span>;
                    return (
                      <>
                        <CheckIcon />
                        <span className="text-white/40">wrapped</span>
                        <span className="text-white/80">{formatDuration(wrapMs)}</span>
                      </>
                    );
                  })()}
                </span>
              </div>
              {/*
                Model identity gets its own row so token/time counters cannot
                squeeze it during stage changes.
              */}
            </div>
          </div>
        </div>

        {/* Progress strip + current activity */}
        <div className="mt-4 rounded-lg border border-white/10 bg-white/5 p-3">
          <div className="flex items-center justify-between gap-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-white/60 mb-2">
            <span>Pipeline progress</span>
            <span className="tabular-nums text-white/80">{progressPct}%</span>
          </div>
          <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                isFailed
                  ? "bg-uipath-danger"
                  : isApproved
                    ? "bg-uipath-success"
                    : "bg-gradient-to-r from-uipath-orange via-uipath-orange to-uipath-orange/60"
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          {/* Current activity ticker */}
          <div className="mt-4 flex items-start gap-3">
            <div className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center">
              {isRunning ? (
                <span className="relative inline-flex h-2 w-2">
                  <span className="absolute inset-0 animate-ping rounded-full bg-uipath-orange opacity-80" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-uipath-orange" />
                </span>
              ) : isApproved ? (
                <span className="text-uipath-success text-sm">✓</span>
              ) : isFailed ? (
                <span className="text-uipath-danger text-sm">✕</span>
              ) : (
                <span className="h-2 w-2 rounded-full bg-white/40" />
              )}
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/50">
                Agent activity
              </div>
              <div className="mt-0.5 truncate text-sm font-medium text-white">
                {currentActivity}
              </div>
            </div>
          </div>
        </div>

        {/* Step chips with status-tiered visuals:
              running   → orange + pulsing dot + glow + LIVE pill (loud)
              review    → blue + breathing glow + REVIEW pill (gentle invite)
              approved  → green + ✓ + soft tint (settled)
              failed    → red + ✕ + FAILED pill
              pending   → visible but secondary (no animation)
            Between chips: a flex-1 connector that fills empty space so
            the row spreads evenly. When the previous stage is approved,
            the connector lights up orange with a flowing dot animation
            (mirrors the home page's CompactConnector pattern) to suggest
            work flowing into the next stage. isCur (currently-viewed
            stage) uses scale-105 so it never clashes with the chip's
            status color. */}
        <div className="mt-5 flex items-center overflow-x-auto pb-1">
          {LIFECYCLE_STAGES.map((ls, idx) => {
            const s = job.stages.find((js) => stageKindMatches(js.kind, ls.kind));
            const st = s?.status;
            const isCur = stageKindMatches(stage?.kind, ls.kind);
            const isRunningChip = st === "running";
            const isReviewChip = st === "awaiting_review";
            const isApprovedChip = st === "approved";
            const isFailedChip = st === "failed";
            const isStatusChip = isRunningChip || isReviewChip || isApprovedChip || isFailedChip;

            const cls = isApprovedChip
              ? "bg-uipath-success text-white shadow-[0_0_12px_rgba(49,210,99,0.30)]"
              : isRunningChip
                ? "bg-uipath-orange text-white shadow-[0_0_0_3px_rgba(250,70,22,0.30),0_0_22px_rgba(250,70,22,0.55)]"
                : isReviewChip
                  ? "bg-uipath-link text-white animate-review-breathe"
                  : isFailedChip
                    ? "bg-uipath-danger text-white shadow-[0_0_14px_rgba(245,34,45,0.40)]"
                    : ls.available
                      ? "bg-white/15 text-white/85 ring-1 ring-white/25"
                      : "bg-white/5 text-white/40 ring-1 ring-white/10";

            const pillLabel = isRunningChip
              ? "LIVE"
              : isReviewChip
                ? "REVIEW"
                : isFailedChip
                  ? "FAILED"
                  : null;

            // Connector lights up when the previous stage finished — the
            // pipeline has carried work into this chip.
            const prevKind = idx > 0 ? LIFECYCLE_STAGES[idx - 1]!.kind : null;
            const prevStatus = prevKind
              ? job.stages.find((js) => stageKindMatches(js.kind, prevKind))?.status
              : undefined;
            const connectorActive = prevStatus === "approved";

            return (
              <Fragment key={ls.kind}>
                {idx > 0 && (
                  <ChipFlowConnector active={connectorActive} delay={idx * 0.4} />
                )}
                <div
                  className={`flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-[10px] font-semibold whitespace-nowrap transition-all duration-300 ${cls} ${
                    isCur ? "scale-105" : ""
                  }`}
                  title={isRunningChip ? `${ls.label} - running, do not refresh` : ls.label}
                >
                  <span
                    className={`inline-flex h-4 w-4 items-center justify-center rounded text-[9px] ${
                      isStatusChip ? "bg-white/25" : "bg-white/15"
                    }`}
                  >
                    {isApprovedChip ? (
                      "✓"
                    ) : isRunningChip ? (
                      <span className="relative flex h-2 w-2">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-90" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-white" />
                      </span>
                    ) : isReviewChip ? (
                      "!"
                    ) : isFailedChip ? (
                      "✕"
                    ) : (
                      idx + 1
                    )}
                  </span>
                  <span className="uppercase tracking-wider">
                    {ls.label}
                    {pillLabel && (
                      <span className="ml-1.5 inline-flex items-center rounded-sm bg-white/25 px-1 py-px text-[8px] font-bold tracking-widest">
                        {pillLabel}
                      </span>
                    )}
                  </span>
                </div>
              </Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
}



// =======================================================================
//  Helpers
// =======================================================================

function formatModelDisplay(model: string): string {
  return model
    .replace(/^(anthropic|openai|uipath)[.:/-]+/i, "")
    .replace(/_/g, "-");
}

// Animated flow connector between two pipeline chips. Mirrors the
// CompactConnector pattern from HomePage.tsx — a base line with an
// `animate-flow-right` highlight dot when the previous chip is done,
// signalling work flowing into the next stage.
function ChipFlowConnector({ active, delay = 0 }: { active: boolean; delay?: number }) {
  return (
    <div className="relative mx-1 flex h-5 w-10 shrink-0 items-center justify-center">
      <div
        className={`h-[2px] w-full rounded-full ${
          active
            ? "bg-gradient-to-r from-uipath-orange via-uipath-orange to-uipath-orange/30"
            : "bg-white/10"
        }`}
      />
      {active && (
        <div className="pointer-events-none absolute inset-0 flex items-center overflow-hidden rounded-full">
          <div
            className="h-[2px] w-6 rounded-full bg-gradient-to-r from-transparent via-white to-transparent animate-flow-right"
            style={{ animationDelay: `${delay}s` }}
          />
        </div>
      )}
    </div>
  );
}

// Floating "back to top" button — appears once the user scrolls past
// SHOW_AT_PX, fades out near the top. Click does a smooth scroll back
// to 0. Lives in JobDetailPage because that's the long-scrolling page;
// other routes don't need it yet.
function ScrollToTopButton() {
  const SHOW_AT_PX = 320;
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > SHOW_AT_PX);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <button
      type="button"
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
      aria-label="Scroll to top"
      title="Back to top"
      className={`fixed bottom-6 right-6 z-40 inline-flex h-12 w-12 items-center justify-center rounded-full bg-uipath-orange text-white shadow-lg transition-all duration-200 ease-out hover:bg-uipath-orangeDark hover:scale-105 active:scale-95 ${
        visible ? "opacity-100 translate-y-0 pointer-events-auto" : "opacity-0 translate-y-2 pointer-events-none"
      }`}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M12 19V5" />
        <path d="m5 12 7-7 7 7" />
      </svg>
    </button>
  );
}

function runningSubtitle(kind: string | undefined): string {
  switch (kind) {
    case "add":
    case "pdd":
      return "Drafting the Agent Design Document";
    case "asdd":
    case "sdd":
      return "Drafting the Agent Solution Design Document";
    case "test_cases":
      return "Generating test cases";
    case "code_gen":
      return "Composing the Studio handoff";
    default:
      return "Working on it";
  }
}

// =======================================================================
//  RunningStageCard — main canvas content while a stage is in flight.
//  Deliberately minimal: Hero already shows stage name, status, model,
//  source, elapsed, pipeline progress. The canvas only adds (1) a clearly
//  visible "agent is working" indicator and (2) the load-bearing
//  "keep this tab open" warning (browser kills the LLM fetch on refresh).
// =======================================================================

function RunningStageCard({
  kind,
  startedAt,
  processName,
}: {
  kind: string | undefined;
  startedAt: string | null;
  processName?: string;
}) {
  const startedAtMs = startedAt ? Date.parse(startedAt) : Date.now();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const elapsedMs = Math.max(0, now - startedAtMs);

  return (
    <>
      <section className="flex items-center gap-4 rounded-lg border border-line2 bg-surface px-6 py-5 shadow-card">
        <div className="h-10 w-10 shrink-0 animate-spin rounded-full border-2 border-uipath-line border-t-uipath-orange" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-uipath-ink">Agent is loading…</h2>
          <p
            className="mt-0.5 truncate text-sm text-uipath-muted"
            title={processName ? `${runningSubtitle(kind)} for ${processName}` : runningSubtitle(kind)}
          >
            {processName ? `${runningSubtitle(kind)} for ${processName}` : runningSubtitle(kind)}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
            Elapsed
          </div>
          <div className="mt-0.5 tabular-nums text-base font-semibold text-uipath-ink">
            {formatElapsed(elapsedMs)}
          </div>
        </div>
      </section>

      <section className="flex items-start gap-3 rounded-lg border border-uipath-danger/30 bg-uipath-danger/5 px-6 py-4">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="mt-0.5 shrink-0 text-uipath-danger"
          aria-hidden
        >
          <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
        <div className="min-w-0">
          <div className="text-sm font-semibold text-uipath-danger">Keep this tab open</div>
          <p className="mt-0.5 text-xs text-uipath-muted">
            The agent runs in your browser. Refreshing or closing this tab will cancel the run and the LLM response cannot be recovered — you'll have to restart the stage from scratch.
          </p>
        </div>
      </section>
    </>
  );
}

// =======================================================================
//  StagePlaceholderCard — main canvas content for non-running states
//  that don't yet have output to render: bucket content loading on
//  refresh, pending stages, failed stages. Pulsing skeleton lines so it
//  reads as "data loading", not "agent working".
// =======================================================================

type StageDisplayInfo = Pick<StageDetail, "kind" | "status" | "error">;

function StagePlaceholderCard({
  stage,
  processName,
}: {
  stage: StageDisplayInfo | null;
  processName?: string;
}) {
  const { title, subtitle, tone } = ((): {
    title: string;
    subtitle: string;
    tone: "loading" | "pending" | "failed";
  } => {
    const stageTitle = documentTitleForStage(stage?.kind);
    if (!stage) {
      return {
        title: processName ? `Loading output for ${processName}…` : "Loading output…",
        subtitle: "Fetching the active stage from the data service",
        tone: "loading",
      };
    }
    switch (stage.status) {
      case "awaiting_review":
      case "approved":
        return {
          title: `Opening ${stageTitle}…`,
          subtitle: processName
            ? `Fetching the generated draft for ${processName}`
            : "Fetching the generated draft from storage",
          tone: "loading",
        };
      case "failed":
        return {
          title: `${stageTitle} failed`,
          subtitle: stage.error?.slice(0, 200) ?? "Something went wrong. Try restarting the stage.",
          tone: "failed",
        };
      case "pending":
      default:
        return {
          title: `${stageTitle} is waiting to start`,
          subtitle: processName
            ? `This output will run for ${processName} after the previous stage is approved`
            : "This stage will run after the previous one is approved",
          tone: "pending",
        };
    }
  })();

  const headerBg =
    tone === "failed"
      ? "border-uipath-danger/20 bg-uipath-danger/5"
      : tone === "pending"
      ? "border-uipath-line bg-uipath-cloud/40"
      : "border-uipath-line bg-uipath-cloud/40";
  const titleColor =
    tone === "failed" ? "text-uipath-danger" : "text-uipath-ink";

  return (
    <section className="overflow-hidden rounded-lg border border-line2 bg-surface shadow-card">
      <div className={`border-b ${headerBg} px-6 py-5`}>
        <h2 className={`text-lg font-semibold ${titleColor}`}>{title}</h2>
        <p className="mt-0.5 text-sm text-uipath-muted">{subtitle}</p>
      </div>
      {/* Skeleton lines mimicking a document — only animate for the
          "loading" tone so failed/pending don't look like work in flight. */}
      <div className="space-y-3 p-6">
        <div className={`h-4 w-1/3 rounded bg-uipath-line ${tone === "loading" ? "animate-pulse" : ""}`} />
        <div className={`h-3 w-full rounded bg-uipath-line ${tone === "loading" ? "animate-pulse" : ""}`} />
        <div className={`h-3 w-5/6 rounded bg-uipath-line ${tone === "loading" ? "animate-pulse" : ""}`} />
        <div className={`h-3 w-2/3 rounded bg-uipath-line ${tone === "loading" ? "animate-pulse" : ""}`} />
        <div className={`mt-6 h-4 w-1/4 rounded bg-uipath-line ${tone === "loading" ? "animate-pulse" : ""}`} />
        <div className={`h-3 w-full rounded bg-uipath-line ${tone === "loading" ? "animate-pulse" : ""}`} />
        <div className={`h-3 w-4/5 rounded bg-uipath-line ${tone === "loading" ? "animate-pulse" : ""}`} />
        <div className={`h-3 w-3/4 rounded bg-uipath-line ${tone === "loading" ? "animate-pulse" : ""}`} />
      </div>
    </section>
  );
}

function formatElapsed(ms: number): string {
  if (ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m ${s % 60}s`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

// Self-contained 1Hz clock so the rest of the page doesn't re-render
// every second just to update the elapsed time digit. When `running` is
// false the timer is torn down — final value is frozen at the last tick.
function ElapsedClock({
  startedAtMs,
  running,
}: {
  startedAtMs: number;
  running: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  return (
    <span className="tabular-nums">{formatElapsed(now - startedAtMs)}</span>
  );
}

// ---------- Icons -------------------------------------------------------

function ClockIcon() {
  return (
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
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </svg>
  );
}

function AgentIcon() {
  return (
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
      <circle cx="12" cy="12" r="3" />
      <path d="M12 1v6m0 10v6m11-11h-6m-10 0H1m16.24-7.76l-4.24 4.24m-6 6l-4.24 4.24m14.48 0l-4.24-4.24m-6-6L3.76 3.76" />
    </svg>
  );
}

function TokenIcon() {
  return (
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
      <path d="M12 2L2 7l10 5 10-5-10-5z" />
      <path d="M2 17l10 5 10-5" />
      <path d="M2 12l10 5 10-5" />
    </svg>
  );
}

function SparkIcon() {
  return (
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
      <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
    </svg>
  );
}

function CheckIcon() {
  return (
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
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}
