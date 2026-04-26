import type { StageDetail } from "@/lib/api";
import { formatDuration } from "@/lib/dateFormat";

// Renders the LLM run summary (tokens · generation time · tok/s · calls ·
// wrap time) inline at the top of editors. Mirrors the pill set in
// JobDetailPage's Hero but with editor-friendly tinting. Hidden entirely
// when the stage has no LLMRun records yet (e.g. still running before
// first response, or legacy rows that pre-date llmRun tracking).
export function StageRunStats({
  stage,
  className,
}: {
  stage: StageDetail;
  className?: string;
}) {
  const out = stage.output;
  const usage = out?.token_usage ?? null;
  const genMs = out?.generation_ms ?? 0;
  // If the StageOutput came from an older cache snapshot it may carry
  // tokens without a run_count field. Token usage means at least one call
  // happened, so fall back to 1 instead of hiding the pill.
  const calls = out?.run_count ?? (usage ? 1 : 0);
  const wrapMs = computeWrapMs(stage);
  if (!usage && !genMs && !wrapMs && calls === 0) return null;

  return (
    <div
      className={`flex items-center gap-x-4 gap-y-1 flex-wrap text-[11px] text-uipath-muted tabular-nums ${className ?? ""}`}
    >
      {usage && (
        <span
          className="inline-flex items-center gap-1"
          title="Input · Output · Total tokens"
        >
          <TokenIcon />
          <span className="text-uipath-muted/70">in</span>
          <span className="text-uipath-slate">{usage.input_tokens.toLocaleString()}</span>
          <span className="text-uipath-line">·</span>
          <span className="text-uipath-muted/70">out</span>
          <span className="text-uipath-slate">{usage.output_tokens.toLocaleString()}</span>
          <span className="text-uipath-line">·</span>
          <span className="text-uipath-muted/70">total</span>
          <span className="font-semibold text-uipath-ink">
            {usage.total_tokens.toLocaleString()}
          </span>
        </span>
      )}
      {genMs > 0 && (
        <span
          className="inline-flex items-center gap-1"
          title={
            calls > 1
              ? `LLM generation time across ${calls} calls`
              : "LLM generation time"
          }
        >
          <SparkIcon />
          <span className="text-uipath-muted/70">LLM time</span>
          <span className="font-semibold text-uipath-ink">{formatDuration(genMs)}</span>
          {usage && (
            <>
              <span className="text-uipath-line">·</span>
              <span className="text-uipath-slate">
                {Math.round(usage.output_tokens / (genMs / 1000))}
              </span>
              <span className="text-uipath-muted/70">tok/s</span>
            </>
          )}
        </span>
      )}
      {calls >= 1 && (
        <span
          className="inline-flex items-center gap-1"
          title="Number of LLM API calls this stage made"
        >
          <CallIcon />
          <span className="font-semibold text-uipath-ink">{calls}</span>
          <span className="text-uipath-muted/70">LLM {calls === 1 ? "call" : "calls"}</span>
        </span>
      )}
      {wrapMs != null && wrapMs > 0 && (
        <span
          className="inline-flex items-center gap-1"
          title="Wall time from when this stage started to when it finished"
        >
          <CheckIcon />
          <span className="text-uipath-muted/70">wrapped</span>
          <span className="font-semibold text-uipath-ink">{formatDuration(wrapMs)}</span>
        </span>
      )}
    </div>
  );
}

function computeWrapMs(stage: StageDetail): number | null {
  // Show whenever we have both timestamps — covers approved stages AND
  // awaiting_review stages where the LLM has finished but the user hasn't
  // approved yet. (Stage handlers stamp completedAt when the bucket write
  // settles, regardless of approval status.)
  if (!stage.started_at || !stage.completed_at) return null;
  const start = new Date(stage.started_at).getTime();
  const end = new Date(stage.completed_at).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const delta = end - start;
  return delta > 0 ? delta : null;
}

function TokenIcon() {
  return (
    <svg
      width="11"
      height="11"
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
      width="11"
      height="11"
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

function CallIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      width="11"
      height="11"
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
