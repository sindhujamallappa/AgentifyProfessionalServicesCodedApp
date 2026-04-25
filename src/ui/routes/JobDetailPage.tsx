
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
import { countSectionIssues } from "@/lib/placeholders";
import { pingStageLive } from "@/lib/stageLiveness";
import { StudioHandoffView } from "@/components/StudioHandoffView";
import { LIFECYCLE_STAGES } from "@/components/brand/lifecycle";

// Lazy-load the heavy review/edit surfaces so the JobDetail chunk stays
// small. None of these are needed for the streaming-while-running view
// that the page first paints — they only mount once a stage has output.
const ImageGallery = lazy(() =>
  import("@/components/ImageGallery").then((m) => ({ default: m.ImageGallery })),
);
const CompletedDraftView = lazy(() =>
  import("@/components/CompletedDraftView").then((m) => ({
    default: m.CompletedDraftView,
  })),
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

function PanelFallback() {
  return (
    <div className="rounded-xl border border-uipath-line bg-white p-6">
      <div className="h-4 w-1/3 animate-pulse rounded bg-uipath-line" />
      <div className="mt-3 h-3 w-2/3 animate-pulse rounded bg-uipath-line" />
      <div className="mt-3 h-3 w-1/2 animate-pulse rounded bg-uipath-line" />
    </div>
  );
}

// Labels for the per-stage download buttons in the Hero. Keys must
// match a stage `kind` in the backend. Adding a new downloadable
// stage = add an entry here + extend the kinds array in the Hero.
const STAGE_DOWNLOAD_LABELS: Record<string, string> = {
  pdd: "Download ADD",
  sdd: "Download ASDD",
  test_cases: "Download Test Case",
  // code_gen intentionally omitted — the stage is now a Studio handoff
  // with no file artifact to download. The panel itself has the
  // "Open in UiPath Studio" action.
};

// Labels for the per-stage "view inline draft" buttons in the Hero.
const STAGE_VIEW_LABELS: Record<string, string> = {
  pdd: "View ADD",
  sdd: "View ASDD",
  test_cases: "View Test Cases",
  code_gen: "View Studio Handoff",
};
import "streamdown/styles.css";

export default function JobDetailPage() {
  const params = useParams<{ id: string }>();
  const jobId = params.id ?? "";
  const navigate = useNavigate();
  const location = useLocation();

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

  useEffect(() => {
    fetchHealth().then(setHealth).catch(() => {});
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
    void Promise.all(pings);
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
  // doesn't depend on the active stage.
  const onRestartOrphan = useCallback(
    async (stageId: string) => {
      setRestarting(true);
      setError(null);
      try {
        await restartStage(stageId);
        setOrphanStages((prev) => {
          const next = new Set(prev);
          next.delete(stageId);
          return next;
        });
        await handleRefresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setRestarting(false);
      }
    },
    [handleRefresh],
  );

  const onApprove = async () => {
    if (!stage) return;
    setApproving(true);
    try {
      await approveStage(stage.id);
      await handleRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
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
  // "Reject & retry" during HITL review).
  const onRestart = useCallback(
    async (confirmMessage?: string) => {
      if (!stage) return;
      if (confirmMessage && !window.confirm(confirmMessage)) return;
      setRestarting(true);
      setError(null);
      try {
        await restartStage(stage.id);
        await handleRefresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setRestarting(false);
      }
    },
    [stage, handleRefresh],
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

  // Permanently delete this job and its on-disk artifacts. Returns to the
  // jobs list on success.
  const onDelete = useCallback(async () => {
    if (!job) return;
    const label = job.project_name || job.source_filename || job.source_url || job.id.slice(0, 8);
    if (
      !window.confirm(
        `Delete this run permanently?\n\n${label}\n\nThis removes the job, its stages, generated images, and uploaded source files. This cannot be undone.`,
      )
    ) {
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await deleteJob(job.id);
      navigate("/jobs");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setDeleting(false);
    }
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
          setJob(j);
          setError(null);
          // Pick the active stage on the first tick. User-driven
          // selection via onSelectStage afterwards is preserved.
          setActiveStageId((curr) => {
            if (curr) return curr;
            const current =
              j.stages.find((s) => s.status !== "approved") ??
              j.stages[j.stages.length - 1];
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

  // Fetch the active stage's detail whenever the active stage changes
  // (user click) OR the job's stages array updates (poll tick). The
  // (stageId, version)-keyed cache in dataAdapter means re-fetches with
  // unchanged content return the same StageDetail reference — setStage
  // becomes a no-op and downstream renderers don't re-mount.
  useEffect(() => {
    if (!activeStageId) return;
    let cancelled = false;
    getStage(activeStageId)
      .then((s) => {
        if (!cancelled) setStage(s);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [activeStageId, job?.stages]);

  // "What is the agent doing right now" — drives Hero's status line and
  // the running-canvas loader subtitle. Derived from the stage's status
  // and kind; no event feed needed.
  const currentActivity = useMemo(() => {
    if (!stage) return "";
    switch (stage.status) {
      case "running":
        return runningSubtitle(stage.kind);
      case "awaiting_review":
        return "Awaiting your review";
      case "approved":
        return "Approved";
      case "failed":
        return "Failed";
      default:
        return "";
    }
  }, [stage]);

  // Bottom drawer state (editor). Starts closed; only the user's click
  // opens it — the page never auto-opens the drawer on load.
  const [drawerOpen, setDrawerOpen] = useState(false);

  // First-load failure: no job state to render. Show a focused error block
  // with retry — this is the only path that fully replaces the workspace.
  if (!job && error) {
    return (
      <div className="w-full px-6 py-12">
        <div className="flex items-center justify-between gap-3 rounded-xl border border-uipath-danger/30 bg-uipath-danger/5 px-4 py-3 text-sm text-uipath-danger">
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
      <div className="w-full px-6 py-16">
        <div className="animate-pulse space-y-4">
          <div className="h-8 w-48 rounded bg-uipath-line" />
          <div className="h-48 rounded-xl bg-uipath-line/60" />
        </div>
      </div>
    );
  }

  const status = stage?.status ?? job.status;
  const hasOutput = Boolean(stage?.output);
  const isRunning = status === "running" || status === "uploaded" || status === "pending";
  const isReview = status === "awaiting_review";
  const isApproved = status === "approved";
  const isFailed = status === "failed" || job.status === "failed";

  return (
    <div className="relative min-h-screen">
      {/* ============================================================
          Mission Control Hero — dark navy banner with stage status,
          agent identity, elapsed time, and horizontal progress.
         ============================================================ */}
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

      {/* ============================================================
          Body — full-width canvas + right peek drawer.
            canvas = live preview / completed draft / studio handoff
            drawer = collapsible "Live Activity" rail (events + pipeline)
          On laptops the drawer is closed by default so the canvas gets
          the full viewport width. On ≥ 1600 px it auto-opens (user's
          explicit toggle wins, persisted to localStorage).
         ============================================================ */}
      <div className="w-full px-6 py-6">
        {/* Non-blocking error banner — appears whenever a polling fetch
            fails after the page has already loaded. Workspace stays usable;
            polling continues to retry on backoff. */}
        {error && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-uipath-danger/30 bg-uipath-danger/5 px-3 py-2 text-sm text-uipath-danger">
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
                  className="flex items-center justify-between gap-3 rounded-xl border border-uipath-warning/30 bg-uipath-warning/5 px-3 py-2 text-sm text-uipath-warning"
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
              read-only draft view. While a stage is awaiting HITL review
              the editable bottom drawer is the user's editing surface.

              Special case: code_gen is a Studio-handoff stage with no
              LLM output — render the static handoff panel inline at
              every status. */}
          {stage?.kind === "code_gen" ? (
            <StudioHandoffView stage={stage} readOnly={isApproved} />
          ) : stage?.status === "approved" && stage.output ? (
            <Suspense fallback={<PanelFallback />}>
              <CompletedDraftView stage={stage} />
            </Suspense>
          ) : stage?.status === "awaiting_review" && stage.output ? (
            // Generation done, awaiting HITL review — show structured
            // read-only preview matching the DocumentEditor layout. The
            // editable drawer is still available below.
            <Suspense fallback={<PanelFallback />}>
              <DocumentEditor stage={stage} readOnly={true} />
            </Suspense>
          ) : stage?.status === "running" ? (
            <RunningStageCard
              kind={stage.kind}
              startedAt={
                job.stages.find((s) => s.id === stage.id)?.started_at ?? null
              }
            />
          ) : (
            // Catch-all: stage is awaiting_review/approved but bucket
            // content is still loading (refresh on review page), or the
            // stage hasn't started yet (pending/uploaded), or it's failed.
            // Skeleton placeholder — visually distinct from the running
            // card so the user reads it as "data loading", not "agent at
            // work".
            <StagePlaceholderCard stage={stage} />
          )}

          {/* Extracted images are sourced from the BRD/transcript during
              the PDD ingest step, so they only make sense on the PDD
              stage. SDD and test_cases derive from the approved PDD
              content_json, not the original media. */}
          {stage?.kind === "pdd" && !isApproved && (
            <Suspense fallback={null}>
              <ImageGallery jobId={job.id} />
            </Suspense>
          )}
        </div>
      </div>

      {/* ============================================================
          Bottom drawer — editor slides up when review is ready.
          code_gen renders its handoff panel inline on the page, so
          the slide-up drawer is suppressed for that stage only.
         ============================================================ */}
      {hasOutput && stage && !isApproved && stage.kind !== "code_gen" && (
        <BottomDrawer
          open={drawerOpen}
          onToggle={() => setDrawerOpen((v) => !v)}
          stage={stage}
          readOnly={isApproved}
          isReview={isReview}
        />
      )}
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
  const currentIdx = LIFECYCLE_STAGES.findIndex((ls) => ls.kind === stage?.kind);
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

  return (
    <div className="relative overflow-hidden bg-uipath-navy text-white">
      {/* Radial glow accents */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
      >
        <div className="absolute -top-40 right-[20%] h-[520px] w-[520px] rounded-full bg-uipath-orange/20 blur-3xl" />
        <div className="absolute -bottom-32 left-[10%] h-[400px] w-[400px] rounded-full bg-white/5 blur-3xl" />
      </div>
      {/* Grid pattern */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.08]"
        style={{
          backgroundImage:
            "linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg, #fff 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />

      <div className="relative w-full px-6 pt-6 pb-8">
        {/* Breadcrumb row */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <Link
            to="/jobs"
            className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/60 hover:text-uipath-orange"
          >
            ← Mission Control / Jobs
          </Link>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {/* Per-stage "View" buttons — only for APPROVED stages.
                Clicking switches the active stage to that phase, which
                triggers the inline CompletedDraftView in the body. The
                currently-viewed stage is shown as visually pressed. */}
            {(["pdd", "sdd", "test_cases", "code_gen"] as const).map((kind) => {
              const s = job.stages.find((js) => js.kind === kind);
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
                  👁 {label}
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
            {(["pdd", "sdd", "test_cases"] as const).map((kind) => {
              const s = job.stages.find((js) => js.kind === kind);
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
                  ↓ {label}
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
                ↻ {restarting ? "Restarting…" : "Restart"}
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
              {cloning ? "Cloning…" : "⟳ Start fresh"}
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
              {deleting ? "Deleting…" : "🗑 Delete"}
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
                  ✕ {restarting ? "Rejecting…" : "Reject"}
                </button>
                <button
                  type="button"
                  onClick={onApprove}
                  disabled={approving || restarting}
                  className="inline-flex items-center gap-1 rounded-md bg-uipath-orange px-4 py-1.5 text-xs font-bold text-white shadow-lg shadow-uipath-orange/30 hover:bg-uipath-orangeDark transition disabled:opacity-60"
                >
                  {approving ? "Approving…" : "✓ Approve →"}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Main hero content */}
        <div className="mt-6 flex items-start gap-6 flex-wrap">
          {/* Big status pill */}
          <div className="flex items-center gap-3">
            <div className="relative flex h-14 w-14 items-center justify-center rounded-full bg-white/5 ring-2 ring-white/20">
              {isRunning && (
                <span className="absolute inset-0 animate-ping rounded-full bg-uipath-orange/30" />
              )}
              <span
                className={`relative h-4 w-4 rounded-full ${statusColor} shadow-[0_0_20px_rgba(250,70,22,0.8)]`}
              />
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.22em] text-white/50">
                Stage {(currentIdx >= 0 ? currentIdx : 0) + 1} ·{" "}
                {LIFECYCLE_STAGES[currentIdx >= 0 ? currentIdx : 0]?.label ??
                  "ADD"}
              </div>
              <div className="mt-0.5 text-sm font-bold uppercase tracking-[0.18em] text-white">
                {statusLabel}
              </div>
            </div>
          </div>

          {/* Project name + details */}
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/50">
              {labelForInput(job.input_type)}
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
            <div className="mt-1 flex items-center gap-4 text-[11px] text-white/60 flex-wrap">
              <span className="flex items-center gap-1">
                <ClockIcon />
                <ElapsedClock startedAtMs={startedAtMs} running={clockRunning} />
              </span>
              <span className="flex items-center gap-1">
                <AgentIcon />
                {health
                  ? `${health.llm_provider === "uipath" ? "UiPath LLM" : "Anthropic"} · ${health.model_display}`
                  : "LLM · …"}
              </span>
              {stage?.output?.token_usage && (
                <span className="flex items-center gap-1 tabular-nums" title="Input · Output · Total tokens">
                  <TokenIcon />
                  <span className="text-white/40">in</span>
                  {stage.output.token_usage.input_tokens.toLocaleString()}
                  <span className="text-white/30">·</span>
                  <span className="text-white/40">out</span>
                  {stage.output.token_usage.output_tokens.toLocaleString()}
                  <span className="text-white/30">·</span>
                  <span className="text-white/40">total</span>
                  <span className="text-white/80">{stage.output.token_usage.total_tokens.toLocaleString()}</span>
                </span>
              )}
              <span className="font-mono text-white/40">{job.id.slice(0, 8)}</span>
            </div>
          </div>
        </div>

        {/* Progress strip + current activity */}
        <div className="mt-6 rounded-xl border border-white/10 bg-white/5 p-4 backdrop-blur">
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
            const s = job.stages.find((js) => js.kind === ls.kind);
            const st = s?.status;
            const isCur = stage?.kind === ls.kind;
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
              ? job.stages.find((js) => js.kind === prevKind)?.status
              : undefined;
            const connectorActive = prevStatus === "approved";

            return (
              <Fragment key={ls.kind}>
                {idx > 0 && (
                  <ChipFlowConnector active={connectorActive} delay={idx * 0.4} />
                )}
                <div
                  className={`flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold whitespace-nowrap transition-all duration-300 ${cls} ${
                    isCur ? "scale-105" : ""
                  }`}
                  title={isRunningChip ? `${ls.label} — running, do not refresh` : ls.label}
                >
                  <span
                    className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[9px] ${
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
//  Bottom drawer — editor slides up when review is ready
// =======================================================================

function BottomDrawer({
  open,
  onToggle,
  stage,
  readOnly,
  isReview,
}: {
  open: boolean;
  onToggle: () => void;
  stage: StageDetail;
  readOnly: boolean;
  isReview: boolean;
}) {
  const stageLabel =
    stage.kind === "sdd" ? "ASDD"
    : stage.kind === "test_cases" ? "Test Cases"
    : stage.kind === "code_gen" ? "Code"
    : "ADD";

  // Tally gaps + placeholders across the whole document for the health badge.
  const docHealth = useMemo(() => {
    const json = stage.output?.content_json ?? {};
    let gaps = 0, placeholders = 0;
    for (const val of Object.values(json)) {
      if (typeof val !== "string") continue;
      const c = countSectionIssues(val);
      gaps += c.gaps;
      placeholders += c.placeholders;
    }
    return { gaps, placeholders };
  }, [stage.output?.id, stage.output?.version]);

  return (
    <>
      {/* Open handle — pinned to the bottom-center of the viewport when
          the drawer is closed. The eye-catching "Review" CTA doubles as
          the trigger. Hidden while the drawer is open so it doesn't
          float over the content. */}
      {!open && (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center pb-4">
          <button
            type="button"
            onClick={onToggle}
            className={`pointer-events-auto inline-flex items-center gap-2.5 rounded-full px-5 py-2.5 text-xs font-bold uppercase tracking-wider shadow-2xl transition-all hover:scale-[1.02] active:scale-[0.98] ${
              isReview
                ? "bg-uipath-orange text-white hover:bg-uipath-orangeDark shadow-uipath-orange/30"
                : readOnly
                  ? "border border-uipath-line bg-white text-uipath-slate hover:bg-uipath-cloud"
                  : "border border-uipath-line bg-white text-uipath-slate hover:bg-uipath-cloud"
            }`}
          >
            {/* Icon */}
            {isReview ? (
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5 shrink-0" aria-hidden>
                <path d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.885L17.5 5.5a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z" />
              </svg>
            ) : (
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5 shrink-0" aria-hidden>
                <path d="M10 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z" />
                <path fillRule="evenodd" d="M.664 10.59a1.651 1.651 0 010-1.186A10.004 10.004 0 0110 3c4.257 0 7.893 2.66 9.336 6.41.147.381.146.804 0 1.186A10.004 10.004 0 0110 17c-4.257 0-7.893-2.66-9.336-6.41z" clipRule="evenodd" />
              </svg>
            )}

            {/* Label */}
            <span>
              {isReview
                ? `Review / Edit ${stageLabel}`
                : readOnly
                  ? `View approved ${stageLabel}`
                  : `Show ${stageLabel}`}
            </span>

            {/* Health badges — only shown during review */}
            {isReview && (
              <span className="flex items-center gap-1.5 ml-1 pl-2.5 border-l border-white/30">
                {docHealth.gaps > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-semibold text-white">
                    <span className="h-1.5 w-1.5 rounded-full bg-red-300 shrink-0" />
                    {docHealth.gaps} gap{docHealth.gaps !== 1 ? "s" : ""}
                  </span>
                )}
                {docHealth.placeholders > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-semibold text-white">
                    <span className="h-1.5 w-1.5 rounded-full bg-yellow-300 shrink-0" />
                    {docHealth.placeholders} TBD
                  </span>
                )}
                {docHealth.gaps === 0 && docHealth.placeholders === 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-semibold text-white">
                    <span className="h-1.5 w-1.5 rounded-full bg-green-300 shrink-0" />
                    All clear
                  </span>
                )}
              </span>
            )}
          </button>
        </div>
      )}

      {/* Drawer sheet */}
      <div
        className={`fixed inset-x-0 bottom-0 z-30 transform bg-white border-t border-uipath-line shadow-[0_-12px_40px_-12px_rgba(17,33,61,0.25)] transition-transform duration-300 ease-out ${
          open ? "translate-y-0" : "translate-y-full"
        }`}
        style={{ height: "100vh" }}
      >
        {/* Close control — top-right of the sheet so it never overlaps
            the document content, and a reviewer's eye naturally tracks
            there for "close this thing." Keyboard Esc would be nice too
            but for now it's click-only. */}
        {open && (
          <button
            type="button"
            onClick={onToggle}
            className="absolute top-4 right-6 z-10 inline-flex items-center gap-2 rounded-full bg-uipath-ink px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-white shadow-sm transition hover:bg-uipath-orange"
            aria-label={`Close ${stageLabel} review / edit`}
            title={`Close ${stageLabel}`}
          >
            <svg
              viewBox="0 0 20 20"
              fill="currentColor"
              className="w-3.5 h-3.5"
              aria-hidden
            >
              <path
                fillRule="evenodd"
                d="M4.22 4.22a.75.75 0 011.06 0L10 8.94l4.72-4.72a.75.75 0 111.06 1.06L11.06 10l4.72 4.72a.75.75 0 11-1.06 1.06L10 11.06l-4.72 4.72a.75.75 0 01-1.06-1.06L8.94 10 4.22 5.28a.75.75 0 010-1.06z"
                clipRule="evenodd"
              />
            </svg>
            Close
          </button>
        )}

        <div className="h-full overflow-y-auto">
          <div className="w-full px-6 pt-14 pb-10">
            {stage.kind === "code_gen" ? (
              <StudioHandoffView stage={stage} readOnly={readOnly} />
            ) : stage.kind === "test_cases" ? (
              <Suspense fallback={<PanelFallback />}>
                <TestCaseEditor stage={stage} readOnly={readOnly} />
              </Suspense>
            ) : (
              <Suspense fallback={<PanelFallback />}>
                <DocumentEditor stage={stage} readOnly={readOnly} />
              </Suspense>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

// =======================================================================
//  Helpers
// =======================================================================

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

function runningSubtitle(kind: string | undefined): string {
  switch (kind) {
    case "pdd":
      return "Drafting the Agent Design Document";
    case "sdd":
      return "Drafting the Solution Agent Design Document";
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
}: {
  kind: string | undefined;
  startedAt: string | null;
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
      <section className="flex items-center gap-4 rounded-2xl border border-uipath-line bg-white px-6 py-5 shadow-card">
        <div className="h-10 w-10 shrink-0 animate-spin rounded-full border-2 border-uipath-line border-t-uipath-orange" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-uipath-ink">Agent is running…</h2>
          <p className="mt-0.5 truncate text-sm text-uipath-muted">{runningSubtitle(kind)}</p>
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

      <section className="flex items-start gap-3 rounded-2xl border border-uipath-danger/30 bg-uipath-danger/5 px-6 py-4">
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

function StagePlaceholderCard({ stage }: { stage: StageDetail | null }) {
  const { title, subtitle, tone } = ((): {
    title: string;
    subtitle: string;
    tone: "loading" | "pending" | "failed";
  } => {
    if (!stage) {
      return {
        title: "Loading stage…",
        subtitle: "Fetching from the data service",
        tone: "loading",
      };
    }
    switch (stage.status) {
      case "awaiting_review":
      case "approved":
        return {
          title: "Loading content…",
          subtitle: "Fetching the generated draft from storage",
          tone: "loading",
        };
      case "failed":
        return {
          title: "Stage failed",
          subtitle: stage.error?.slice(0, 200) ?? "Something went wrong. Try restarting the stage.",
          tone: "failed",
        };
      case "pending":
      default:
        return {
          title: "Waiting to start",
          subtitle: "This stage will run after the previous one is approved",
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
    <section className="overflow-hidden rounded-2xl border border-uipath-line bg-white shadow-card">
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

function statusMeta(status: string): {
  label: string;
  chip: string;
  dot: string;
} {
  switch (status) {
    case "uploaded":
      return {
        label: "Queued",
        chip: "bg-uipath-line text-uipath-muted",
        dot: "bg-uipath-muted",
      };
    case "running":
      return {
        label: "Running",
        chip: "bg-uipath-orangeSoft text-uipath-orangeDark",
        dot: "bg-uipath-orange",
      };
    case "awaiting_review":
      return {
        label: "Review",
        chip: "bg-uipath-orangeSoft text-uipath-orangeDark",
        dot: "bg-uipath-orange",
      };
    case "approved":
      return {
        label: "Approved",
        chip: "bg-uipath-success/10 text-uipath-success",
        dot: "bg-uipath-success",
      };
    case "failed":
      return {
        label: "Failed",
        chip: "bg-uipath-danger/10 text-uipath-danger",
        dot: "bg-uipath-danger",
      };
    case "pending":
      return {
        label: "Pending",
        chip: "bg-uipath-line text-uipath-muted",
        dot: "bg-uipath-line",
      };
    case "soon":
      return {
        label: "Soon",
        chip: "bg-uipath-line/60 text-uipath-muted",
        dot: "bg-uipath-line/60",
      };
    default:
      return {
        label: status,
        chip: "bg-uipath-line text-uipath-muted",
        dot: "bg-uipath-muted",
      };
  }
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
