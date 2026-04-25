
import type { Job, StageDetail } from "@/lib/api";
import { getStageLabel, nextStage } from "@/components/brand/lifecycle";

type Props = {
  job: Job;
  stage: StageDetail | null;
  onApprove: () => void | Promise<void>;
  approving: boolean;
};

export function NextStepsPanel({ job, stage, onApprove, approving }: Props) {
  const currentStage =
    stage ?? (job.stages[job.stages.length - 1] as unknown as StageDetail);
  const kind = currentStage?.kind ?? "pdd";
  const label = getStageLabel(kind);
  const next = nextStage(kind);

  const status = currentStage?.status ?? "pending";

  let headline = "";
  let detail = "";
  switch (status) {
    case "pending":
      headline = `Queued: ${label}`;
      detail = "The agent will start shortly.";
      break;
    case "running":
      headline = `Running: ${label}`;
      detail = "Watch the live agent activity on the left.";
      break;
    case "awaiting_review":
      headline = `Ready for review: ${label}`;
      detail =
        "Review the generated content, edit any sections, then approve to continue.";
      break;
    case "approved":
      headline = `${label} approved`;
      detail = next
        ? `Up next: ${next.label}${next.available ? "" : " (coming soon)"}`
        : "All current stages complete.";
      break;
    case "failed":
      headline = `${label} failed`;
      detail =
        currentStage?.error ??
        "See the live agent panel for the error details.";
      break;
  }

  return (
    <div className="card p-6 space-y-4">
      <div>
        <h3 className="text-sm font-semibold uppercase tracking-wider text-uipath-muted">
          Next Steps
        </h3>
        <p className="mt-2 text-base font-semibold text-uipath-ink">
          {headline}
        </p>
        <p className="text-sm text-uipath-slate">{detail}</p>
      </div>

      <div className="space-y-2">
        <button
          type="button"
          onClick={onApprove}
          disabled={status !== "awaiting_review" || approving}
          className="btn-primary w-full"
        >
          {status === "approved"
            ? "Approved ✓"
            : approving
              ? "Approving…"
              : `Approve ${label}`}
        </button>
        {next && (
          <div
            className={`rounded-md border px-3 py-2 text-xs ${
              next.available
                ? "border-uipath-orange/40 bg-uipath-orangeSoft text-uipath-orangeDark"
                : "border-uipath-line bg-uipath-cloud text-uipath-muted"
            }`}
          >
            <div className="font-semibold uppercase tracking-wider">
              Up next
            </div>
            <div className="mt-0.5">{next.label}</div>
            {!next.available && (
              <div className="mt-0.5 text-[11px]">Coming soon</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
