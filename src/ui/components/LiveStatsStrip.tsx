
import { useMemo } from "react";
import { type Job } from "@/lib/api";

type Counts = {
  total: number;
  running: number;
  review: number;
  approved: number;
  failed: number;
};

function countJobs(jobs: Job[]): Counts {
  const c: Counts = { total: jobs.length, running: 0, review: 0, approved: 0, failed: 0 };
  for (const j of jobs) {
    if (j.status === "running" || j.status === "uploaded") c.running += 1;
    else if (j.status === "awaiting_review") c.review += 1;
    else if (j.status === "approved") c.approved += 1;
    else if (j.status === "failed") c.failed += 1;
  }
  return c;
}

export function LiveStatsStrip({ jobs }: { jobs: Job[] | null }) {
  const counts = useMemo(() => (jobs ? countJobs(jobs) : null), [jobs]);

  const items: { label: string; value: number | string; tone: string; pulse?: boolean }[] =
    counts === null
      ? [
          { label: "Total runs", value: "—", tone: "text-uipath-muted" },
          { label: "In progress", value: "—", tone: "text-uipath-muted" },
          { label: "Awaiting review", value: "—", tone: "text-uipath-muted" },
          { label: "Approved", value: "—", tone: "text-uipath-muted" },
          { label: "Failed", value: "—", tone: "text-uipath-muted" },
        ]
      : [
          { label: "Total runs", value: counts.total, tone: "text-uipath-navy" },
          {
            label: "In progress",
            value: counts.running,
            tone: "text-uipath-orange",
            pulse: counts.running > 0,
          },
          {
            label: "Awaiting review",
            value: counts.review,
            tone: "text-uipath-orange",
          },
          { label: "Approved", value: counts.approved, tone: "text-uipath-success" },
          {
            label: "Failed",
            value: counts.failed,
            tone: counts.failed > 0 ? "text-uipath-danger" : "text-uipath-muted",
          },
        ];

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {items.map((it) => (
        <div
          key={it.label}
          className="rounded-xl border border-uipath-line bg-white/80 px-3 py-2 shadow-sm backdrop-blur"
        >
          <div className="flex items-center gap-1.5">
            {it.pulse && (
              <span className="relative inline-flex h-1.5 w-1.5">
                <span className="absolute inset-0 animate-ping rounded-full bg-uipath-orange opacity-70" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-uipath-orange" />
              </span>
            )}
            <div className={`text-xl font-bold leading-none ${it.tone}`}>
              {it.value}
            </div>
          </div>
          <div className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
            {it.label}
          </div>
        </div>
      ))}
    </div>
  );
}
