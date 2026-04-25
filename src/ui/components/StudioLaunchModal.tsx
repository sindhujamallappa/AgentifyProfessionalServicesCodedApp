
import { useEffect, useRef, useState } from "react";

// =======================================================================
//  StudioLaunchModal — shown while POST /open-in-studio is in flight.
//
//  The backend endpoint is synchronous (one request, one response), so
//  there is no real progress stream to hook into. Instead the modal
//  drives a 4-phase stepper on timed client-side budgets that roughly
//  match observed backend timing:
//
//      ~0.8 s   Scaffold project.json + Main.xaml
//      ~3.0 s   Build ADD.docx + ASDD.docx and drop into the project
//      ~4.0 s   Launch Studio (uip rpa start-studio)
//      ~1.0 s   Open project (uip rpa open-project)
//
//  If the POST resolves before the final step's budget has elapsed we
//  skip straight to the completion state. If the POST is slower we sit
//  on the final step's pulse animation until the promise lands. Either
//  way the user sees "something is happening" rather than a dead button.
//
//  Auto-closes ~400 ms after a successful result so the green check is
//  visible long enough to register. On error the modal stays open with
//  the backend's hint plus Close / Retry buttons.
// =======================================================================

export type StudioResult = {
  status: "ok" | "error" | "missing_cli";
  hint: string;
  project_dir?: string;
};

export type Phase = {
  label: string;
  /** Duration in ms this phase is allowed to hold the "active" state. */
  ms: number;
};

export type BannerTitles = {
  launching: string;
  success: string;
  error: string;
  subtitleLaunching: string;
  subtitleSuccess: string;
};

type Props = {
  open: boolean;
  /** Final backend result, or null while the POST is still in flight. */
  result: StudioResult | null;
  onClose: () => void;
  onRetry: () => void;
  /** Override the default phase list. If omitted the four-step "Launch
   * UiPath Studio" flow is used, which is the historical behaviour. */
  phases?: Phase[];
  /** Override the default title strings. If omitted the historical
   * launch-Studio copy is used. */
  titles?: BannerTitles;
};

const DEFAULT_PHASES: Phase[] = [
  { label: "Scaffolding project folder", ms: 800 },
  { label: "Building ADD and ASDD docs", ms: 3000 },
  { label: "Launching UiPath Studio", ms: 4000 },
  { label: "Opening project in Studio", ms: 1200 },
];

const DEFAULT_TITLES: BannerTitles = {
  launching: "Launching UiPath Studio…",
  success: "UiPath Studio is ready",
  error: "Could not launch UiPath Studio",
  subtitleLaunching: "This usually takes about 8 seconds",
  subtitleSuccess: "Opening the project in your Studio window",
};

export function StudioLaunchModal({
  open,
  result,
  onClose,
  onRetry,
  phases = DEFAULT_PHASES,
  titles = DEFAULT_TITLES,
}: Props) {
  const PHASES = phases;
  const TOTAL_MS = PHASES.reduce((acc, p) => acc + p.ms, 0);
  // Which phase is currently "active". When `done` is true, every
  // phase renders as completed (green check).
  const [phase, setPhase] = useState(0);
  const [done, setDone] = useState(false);
  // Derived progress for the bar (0–100). We animate it in rAF so it
  // feels linear instead of stepping between phase boundaries.
  const [progress, setProgress] = useState(0);

  const startedAt = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const autoCloseRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset + start timers whenever the modal opens.
  useEffect(() => {
    if (!open) {
      setPhase(0);
      setDone(false);
      setProgress(0);
      startedAt.current = null;
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (autoCloseRef.current) clearTimeout(autoCloseRef.current);
      return;
    }
    // Open: reset state, kick off the progress loop.
    setPhase(0);
    setDone(false);
    setProgress(0);
    startedAt.current = performance.now();

    function tick() {
      if (startedAt.current == null) return;
      const elapsed = performance.now() - startedAt.current;
      // Clamp to TOTAL_MS — 0.5s before the end, so we always leave a
      // little headroom on the final step while waiting for the POST.
      const pct = Math.min(100, (elapsed / (TOTAL_MS - 500)) * 100);
      setProgress(pct);

      // Step through phases by cumulative time.
      let cum = 0;
      let idx = 0;
      for (let i = 0; i < PHASES.length; i++) {
        cum += PHASES[i].ms;
        if (elapsed < cum) {
          idx = i;
          break;
        }
        idx = i;
      }
      setPhase(idx);
      rafRef.current = requestAnimationFrame(tick);
    }
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (autoCloseRef.current) clearTimeout(autoCloseRef.current);
    };
  }, [open]);

  // React to result landing.
  useEffect(() => {
    if (!open || !result) return;
    // Freeze progress where it is; on success snap to the completed
    // state so every step renders green and the bar fills.
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (result.status === "ok") {
      setDone(true);
      setPhase(PHASES.length - 1);
      setProgress(100);
    }
    // Banner stays on screen in both success and error states — user
    // dismisses it manually via Close when ready.
  }, [open, result]);

  // ESC closes — but only once the POST has resolved (otherwise we'd
  // leave the user staring at Studio opening behind a dismissed modal
  // with no feedback).
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && result) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, result, onClose]);

  if (!open) return null;

  const isError = result && result.status !== "ok";
  const isSuccess = result && result.status === "ok";

  return (
    <section
      role="status"
      aria-live="polite"
      aria-busy={!result}
      aria-labelledby="studio-launch-title"
      className="border-b border-uipath-line bg-gradient-to-b from-uipath-cloud/50 to-white animate-[slideDown_220ms_ease-out]"
      style={{
        // Inline keyframe so we don't have to touch tailwind.config for a
        // single-use animation. Keeps the launch banner contained.
        animationName: "slideDown",
      }}
    >
      <style>{`
        @keyframes slideDown {
          from { opacity: 0; transform: translateY(-8px); max-height: 0; }
          to   { opacity: 1; transform: translateY(0);   max-height: 300px; }
        }
      `}</style>
      <div className="flex items-start gap-4 px-5 py-4 relative">
        {/* Dismiss — visible once the backend has returned so users can
            clear the banner after Studio opens. Hidden mid-launch so
            the user can't close the feedback while we're still working. */}
        {result && !isError && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Dismiss"
            title="Dismiss"
            className="absolute right-3 top-3 inline-flex h-6 w-6 items-center justify-center rounded-md text-uipath-muted hover:bg-uipath-line/50 hover:text-uipath-ink transition"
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
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        )}
        {/* Title + stepper + progress — full-width, no logo plaque. */}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-3 flex-wrap">
            <h3
              id="studio-launch-title"
              className="text-sm font-bold text-uipath-ink"
            >
              {isSuccess
                ? titles.success
                : isError
                  ? titles.error
                  : titles.launching}
            </h3>
            <span className="text-[11px] text-uipath-muted">
              {isSuccess
                ? titles.subtitleSuccess
                : isError
                  ? (result?.hint ?? "Unknown error")
                  : titles.subtitleLaunching}
            </span>
          </div>

          {/* Horizontal stepper */}
          <ul
            className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2"
            aria-hidden={!!isError}
          >
            {PHASES.map((p, i) => {
              const completed = done || i < phase;
              const active = !done && i === phase;
              return (
                <li
                  key={p.label}
                  className="flex items-center gap-2 text-[11px]"
                >
                  <StepIcon
                    state={completed ? "done" : active ? "active" : "pending"}
                  />
                  <span
                    className={
                      completed
                        ? "text-uipath-ink font-medium"
                        : active
                          ? "text-uipath-ink font-semibold"
                          : "text-uipath-muted"
                    }
                  >
                    {p.label}
                  </span>
                </li>
              );
            })}
          </ul>

          {/* Progress bar */}
          <div className="mt-3 h-1 rounded-full bg-uipath-line overflow-hidden">
            <div
              className={`h-full rounded-full transition-[width] duration-150 ${
                isError
                  ? "bg-uipath-danger"
                  : isSuccess
                    ? "bg-uipath-success"
                    : "bg-uipath-orange"
              }`}
              style={{ width: `${isSuccess ? 100 : progress}%` }}
            />
          </div>

          {/* Error actions */}
          {isError && (
            <div className="mt-3 flex items-center justify-between gap-2 flex-wrap">
              {result?.project_dir && (
                <code className="text-[11px] font-mono text-uipath-muted truncate max-w-[60%]">
                  {result.project_dir}
                </code>
              )}
              <div className="flex items-center gap-2 ml-auto">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-uipath-line px-3 py-1 text-[11px] font-semibold text-uipath-slate hover:border-uipath-muted hover:text-uipath-ink transition"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={onRetry}
                  className="rounded-md bg-uipath-orange px-3 py-1 text-[11px] font-semibold text-white shadow-sm hover:bg-uipath-orangeDark transition"
                >
                  Retry
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function StepIcon({ state }: { state: "pending" | "active" | "done" }) {
  if (state === "done") {
    return (
      <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-uipath-success text-white flex-shrink-0">
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="20 6 9 17 4 12" />
        </svg>
      </span>
    );
  }
  if (state === "active") {
    return (
      <span className="relative inline-flex h-5 w-5 items-center justify-center flex-shrink-0">
        <span className="absolute inset-0 rounded-full bg-uipath-orange/30 animate-ping" />
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-uipath-orange" />
      </span>
    );
  }
  return (
    <span className="inline-flex h-5 w-5 items-center justify-center flex-shrink-0">
      <span className="inline-flex h-2.5 w-2.5 rounded-full border border-uipath-line bg-white" />
    </span>
  );
}
