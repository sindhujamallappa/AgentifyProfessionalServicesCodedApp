
import { useCallback, useEffect, useMemo, useRef, useState } from "react"; // useRef still used by EventsConsole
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
import { subscribeJobEvents, type AgentEvent } from "@/lib/sse";
import { countSectionIssues } from "@/lib/placeholders";
import { pingStageLive } from "@/lib/stageLiveness";
import {
  getInFlightStageIds,
  subscribeInFlightStages,
} from "../../stages/runtimeState";
import { StudioHandoffView } from "@/components/StudioHandoffView";
import { LIFECYCLE_STAGES } from "@/components/brand/lifecycle";
import { MermaidPre, MermaidCode } from "@/components/MermaidCode";
import { JobImage } from "@/components/JobImage";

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

// Streamdown is client-only; lazy-load so it stays out of the SSR bundle.
const Streamdown: any = lazy(() => import("streamdown").then((m) => ({ default: m.Streamdown as any })));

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
  // Tracks whether *this tab* is currently executing any stage of this job.
  // True only while the runStage Promise is alive in this tab — refreshing
  // would kill it, so we render the warning popup + chip.
  const [hasInFlightHere, setHasInFlightHere] = useState(false);
  // null = closed; 'auto' = popped on first detection of in-flight stage;
  // 'refresh-attempt' = user pressed Cmd+R/Ctrl+R/F5 mid-run.
  const [warnReason, setWarnReason] = useState<null | "auto" | "refresh-attempt">(null);
  const [warnAcknowledged, setWarnAcknowledged] = useState(false);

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

  // Subscribe to the tab-local in-flight registry and reflect whether any
  // stage of THIS job is being executed right here. Auto-opens the warning
  // popup the first time we detect an in-flight run (per page load).
  useEffect(() => {
    const update = () => {
      const inFlight = getInFlightStageIds();
      const matches = job?.stages.some((s) => inFlight.has(s.id)) ?? false;
      setHasInFlightHere(matches);
      if (matches && !warnAcknowledged) {
        setWarnReason((r) => r ?? "auto");
      }
    };
    update();
    return subscribeInFlightStages(update);
  }, [job, warnAcknowledged]);

  // Intercept keyboard reload (Cmd+R / Ctrl+R / F5) while a run is in
  // flight in this tab and show our custom popup instead of letting the
  // browser fire its generic beforeunload prompt.
  //
  // Caveats:
  //   - Toolbar-reload + tab-close still go through the native beforeunload
  //     prompt (registered in runStage); the browser doesn't expose those
  //     events to JS for interception.
  //   - Safari: Cmd+R is handled at the browser level *before* the page's
  //     keydown event in most versions, and preventDefault() on it is
  //     ignored. We listen in the capture phase on document to give it the
  //     best chance, but if Safari swallows the event the native
  //     beforeunload prompt is the fallback.
  useEffect(() => {
    if (!hasInFlightHere) return;
    const onKey = (e: KeyboardEvent) => {
      const isReloadKey =
        e.key === "F5" ||
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "r");
      if (!isReloadKey) return;
      e.preventDefault();
      e.stopPropagation();
      setWarnReason("refresh-attempt");
    };
    document.addEventListener("keydown", onKey, { capture: true });
    return () => document.removeEventListener("keydown", onKey, { capture: true });
  }, [hasInFlightHere]);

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

  // Live events (from SSE) — feeds the mission console event feed + the
  // "current activity" card. We keep the last ~200 events so the feed
  // doesn't grow unbounded during long runs.
  const [events, setEvents] = useState<AgentEvent[]>([]);
  // Accumulated token deltas, rendered as live markdown in the preview
  // card. Reset whenever a new stage starts so the preview mirrors the
  // current stage's output (not a concatenation of every stage).
  const [tokenBuffer, setTokenBuffer] = useState<string>("");
  // Token streaming can fire dozens of deltas per second. We buffer them
  // in a ref and flush via requestAnimationFrame so React re-renders the
  // (heavy) Streamdown preview at most once per frame.
  const tokenBufferRef = useRef<string>("");
  const tokenFlushScheduled = useRef<boolean>(false);

  // Subscribe to the polling job-event stream. This is also the page's
  // *only* getJob source — `onJob` updates state on every tick, so we no
  // longer need a parallel React-side polling loop. `subscribeJobEvents`
  // is visibility-aware (paused while the tab is hidden) and overlap-safe.
  useEffect(() => {
    setEvents([]);
    setTokenBuffer("");
    tokenBufferRef.current = "";
    tokenFlushScheduled.current = false;

    const flushTokens = () => {
      tokenFlushScheduled.current = false;
      setTokenBuffer(tokenBufferRef.current);
    };

    const unsub = subscribeJobEvents(
      jobId,
      (ev) => {
        // Drop pings and any malformed envelope (no type / no timestamp) so
        // the event feed never renders "NaN:NaN:NaN" rows.
        if (!ev || !ev.type || ev.type === "ping" || !ev.created_at) return;
        if (ev.type === "stage.started") {
          tokenBufferRef.current = "";
          setTokenBuffer("");
        }
        if (ev.type === "agent.token") {
          const delta = String(ev.payload?.delta ?? "");
          if (delta) {
            tokenBufferRef.current += delta;
            if (!tokenFlushScheduled.current) {
              tokenFlushScheduled.current = true;
              requestAnimationFrame(flushTokens);
            }
          }
          // Don't push token events into the event feed — too noisy.
          return;
        }
        setEvents((prev) => {
          const merged = coalesceEvent(prev, ev);
          if (merged.length > 200) return merged.slice(-200);
          return merged;
        });
        // No manual refreshJob on stage.completed / stage.failed — the
        // same tick that emitted the event already pushed a fresh job
        // through onJob, and the [activeStageId, job?.stages] effect
        // re-fetches the current stage's detail (cache-deduped).
      },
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

  // Derive the most recent "what is the agent doing RIGHT NOW" string.
  const currentActivity = useMemo(() => deriveActivity(events), [events]);

  // Bottom drawer state (editor). Starts closed; only the user's click
  // opens it — the page never auto-opens the drawer on load.
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Right-side "Live Activity" drawer. Always open on page load so
  // reviewers can see the event stream immediately. The user's explicit
  // toggle is still persisted to localStorage so closing it keeps it
  // closed for the rest of that session (the default-open resets on
  // the next page load — deliberate, keeps the visual anchor consistent).
  const [activityDrawerOpen, setActivityDrawerOpen] = useState(true);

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
      {/* "Agent is running" warning popup. Two trigger paths:
            - 'auto':            shown the moment runStage starts in this tab.
            - 'refresh-attempt': shown when user presses Cmd+R/Ctrl+R/F5
                                 (we intercept and show this instead of the
                                 browser's generic native prompt).
          Browsers don't allow custom HTML in the actual beforeunload prompt,
          so toolbar-reload / tab-close still fall through to the native
          prompt as a backstop. */}
      {warnReason !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="agent-running-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-uipath-line bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-4">
              <div className="flex h-12 w-12 shrink-0 animate-pulse items-center justify-center rounded-full bg-uipath-orange text-white">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2v4" />
                  <path d="M12 18v4" />
                  <path d="m4.93 4.93 2.83 2.83" />
                  <path d="m16.24 16.24 2.83 2.83" />
                  <path d="M2 12h4" />
                  <path d="M18 12h4" />
                  <path d="m4.93 19.07 2.83-2.83" />
                  <path d="m16.24 7.76 2.83-2.83" />
                </svg>
              </div>
              <div className="flex-1 min-w-0">
                <h2 id="agent-running-title" className="text-lg font-semibold text-uipath-ink">
                  {warnReason === "refresh-attempt"
                    ? "Refresh this page?"
                    : "Agent is generating your document"}
                </h2>
                <p className="mt-2 text-sm text-uipath-muted">
                  {warnReason === "refresh-attempt"
                    ? "The agent is still running. Refreshing will cancel the run and the LLM response cannot be recovered — you'll have to restart the stage from scratch."
                    : "Please don't refresh this page, close the tab, or click the back button while the run is in progress. The LLM response can't be recovered if the call is interrupted, and you'll have to restart the stage from scratch."}
                </p>
                <div className="mt-4 flex items-center justify-end gap-2">
                  {warnReason === "refresh-attempt" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setWarnReason(null)}
                        className="btn-ghost"
                      >
                        Stay
                      </button>
                      <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="rounded-md border border-uipath-danger/40 bg-white px-4 py-2 font-medium text-uipath-danger transition hover:bg-uipath-danger/10"
                      >
                        Refresh anyway
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setWarnAcknowledged(true);
                        setWarnReason(null);
                      }}
                      className="btn-primary"
                    >
                      Got it
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Persistent chip after dismissal — keeps the warning visible without
          blocking the workspace. Click re-opens the full modal. */}
      {hasInFlightHere && warnReason === null && (
        <button
          type="button"
          onClick={() => setWarnReason("auto")}
          className="fixed right-4 top-20 z-40 flex items-center gap-2 rounded-full bg-uipath-orange px-3 py-1.5 text-xs font-semibold text-white shadow-lg transition hover:bg-uipath-orangeDark"
          title="Agent is running — click for details"
        >
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-white" />
          </span>
          Agent running — don't refresh
        </button>
      )}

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

        <div className="flex gap-4 items-start">
          <div className="flex-1 min-w-0 space-y-4">
            {/* Approved stages swap the live preview + agent console
                for an inline read-only draft view with a sticky section
                TOC. While a stage is still running OR awaiting HITL
                review, we keep the live panels — the user is actively
                following the run / reviewing the draft via the bottom
                drawer at that point.

                Special case: code_gen is a Studio-handoff stage with no
                streaming LLM output — render the static handoff panel
                inline at every status and skip the live panels entirely. */}
            {stage?.kind === "code_gen" ? (
              <StudioHandoffView stage={stage} readOnly={isApproved} />
            ) : stage && stage.output && stage.status === "approved" ? (
              <Suspense fallback={<PanelFallback />}>
                <CompletedDraftView stage={stage} />
              </Suspense>
            ) : stage && stage.output && !isRunning ? (
              // Generation done, awaiting HITL review — show structured read-only
              // preview matching the DocumentEditor layout (section numbers, group
              // headers, cards). The editable drawer is still available below.
              <Suspense fallback={<PanelFallback />}>
                <DocumentEditor stage={stage} readOnly={true} />
              </Suspense>
            ) : (
              <StreamingPreview
                buffer={tokenBuffer}
                isRunning={isRunning}
                hasOutput={hasOutput}
              />
            )}

            {/* Extracted images are sourced from the BRD/transcript
                during the PDD ingest step, so they only make sense
                on the PDD stage. SDD and test_cases derive from the
                approved PDD content_json, not the original media. */}
            {stage?.kind === "pdd" && !isApproved && (
              <Suspense fallback={null}>
                <ImageGallery jobId={job.id} />
              </Suspense>
            )}
          </div>

          <LiveActivityDrawer
            open={activityDrawerOpen}
            onToggle={() => setActivityDrawerOpen((v) => !v)}
            eventCount={events.length}
            currentActivity={currentActivity}
            isRunning={isRunning}
            showEvents={stage?.kind !== "code_gen"}
            eventsNode={
              <EventsConsole
                events={events}
                status={status}
                error={stage?.error ?? null}
              />
            }
            railNode={
              <SideRail
                job={job}
                stage={stage}
                currentActivity={currentActivity}
              />
            }
          />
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

        {/* Step chips */}
        <div className="mt-5 flex items-center gap-2 overflow-x-auto pb-1">
          {LIFECYCLE_STAGES.map((ls, idx) => {
            const s = job.stages.find((js) => js.kind === ls.kind);
            const st = s?.status;
            const isCur = stage?.kind === ls.kind;
            const cls =
              st === "approved"
                ? "bg-uipath-success text-white"
                : st === "running" || st === "awaiting_review"
                  ? "bg-uipath-orange text-white"
                  : st === "failed"
                    ? "bg-uipath-danger text-white"
                    : ls.available
                      ? "bg-white/10 text-white/70 ring-1 ring-white/20"
                      : "bg-white/5 text-white/40 ring-1 ring-white/10";
            return (
              <div
                key={ls.kind}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold whitespace-nowrap ${cls} ${
                  isCur ? "ring-2 ring-uipath-orange/60" : ""
                }`}
                title={ls.label}
              >
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-white/20 text-[9px]">
                  {st === "approved" ? "✓" : idx + 1}
                </span>
                <span className="uppercase tracking-wider">{ls.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// =======================================================================
//  Streaming Preview — Claude's accumulated markdown output, live
// =======================================================================

function StreamingPreview({
  buffer,
  isRunning,
  hasOutput,
}: {
  buffer: string;
  isRunning: boolean;
  hasOutput: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);

  // Auto-scroll to the bottom as new tokens arrive.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [buffer.length]);

  // Render the accumulated buffer as markdown. We do the same JSON →
  // section-by-section transformation the old LiveAgentPanel did so the
  // preview shows real headings instead of raw `"key": "value"` noise.
  // Also rewrite internal image:// URLs to signed bucket URLs so BRD
  // screenshots render during streaming instead of as broken <img>.
  const rawRendered = cleanStreamingJson(buffer);
  const [rendered, setRendered] = useState(rawRendered);
  useEffect(() => {
    resolveImageUrlsInMarkdownAsync(rawRendered).then(setRendered);
  }, [rawRendered]);

  if (!buffer && !isRunning && !hasOutput) return null;

  return (
    <section
      className="flex w-full flex-col rounded-2xl border border-uipath-line bg-white/90 backdrop-blur shadow-card overflow-hidden"
      style={{ height: "calc(100vh - 32px)", minHeight: 280 }}
    >
      <div className="flex items-center justify-between border-b border-uipath-line bg-gradient-to-r from-uipath-cloud to-transparent px-4 py-2.5">
        <div className="flex items-center gap-2">
          {isRunning ? (
            <span className="relative inline-flex h-2 w-2 shrink-0">
              <span className="absolute inset-0 animate-ping rounded-full bg-uipath-orange opacity-70" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-uipath-orange" />
            </span>
          ) : (
            <span className="h-2 w-2 rounded-full bg-uipath-success" />
          )}
          <span className="text-[11px] font-semibold uppercase tracking-wider text-uipath-ink">
            Live draft preview
          </span>
          <span className="text-[10px] text-uipath-muted tabular-nums">
            · {buffer.length.toLocaleString()} chars
          </span>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="text-[11px] font-semibold text-uipath-orange hover:text-uipath-orangeDark"
        >
          {collapsed ? "Expand" : "Collapse"}
        </button>
      </div>
      {!collapsed && (
        <div
          ref={scrollRef}
          className="flex-1 min-h-0 overflow-y-auto px-5 py-4 text-sm leading-relaxed text-uipath-slate streamdown-live"
        >
          {buffer ? (
            <Streamdown parseIncompleteMarkdown urlTransform={streamingUrlTransform} components={{ img: JobImage as any, pre: MermaidPre as any, code: MermaidCode as any }}>{rewriteImageUrlsForRender(rendered)}</Streamdown>
          ) : (
            <p className="text-xs italic text-uipath-muted">
              Waiting for the agent to start producing tokens…
            </p>
          )}
          {isRunning && buffer && (
            <span className="inline-block w-1.5 h-3.5 bg-uipath-orange ml-0.5 align-middle animate-pulse" />
          )}
        </div>
      )}
    </section>
  );
}

// Pass `image://` URLs through unchanged so the JobImage component
// override resolves them per-image. Streamdown's default urlTransform
// would otherwise blank these unknown-scheme URLs.
function streamingUrlTransform(url: string): string {
  return url;
}

// Same JSON-aware pre-processor the old LiveAgentPanel used: Claude streams
// a single JSON object where each key is an ADD section and each value is a
// markdown string. Walk the partial buffer, extract every complete (or
// in-progress) "key": "value" pair, and re-render it as a sequence of
// `## Section name\n\n<markdown>` blocks so the preview is readable instead
// of showing raw JSON.
function cleanStreamingJson(raw: string): string {
  if (!raw) return "";
  let s = raw.replace(/^```(?:json)?\s*/i, "");
  const re = /"([a-z_]+)"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/gs;

  const chunks: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const key = m[1];
    const label = STREAM_SECTION_LABELS[key];
    if (!label) continue;
    let value = (m[2] || "")
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "  ")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
    // Strip leading heading that duplicates the label we are about to add
    value = value.replace(/^\s*#{1,3}\s+.+\n*/, "");
    chunks.push(`## ${label}\n\n${value}`);
  }
  if (chunks.length === 0) return raw;
  return chunks.join("\n\n---\n\n");
}

const STREAM_SECTION_LABELS: Record<string, string> = {
  // ----- ADD section keys -----
  document_version_history: "Document Version History",
  signoff: "Agent Design Document Sign-Off",
  purpose: "Purpose of the Document",
  key_roles_contacts: "Key Roles & Contacts",
  objectives: "Objectives",
  prerequisites: "Minimum Prerequisites for Automation",
  process_overview_business_case: "Process Overview and Business Case",
  applications_used: "Applications Used in the Process",
  as_is_process_map: "As-Is Process Map",
  keystrokes_as_is: "Keystrokes Steps (AS-IS)",
  process_overview_to_be: "Process Overview (TO-BE)",
  to_be_functional_map: "To-Be Functional Process Map",
  functional_requirements: "Functional Requirements",
  non_functional_requirements: "Non-Functional Requirements",
  solution_io_integration: "Solution Input/Output Integration & Contexts",
  ixp_taxonomy: "IxP Taxonomy",
  out_of_scope: "Out of Scope for Automation",
  known_business_exceptions: "Known Business Exceptions",
  known_technical_exceptions: "Known Application / Technical Exceptions",
  unknown_exceptions: "Unknown Exceptions",
  uat_scope: "UAT Scope",
  uat_success_matrix: "UAT Success Matrix",
  continuous_improvement: "Continuous Improvement & Prompt Maintenance",
  reporting_requirements: "Reporting Requirements",
  risk_mitigation: "Risk Mitigation & Change Management Considerations",
  abbreviations: "Abbreviations",
  // ----- ASDD section keys (mirror ASDD_SECTIONS in backend/app/services/stages/asdd.py) -----
  purpose_scope: "Purpose & Scope",
  // `objectives` already declared above (shared with ADD)
  constraints_assumptions: "Constraints & Assumptions",
  agentic_ecosystem: "Agentic Ecosystem",
  high_level_flow_diagram: "High-Level Flow Diagram",
  agent_role_goals_capabilities: "Agent Role, Goals & Capabilities",
  io_schema: "Input/Output Schema",
  tools_integrations: "Tools & Integrations",
  workflow_specifications: "Workflow Specifications",
  context_knowledge_sources: "Context & Knowledge Sources",
  hitl_escalations: "Human-in-the-Loop & Escalations",
  llm_or_custom_models: "LLM or Custom Models",
  guardrails_trust_settings: "Guardrails & Trust Settings",
  evaluation_settings: "Evaluation Settings",
  studio_web_overview: "Studio Web / Agent Builder Overview",
  workspace_panels_inspector: "Workspace, Panels & Inspector",
  testing_playground_iterations: "Testing & Playground Iterations",
  evaluation_sets_metrics: "Evaluation Sets & Metrics",
  agent_scoring_optimizer: "Agent Scoring & Optimizer",
  autopilot_suggestions_refinement: "Autopilot Suggestions & Refinement",
  monitoring_tracing: "Monitoring & Tracing",
  environments_orchestrator: "Environments & Orchestrator",
  integration_maestro: "Integration with Maestro",
  security_governance: "Security & Governance",
  monitoring_health: "Monitoring & Health",
  self_healing_maintenance: "Self-healing & Maintenance",
  versioning_updates: "Versioning & Updates",
  data_residency_governance: "Data Residency & Governance",
  trust_layer_policies: "Trust Layer Policies",
  escalation_human_safety_controls: "Escalation and Human Safety Controls",
  nfr_performance: "Performance",
  nfr_scalability: "Scalability",
  nfr_reliability: "Reliability",
  nfr_maintainability: "Maintainability",
  nfr_usability: "Usability",
  references: "References",
  appendix: "Appendix",
  glossary: "Glossary",
};

// =======================================================================
//  Events Console — terminal-style live event feed
// =======================================================================

function EventsConsole({
  events,
  status,
  error,
}: {
  events: AgentEvent[];
  status: string;
  error: string | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events.length]);

  return (
    <section className="flex h-[60vh] w-full flex-col rounded-2xl border border-uipath-line bg-white/90 text-uipath-slate backdrop-blur shadow-card overflow-hidden">
      {/* Console header */}
      <div className="flex items-center justify-between border-b border-uipath-line bg-gradient-to-r from-uipath-cloud to-transparent px-4 py-2.5">
        <div className="flex items-center gap-2">
          {/* Traffic-light dots — intentional retro-terminal nod */}
          <span className="h-2.5 w-2.5 rounded-full bg-uipath-danger/70" />
          <span className="h-2.5 w-2.5 rounded-full bg-uipath-warning/70" />
          <span className="h-2.5 w-2.5 rounded-full bg-uipath-success/70" />
          <span className="ml-2 text-[11px] font-semibold uppercase tracking-wider text-uipath-ink">
            agent-console
            <span className="ml-1 text-uipath-muted tabular-nums">
              · {events.length} events
            </span>
          </span>
        </div>
        <span className="text-[10px] font-mono text-uipath-muted">
          {status}
        </span>
      </div>

      {/* Event feed */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto px-4 py-3 font-mono text-[12px] leading-relaxed text-uipath-slate"
      >
        {events.length === 0 && (
          <div className="text-uipath-muted italic">Waiting for agent events…</div>
        )}
        {events.map((e) => (
          <EventLine key={`${e.stage_id}-${e.seq}`} event={e} />
        ))}
        {error && (
          <div className="mt-4 rounded-md border border-uipath-danger/40 bg-uipath-danger/5 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-uipath-danger mb-1">
              Error
            </div>
            <pre className="text-[11px] whitespace-pre-wrap text-uipath-slate">
              {error}
            </pre>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Collapse chatty event streams so the console shows one row per logical
 * step instead of one row per emit:
 *   - consecutive `agent.thinking` events replace the previous thinking row
 *     in place (same spot, updated text)
 *   - an `agent.tool_result` for the same tool as the previous row promotes
 *     that row to the "result" state rather than appending a new line
 * Any other event appends normally. Terminal events (stage.completed etc.)
 * always append.
 */
function coalesceEvent(prev: AgentEvent[], next: AgentEvent): AgentEvent[] {
  if (prev.length === 0) return [next];
  const last = prev[prev.length - 1];

  if (next.type === "agent.thinking" && last.type === "agent.thinking") {
    return [...prev.slice(0, -1), next];
  }

  if (
    next.type === "agent.tool_result" &&
    last.type === "agent.tool_call" &&
    last.payload?.tool === next.payload?.tool
  ) {
    return [
      ...prev.slice(0, -1),
      {
        ...next,
        seq: last.seq,
        payload: { ...last.payload, ...next.payload },
      },
    ];
  }

  return [...prev, next];
}

function EventLine({ event }: { event: AgentEvent }) {
  const ts = new Date(event.created_at);
  const valid = !Number.isNaN(ts.getTime());
  const hh = valid ? ts.getHours().toString().padStart(2, "0") : "--";
  const mm = valid ? ts.getMinutes().toString().padStart(2, "0") : "--";
  const ss = valid ? ts.getSeconds().toString().padStart(2, "0") : "--";

  let marker = "•";
  let color = "text-uipath-muted";
  let content: React.ReactNode = null;

  switch (event.type) {
    case "stage.started":
      marker = "▶";
      color = "text-uipath-orange";
      content = (
        <>
          <span className="text-uipath-ink font-semibold">STAGE STARTED</span>
          <span className="text-uipath-muted ml-2">
            kind={String(event.payload.kind ?? "?")}
          </span>
        </>
      );
      break;
    case "stage.completed":
      marker = "✓";
      color = "text-uipath-success";
      content = <span className="text-uipath-success font-semibold">STAGE COMPLETED</span>;
      break;
    case "stage.failed":
      marker = "✕";
      color = "text-uipath-danger";
      content = (
        <>
          <span className="text-uipath-danger font-semibold">STAGE FAILED</span>
          <span className="text-uipath-slate ml-2">
            {String(event.payload.error ?? "").slice(0, 120)}
          </span>
        </>
      );
      break;
    case "stage.approved":
      marker = "★";
      color = "text-uipath-success";
      content = <span className="text-uipath-success font-semibold">APPROVED</span>;
      break;
    case "stage.progress":
      marker = "▰";
      color = "text-uipath-orange/70";
      content = (
        <>
          <span className="text-uipath-ink/80">
            {String(event.payload.label ?? "")}
          </span>
          <span className="text-uipath-muted ml-2 tabular-nums">
            {String(event.payload.pct ?? 0)}%
          </span>
        </>
      );
      break;
    case "agent.thinking":
      marker = "◇";
      color = "text-uipath-slate";
      content = (
        <span className="italic text-uipath-ink/80">
          {String(event.payload.text ?? "")}
        </span>
      );
      break;
    case "agent.tool_call":
      marker = "⚙";
      color = "text-uipath-orange";
      content = (
        <>
          <span className="text-uipath-orange font-semibold">TOOL</span>
          <span className="text-uipath-ink ml-2 font-mono">
            {String(event.payload.tool ?? "")}
          </span>
        </>
      );
      break;
    case "agent.tool_result":
      marker = "↳";
      color = "text-uipath-muted";
      content = (
        <>
          <span className="text-uipath-slate">
            {String(event.payload.tool ?? "")}
          </span>
          <span className="text-uipath-muted ml-2">
            → {String(event.payload.summary ?? "")}
          </span>
        </>
      );
      break;
    case "agent.usage": {
      const inp = Number(event.payload.input_tokens ?? 0);
      const out = Number(event.payload.output_tokens ?? 0);
      const tot = Number(event.payload.total_tokens ?? inp + out);
      const elapsed = event.payload.elapsed_s != null ? ` · ${event.payload.elapsed_s}s` : "";
      marker = "◈";
      color = "text-uipath-orange";
      content = (
        <>
          <span className="text-uipath-orange font-semibold">TOKENS</span>
          <span className="text-uipath-ink ml-2 tabular-nums">
            <span className="text-uipath-muted">in </span>{inp.toLocaleString()}
            <span className="text-uipath-muted mx-1">·</span>
            <span className="text-uipath-muted">out </span>{out.toLocaleString()}
            <span className="text-uipath-muted mx-1">·</span>
            <span className="text-uipath-muted">total </span>
            <span className="font-semibold">{tot.toLocaleString()}</span>
            {elapsed && <span className="text-uipath-muted">{elapsed}</span>}
          </span>
        </>
      );
      break;
    }
    case "agent.token":
      // Skip raw tokens in the console — they're surfaced in the activity
      // ticker at the top instead. Otherwise the feed becomes unreadable.
      return null;
    default: {
      const payloadStr =
        event.payload == null ? "" : JSON.stringify(event.payload) ?? "";
      content = (
        <span className="text-uipath-muted">
          {event.type}
          {payloadStr ? `: ${payloadStr.slice(0, 80)}` : ""}
        </span>
      );
      break;
    }
  }

  return (
    <div className="flex items-start gap-2 py-0.5">
      <span className="w-[66px] shrink-0 text-uipath-ink tabular-nums">
        {hh}:{mm}:{ss}
      </span>
      <span className={`w-4 shrink-0 ${color}`}>{marker}</span>
      <div className="min-w-0 flex-1">{content}</div>
    </div>
  );
}

// =======================================================================
//  Live Activity Drawer — collapsible right rail holding the agent
//  event console + pipeline side rail. When closed it becomes a 44 px
//  vertical handle showing the event count and a pulse dot when the
//  agent is running; when open it slides out to 400 px. The canvas
//  flex-child shrinks automatically because it uses `flex-1 min-w-0`,
//  so no layout thrash — just a CSS width transition.
// =======================================================================

function LiveActivityDrawer({
  open,
  onToggle,
  eventCount,
  currentActivity,
  isRunning,
  showEvents,
  eventsNode,
  railNode,
}: {
  open: boolean;
  onToggle: () => void;
  eventCount: number;
  currentActivity: string;
  isRunning: boolean;
  showEvents: boolean;
  eventsNode: React.ReactNode;
  railNode: React.ReactNode;
}) {
  if (!open) {
    return (
      <button
        type="button"
        onClick={onToggle}
        title="Open live activity"
        aria-label="Open live activity drawer"
        className="group shrink-0 sticky top-4 self-start w-11 rounded-2xl border border-uipath-line bg-white/90 backdrop-blur hover:border-uipath-orange/60 hover:bg-uipath-orangeSoft/30 transition flex flex-col items-center justify-between py-3 px-1"
        style={{ height: "calc(100vh - 32px)", minHeight: 280 }}
      >
        <span className="flex flex-col items-center gap-1">
          <svg
            viewBox="0 0 20 20"
            fill="currentColor"
            className="w-4 h-4 text-uipath-muted group-hover:text-uipath-orange"
            aria-hidden
          >
            <path
              fillRule="evenodd"
              d="M12.78 5.22a.75.75 0 010 1.06L9.06 10l3.72 3.72a.75.75 0 11-1.06 1.06l-4.25-4.25a.75.75 0 010-1.06l4.25-4.25a.75.75 0 011.06 0z"
              clipRule="evenodd"
            />
          </svg>
          {isRunning && (
            <span className="w-1.5 h-1.5 rounded-full bg-uipath-orange animate-pipeline-pulse" />
          )}
        </span>
        <span
          className="[writing-mode:vertical-rl] rotate-180 text-[10px] font-bold uppercase tracking-[0.14em] text-uipath-muted group-hover:text-uipath-ink whitespace-nowrap"
        >
          Live Activity · {eventCount} event{eventCount === 1 ? "" : "s"}
        </span>
        <span className="text-[10px] font-bold text-uipath-muted tabular-nums">
          {eventCount}
        </span>
      </button>
    );
  }

  return (
    <aside
      className="shrink-0 sticky top-4 self-start w-[400px] rounded-2xl border border-uipath-line bg-white/90 backdrop-blur flex flex-col overflow-hidden shadow-card"
      style={{ maxHeight: "calc(100vh - 32px)" }}
      aria-label="Live activity"
    >
      <header className="flex items-center justify-between gap-2 px-3 py-2 border-b border-uipath-line shrink-0 bg-uipath-surface/60">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[10px] font-bold uppercase tracking-wider text-uipath-muted">
            Live Activity
          </span>
          {isRunning && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-uipath-orange animate-pipeline-pulse shrink-0"
              aria-label="Agent running"
            />
          )}
          <span className="text-[11px] text-uipath-slate truncate">
            {currentActivity || `${eventCount} event${eventCount === 1 ? "" : "s"}`}
          </span>
        </div>
        <button
          type="button"
          onClick={onToggle}
          title="Collapse drawer"
          aria-label="Collapse drawer"
          className="w-7 h-7 rounded-md text-uipath-muted hover:bg-uipath-cloud flex items-center justify-center shrink-0"
        >
          <svg
            viewBox="0 0 20 20"
            fill="currentColor"
            className="w-4 h-4"
            aria-hidden
          >
            <path
              fillRule="evenodd"
              d="M7.22 14.78a.75.75 0 010-1.06L10.94 10 7.22 6.28a.75.75 0 011.06-1.06l4.25 4.25a.75.75 0 010 1.06l-4.25 4.25a.75.75 0 01-1.06 0z"
              clipRule="evenodd"
            />
          </svg>
        </button>
      </header>
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {showEvents && eventsNode}
        {railNode}
      </div>
    </aside>
  );
}

// =======================================================================
//  Side Rail — what's next + images + stage list
// =======================================================================

function SideRail({
  job,
  stage,
}: {
  job: Job;
  stage: StageDetail | null;
  currentActivity: string;
}) {
  const nextStage = useMemo(() => {
    const idx = LIFECYCLE_STAGES.findIndex((s) => s.kind === stage?.kind);
    return idx >= 0 && idx + 1 < LIFECYCLE_STAGES.length
      ? LIFECYCLE_STAGES[idx + 1]
      : null;
  }, [stage?.kind]);

  return (
    <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
      {/* Up-next card */}
      {nextStage && (
        <div className="rounded-2xl border border-uipath-line bg-white/90 backdrop-blur p-4 shadow-card">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
            Up next
          </div>
          <div className="mt-1 text-sm font-bold text-uipath-ink">
            {nextStage.label}
          </div>
          <div className="mt-0.5 text-[11px] text-uipath-muted">
            {nextStage.available
              ? "Will start after you approve."
              : "Coming soon in a future release."}
          </div>
        </div>
      )}

      {/* Stage list */}
      <div className="rounded-2xl border border-uipath-line bg-white/90 backdrop-blur p-4 shadow-card">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted mb-2">
          All stages
        </div>
        <div className="space-y-1.5">
          {LIFECYCLE_STAGES.map((ls) => {
            const s = job.stages.find((js) => js.kind === ls.kind);
            const m = statusMeta(s?.status ?? (ls.available ? "pending" : "soon"));
            const isCurrent = stage?.kind === ls.kind;
            return (
              <div
                key={ls.kind}
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                  isCurrent
                    ? "border-uipath-orange bg-uipath-orangeSoft/40"
                    : "border-uipath-line bg-white"
                }`}
              >
                <span className={`h-2 w-2 rounded-full shrink-0 ${m.dot}`} />
                <span className="flex-1 truncate font-semibold text-uipath-ink">
                  {ls.label}
                </span>
                <span className="text-[9px] text-uipath-muted uppercase tracking-wider">
                  {m.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>

    </aside>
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

function deriveActivity(events: AgentEvent[]): string {
  // Walk backwards through recent events to find the most descriptive one.
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.type === "agent.thinking") {
      return String(ev.payload.text ?? "Thinking…");
    }
    if (ev.type === "agent.tool_call") {
      return `Calling tool: ${ev.payload.tool ?? ""}`;
    }
    if (ev.type === "stage.progress") {
      return String(ev.payload.label ?? "Working…");
    }
    if (ev.type === "stage.started") {
      return `Starting stage: ${ev.payload.kind ?? ""}`;
    }
    if (ev.type === "stage.completed") return "Stage completed";
    if (ev.type === "stage.approved") return "Stage approved";
    if (ev.type === "stage.failed") return "Stage failed";
  }
  return "Waiting for first event…";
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
