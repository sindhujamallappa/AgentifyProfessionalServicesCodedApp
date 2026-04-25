
import type { StageSummary } from "@/lib/api";
import { LIFECYCLE_STAGES } from "@/components/brand/lifecycle";

type Status = StageSummary["status"] | "upcoming";

function statusFor(
  kind: string,
  jobStages: StageSummary[],
  available: boolean,
): Status {
  if (!available) return "upcoming";
  const match = jobStages.find((s) => s.kind === kind);
  return (match?.status as Status) ?? "pending";
}

function DotIcon({ status }: { status: Status }) {
  const base = "flex h-8 w-8 items-center justify-center rounded-full border-2";
  switch (status) {
    case "approved":
      return (
        <div
          className={`${base} border-uipath-success bg-uipath-success text-white`}
        >
          ✓
        </div>
      );
    case "running":
      return (
        <div
          className={`${base} border-uipath-orange bg-uipath-orange text-white animate-pulse`}
        >
          •
        </div>
      );
    case "awaiting_review":
      return (
        <div
          className={`${base} border-uipath-orange bg-white text-uipath-orange`}
        >
          !
        </div>
      );
    case "failed":
      return (
        <div
          className={`${base} border-uipath-danger bg-uipath-danger text-white`}
        >
          ×
        </div>
      );
    case "pending":
      return (
        <div className={`${base} border-uipath-line bg-white text-uipath-muted`}>
          ○
        </div>
      );
    case "upcoming":
    default:
      return (
        <div
          className={`${base} border-dashed border-uipath-line bg-uipath-cloud text-uipath-muted`}
        >
          ·
        </div>
      );
  }
}

export function LifecycleStepper({
  stages,
}: {
  stages: StageSummary[];
}) {
  return (
    <div className="card p-6">
      <h3 className="mb-5 text-sm font-semibold uppercase tracking-wider text-uipath-muted">
        Delivery Lifecycle
      </h3>
      <ol className="space-y-5">
        {LIFECYCLE_STAGES.map((stage, idx) => {
          const status = statusFor(stage.kind, stages, stage.available);
          const isLast = idx === LIFECYCLE_STAGES.length - 1;
          return (
            <li key={stage.kind} className="relative flex gap-3">
              {!isLast && (
                <div className="absolute left-4 top-8 h-full w-px bg-uipath-line" />
              )}
              <DotIcon status={status} />
              <div className="flex-1 pb-1">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-sm font-medium ${
                      status === "upcoming"
                        ? "text-uipath-muted"
                        : "text-uipath-ink"
                    }`}
                  >
                    {stage.label}
                  </span>
                  {!stage.available && (
                    <span className="rounded-full bg-uipath-line px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
                      Coming soon
                    </span>
                  )}
                </div>
                <p className="text-xs text-uipath-muted mt-0.5">
                  {stage.description}
                </p>
                {status !== "upcoming" && (
                  <span
                    className={`mt-1 inline-block text-[11px] font-semibold uppercase tracking-wider ${
                      status === "approved"
                        ? "text-uipath-success"
                        : status === "running"
                          ? "text-uipath-orange"
                          : status === "awaiting_review"
                            ? "text-uipath-orange"
                            : status === "failed"
                              ? "text-uipath-danger"
                              : "text-uipath-muted"
                    }`}
                  >
                    {status.replace("_", " ")}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
