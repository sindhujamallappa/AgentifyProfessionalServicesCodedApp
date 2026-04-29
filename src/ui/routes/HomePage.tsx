import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { UploadForm } from "@/components/UploadForm";
import { LIFECYCLE_STAGES } from "@/components/brand/lifecycle";
import { LiveStatsStrip } from "@/components/LiveStatsStrip";
import { RecentJobsStrip } from "@/components/RecentJobsStrip";
import { listJobs, loadActiveTemplate, type Job } from "@/lib/api";

export default function HomePage() {
  const firstAvailableIdx = LIFECYCLE_STAGES.findIndex((s) => s.available);

  // Single shared fetch for both LiveStatsStrip and RecentJobsStrip — they
  // used to each call listJobs() independently, doubling the API traffic.
  //
  // Polling is:
  //   - chained (setTimeout after each response) so a slow request cannot
  //     overlap itself when the server is under load
  //   - paused entirely while the tab is hidden — no API calls AND no
  //     scheduled timers, so a backgrounded home tab is fully idle
  //   - kicked immediately on visibilitychange → visible; if a fetch is
  //     already in flight, we mark a follow-up so the user still gets a
  //     fresh refresh the moment they return
  //   - surfaces errors via a retryable banner instead of silently
  //     pretending the system is empty
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef<((opts: { force: boolean }) => void) | null>(null);
  // null = still loading the check, true = required generation templates are
  // active and we can let users start a job, false = a required template
  // and the upload form should be replaced with a "contact admin" notice.
  const [templatesReady, setTemplatesReady] = useState<boolean | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      loadActiveTemplate('add'),
      loadActiveTemplate('asdd'),
      loadActiveTemplate('test_cases'),
    ])
      .then(([add, asdd, testCases]) => {
        if (cancelled) return;
        const missing = [
          !add ? 'ADD' : null,
          !asdd ? 'ASDD' : null,
          !testCases ? 'Test Cases' : null,
        ].filter(Boolean);
        setTemplatesReady(missing.length === 0);
        setTemplateError(
          missing.length > 0
            ? `Missing active template: ${missing.join(', ')}`
            : null,
        );
      })
      .catch((err) => {
        if (cancelled) return;
        setTemplateError(err instanceof Error ? err.message : String(err));
        setTemplatesReady(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const POLL_MS = 10_000;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let refetchPending = false;

    const isHidden = () =>
      typeof document !== 'undefined' && document.hidden;

    const schedule = () => {
      if (cancelled || timer !== null || isHidden()) return;
      timer = setTimeout(() => {
        timer = null;
        void load({ force: true });
      }, POLL_MS);
    };

    // First mount may use the in-memory cache for an instant paint on
    // back-navigation; every subsequent tick forces a network refresh so
    // the 10s cadence stays honest.
    const load = async ({ force }: { force: boolean }) => {
      if (cancelled) return;
      if (inFlight) {
        // A visibility return or retry click arrived mid-fetch. Remember
        // to refetch the moment this one resolves so the user doesn't see
        // stale data after refocusing the tab.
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
      } catch (err) {
        if (cancelled) return;
        // Keep any previously loaded `jobs` in place — never clobber to
        // [] which would falsely render the "No runs yet" empty state.
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        inFlight = false;
        if (cancelled) return;
        if (refetchPending) {
          refetchPending = false;
          void load({ force: true });
        } else {
          schedule();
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
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      loadRef.current = null;
    };
  }, []);

  const handleRetry = () => {
    loadRef.current?.({ force: true });
  };

  return (
    <div className="relative">
      {/* Soft brand-colored background accents */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="absolute -top-24 -left-16 h-72 w-72 rounded-full bg-uipath-orange/10 blur-3xl" />
        <div className="absolute -bottom-24 -right-16 h-80 w-80 rounded-full bg-uipath-navy/10 blur-3xl" />
      </div>

      <div className="page-shell relative py-8">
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
              <span className="truncate">
                Couldn't refresh runs: {error}
              </span>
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
            Top: 2-column grid — hero/stats on the left, upload zone right.
            Collapses to single column on < lg screens.
           ================================================================= */}
        <div className="grid gap-6 lg:grid-cols-12 lg:gap-8 items-stretch">
          {/* -------- Left: Hero + live stats -------- */}
          <section className="lg:col-span-5 flex flex-col gap-5">
            <div>
              <span className="inline-flex items-center gap-2 rounded-full bg-uipath-orangeSoft px-3 py-1 text-xs font-semibold text-uipath-orange">
                <span className="relative inline-flex h-1.5 w-1.5 shrink-0">
                  <span className="absolute inset-0 animate-ping rounded-full bg-uipath-orange opacity-70" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-uipath-orange" />
                </span>
                Agentify Delivery lifecycle · Live
              </span>
              <h1 className="mt-3 text-3xl xl:text-4xl font-bold text-uipath-ink tracking-tight leading-[1.15]">
                Turn requirements into{" "}
                <span className="text-uipath-orange">ready-to-build UiPath automation</span>
                <br className="hidden sm:block" />—powered by UiPath manged Coded App, LLM Gatway and Agents.
              </h1>
              <p className="mt-3 text-sm text-uipath-slate leading-relaxed">
                From raw inputs to execution-ready outputs—upload a BRD,
                walkthrough, or transcript and let Agentic AI produce ADD, ASDD,
                test cases, and UiPath code, fully packaged with branded
                documentation, Excel test cases, and Studio code-ready outputs.
              </p>
            </div>

            {/* Live stats — fetched client-side */}
            <LiveStatsStrip jobs={jobs} />

            {/* Quick value chips */}
            <div className="flex flex-wrap gap-2">
              {[
                "ADD → ASDD → Test Cases → Studio Handoff",
                "Agent-powered Document Generation",
                "HITL Review & Approval Workflow",
                "Branded DOCX & Excel Exports",
              ].map((chip) => (
                <span
                  key={chip}
                  className="inline-flex items-center gap-1 rounded-full border border-uipath-line bg-white/80 px-2.5 py-1 text-[11px] font-medium text-uipath-slate backdrop-blur"
                >
                  <svg
                    className="text-uipath-success"
                    width="12"
                    height="12"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    aria-hidden
                  >
                    <path
                      fillRule="evenodd"
                      d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                      clipRule="evenodd"
                    />
                  </svg>
                  {chip}
                </span>
              ))}
            </div>
          </section>

          {/* -------- Right: Upload dropzone (prominent) -------- */}
          <section className="lg:col-span-7 flex flex-col">
            <div className="relative flex-1 flex flex-col">
              {/* Glow / shine accent */}
              <div
                aria-hidden
                className="absolute -inset-px rounded-2xl bg-gradient-to-br from-uipath-orange/40 via-uipath-orange/10 to-transparent blur-sm"
              />
              <div className="relative flex-1 flex flex-col justify-center rounded-2xl border-2 border-uipath-orange/40 bg-white p-5 shadow-[0_10px_40px_-12px_rgba(251,102,35,0.25)]">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="relative inline-flex h-2.5 w-2.5 shrink-0">
                      <span className="absolute inset-0 animate-ping rounded-full bg-uipath-orange opacity-60" />
                      <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-uipath-orange" />
                    </span>
                    <span className="text-xs font-semibold uppercase tracking-wider text-uipath-orange">
                      Upload BRD/SOP
                    </span>
                  </div>
                  <span className="hidden sm:inline text-[11px] text-uipath-muted">
                    .docx · .pdf · .mp4 · .txt
                  </span>
                </div>
                {templatesReady === false ? (
                  <TemplatesNotConfiguredNotice detail={templateError} />
                ) : (
                  <UploadForm />
                )}
              </div>
            </div>
          </section>
        </div>

        {/* =================================================================
            Middle: Compact horizontal pipeline strip
           ================================================================= */}
        <section className="mt-8 rounded-2xl border border-uipath-line bg-gradient-to-br from-uipath-navy via-[#1a2d52] to-uipath-navy p-6 backdrop-blur shadow-card overflow-hidden relative">
          {/* Animated background particles */}
          <div className="absolute inset-0 overflow-hidden pointer-events-none">
            <div className="absolute top-1/2 left-0 w-full h-[2px] bg-gradient-to-r from-transparent via-uipath-orange/10 to-transparent animate-pulse" />
          </div>
          <div className="mb-4 flex items-center justify-between relative z-10">
            <div className="flex items-center gap-2">
              <span className="relative inline-flex h-2 w-2">
                <span className="absolute inset-0 animate-ping rounded-full bg-uipath-orange opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-uipath-orange" />
              </span>
              <h3 className="text-xs font-bold uppercase tracking-[0.2em] text-white/80">
                Agentify Delivery lifecycle
              </h3>
            </div>
            <span className="text-[11px] font-medium text-uipath-orange">
              End-to-End Pipeline
            </span>
          </div>
          <div className="overflow-x-auto relative z-10">
            <div className="flex min-w-[780px] items-center gap-0 py-3">
              <CompactNode
                index={0}
                label="Input"
                sublabel="BRD · Video · Transcript"
                state="source"
              />
              <CompactConnector active delay={0} />
              {LIFECYCLE_STAGES.map((stage, i) => {
                const state: NodeState = stage.available
                  ? i === firstAvailableIdx
                    ? "active"
                    : "ready"
                  : "soon";
                return (
                  <div
                    key={stage.kind}
                    className="flex items-center gap-0 flex-1"
                  >
                    <CompactNode
                      index={i + 1}
                      label={stage.label}
                      sublabel={stage.description}
                      state={state}
                    />
                    {i < LIFECYCLE_STAGES.length - 1 && (
                      <CompactConnector
                        active={state === "active" || state === "ready"}
                        delay={(i + 1) * 0.35}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* =================================================================
            Bottom: Recent jobs peek
           ================================================================= */}
        <section className="mt-6">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-uipath-muted">
              Recent runs
            </h3>
            <Link
              to="/jobs"
              className="text-xs font-medium text-uipath-orange hover:text-uipath-orangeDark"
            >
              View all →
            </Link>
          </div>
          <RecentJobsStrip jobs={jobs} />
        </section>
      </div>
    </div>
  );
}

// ---------- Empty-state: no active template configured --------------------

function TemplatesNotConfiguredNotice({ detail }: { detail?: string | null }) {
  return (
    <div className="flex flex-col items-center justify-center py-8 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-uipath-orange/10">
        <svg
          aria-hidden
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="text-uipath-orange"
        >
          <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
      </div>
      <h3 className="text-base font-semibold text-uipath-ink">
        Templates not configured
      </h3>
      <p className="mt-2 max-w-sm text-sm text-uipath-slate">
        The active ADD, ASDD, or Test Cases template is missing or cannot load
        its definition file. Please repair or reactivate the company-wide
        template before starting a new job.
      </p>
      {detail ? (
        <p className="mt-3 max-w-md break-words rounded-md border border-uipath-line bg-white px-3 py-2 text-left text-[11px] text-uipath-muted">
          {detail}
        </p>
      ) : null}
      <p className="mt-3 text-[11px] uppercase tracking-wider text-uipath-muted">
        Admins · Templates → ADD / ASDD / Test Cases → Set as active
      </p>
    </div>
  );
}

// ---------- Node / connector primitives -----------------------------------

type NodeState = "source" | "active" | "ready" | "soon";

function CompactNode({
  index,
  label,
  sublabel,
  state,
}: {
  index: number;
  label: string;
  sublabel: string;
  state: NodeState;
}) {
  const palette = {
    source: {
      bg: "bg-white/10 backdrop-blur-sm border border-white/20",
      text: "text-white",
      glow: "",
      label: "text-white/90 font-semibold",
    },
    active: {
      bg: "bg-uipath-orange border border-uipath-orange",
      text: "text-white",
      glow: "shadow-[0_0_20px_rgba(250,70,22,0.5)]",
      label: "text-white font-semibold",
    },
    ready: {
      bg: "bg-uipath-orange/90 border border-uipath-orange/60",
      text: "text-white",
      glow: "shadow-[0_0_12px_rgba(250,70,22,0.3)]",
      label: "text-white/80 font-medium",
    },
    soon: {
      bg: "bg-white/5 border border-white/10",
      text: "text-white/40",
      glow: "",
      label: "text-white/40",
    },
  }[state];

  return (
    <div
      className="flex shrink-0 flex-col items-center text-center w-28 animate-node-enter"
      style={{ animationDelay: `${index * 0.12}s` }}
      title={sublabel}
    >
      <div className="relative h-11 w-11">
        {(state === "active" || state === "ready") && (
          <>
            <span
              aria-hidden
              className="absolute inset-[-4px] rounded-full bg-uipath-orange/20"
              style={{
                animation: "ping 1.5s cubic-bezier(0, 0, 0.2, 1) infinite",
                animationDelay: `${index * 0.4}s`,
              }}
            />
            <span
              aria-hidden
              className="absolute inset-[-2px] rounded-full bg-uipath-orange/15"
              style={{
                animation: "pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite",
                animationDelay: `${index * 0.4}s`,
              }}
            />
          </>
        )}
        <div
          className={`relative flex h-11 w-11 items-center justify-center rounded-full text-xs font-bold transition-all duration-500 ${palette.bg} ${palette.text} ${palette.glow}`}
        >
          {index === 0 ? (
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
          ) : (
            index
          )}
        </div>
      </div>
      <div className={`mt-2 text-[11px] leading-tight ${palette.label}`}>
        {label}
      </div>
      {state === "soon" && (
        <span className="mt-0.5 rounded-full bg-white/10 px-1.5 py-[1px] text-[9px] font-semibold uppercase tracking-wider text-white/30">
          Soon
        </span>
      )}
    </div>
  );
}

function CompactConnector({ active, delay = 0 }: { active: boolean; delay?: number }) {
  return (
    <div className="flex min-w-[32px] flex-1 items-center justify-center relative mt-[-16px]">
      {/* Base line */}
      <div
        className={`h-[2px] w-full rounded-full ${
          active
            ? "bg-gradient-to-r from-uipath-orange via-uipath-orange to-uipath-orange/40"
            : "bg-white/10"
        }`}
      />
      {/* Animated flowing dot */}
      {active && (
        <div className="absolute inset-0 flex items-center overflow-hidden">
          <div
            className="h-[3px] w-8 rounded-full bg-gradient-to-r from-transparent via-uipath-orange to-transparent animate-flow-right"
            style={{ animationDelay: `${delay}s` }}
          />
        </div>
      )}
      {/* Arrow tip */}
      {active && (
        <svg
          className="absolute -right-1 text-uipath-orange/70"
          width="8"
          height="10"
          viewBox="0 0 8 10"
          fill="currentColor"
          aria-hidden
        >
          <path d="M0 0 L8 5 L0 10 Z" />
        </svg>
      )}
    </div>
  );
}
