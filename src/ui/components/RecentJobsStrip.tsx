
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { type Job } from "@/lib/api";
import { getStageLabel } from "@/components/brand/lifecycle";

const statusMeta: Record<
  Job["status"],
  { label: string; chip: string; dot: string }
> = {
  uploaded: {
    label: "Queued",
    chip: "bg-uipath-line text-uipath-muted",
    dot: "bg-uipath-muted",
  },
  running: {
    label: "Running",
    chip: "bg-uipath-orangeSoft text-uipath-orangeDark",
    dot: "bg-uipath-orange",
  },
  awaiting_review: {
    label: "Review",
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

const inputTypeLabels: Record<Job["input_type"], string> = {
  pdd_doc: "BRD/SOP Document",
  video: "Video Recording",
  transcript: "Transcript",
  meeting_url: "Meeting URL",
};

function relativeTime(iso: string, now: number): string {
  const then = new Date(iso).getTime();
  const diff = now - then;
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

export function RecentJobsStrip({ jobs: allJobs }: { jobs: Job[] | null }) {
  const jobs = useMemo(
    () => (allJobs ? allJobs.slice(0, 4) : null),
    [allJobs],
  );

  // Keep "Xs ago" / "Xm ago" labels honest between data refreshes. The
  // parent only re-renders this component when `jobs` changes (every 10s
  // poll), so without a separate tick the timestamps would freeze.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  if (jobs === null) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-20 rounded-xl border border-uipath-line bg-white/60 animate-pulse"
          />
        ))}
      </div>
    );
  }

  if (jobs.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-uipath-line bg-white/60 px-4 py-6 text-center text-sm text-uipath-muted">
        No runs yet. Drop an artifact above to kick off your first delivery.
      </div>
    );
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {jobs.map((j) => {
        const meta = statusMeta[j.status];
        const title = j.project_name || j.source_filename || j.source_url || "(no source)";
        const currentStage =
          j.stages.find((s) => s.status !== "approved") ??
          j.stages[j.stages.length - 1];
        const stageLabel = currentStage
          ? getStageLabel(currentStage.kind)
          : null;
        return (
          <Link
            key={j.id}
            to={`/jobs/${j.id}`}
            className="group relative rounded-xl border border-uipath-line bg-white/80 p-3 shadow-sm backdrop-blur transition hover:border-uipath-orange/60 hover:shadow-md"
          >
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${meta.chip}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                {meta.label}
              </span>
              <span className="text-[10px] text-uipath-muted">
                {relativeTime(j.created_at, now)}
              </span>
            </div>
            <div className="truncate text-sm font-medium text-uipath-ink group-hover:text-uipath-orange">
              {title}
            </div>
            <div className="mt-0.5 flex items-center justify-between gap-2">
              <span className="text-[10px] uppercase tracking-wider text-uipath-muted">
                {inputTypeLabels[j.input_type] ?? j.input_type}
              </span>
              {stageLabel && (
                <span className="text-[10px] font-medium text-uipath-orange truncate">
                  {stageLabel}
                </span>
              )}
            </div>
          </Link>
        );
      })}
    </div>
  );
}
