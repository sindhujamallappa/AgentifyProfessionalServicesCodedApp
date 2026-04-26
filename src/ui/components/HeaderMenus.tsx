import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { fetchHealth, listJobs, type HealthInfo, type Job } from "@/lib/api";
import { formatRelativeTime } from "@/lib/dateFormat";
import { LIFECYCLE_STAGES } from "@/components/brand/lifecycle";
import { getSdk } from "../../uipath/client";

type Tone = "ok" | "warn" | "danger" | "muted";
type Theme = "light" | "dark";
type Motion = "standard" | "reduced";

const THEME_KEY = "ps-delivery-theme";
const MOTION_KEY = "ps-delivery-motion";

export function SystemStatusMenu() {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [rows, setRows] = useState<StatusRow[]>([]);
  const ref = useDropdownDismiss(open, setOpen);
  const checkingRef = useRef(false);

  const overallTone = useMemo<Tone>(() => {
    if (rows.length === 0) return "muted";
    if (rows.some((row) => row.tone === "danger")) return "danger";
    if (rows.some((row) => row.tone === "warn")) return "warn";
    return "ok";
  }, [rows]);

  function toggleStatusMenu() {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen) {
      void refreshStatus();
    }
  }

  useEffect(() => {
    void refreshStatus();
  }, []);

  async function refreshStatus() {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setLoading(true);
    const next: StatusRow[] = [];

    try {
      const sdk = await getSdk();
      next.push({
        label: "UiPath session",
        detail: sdk.config.tenantName
          ? `${sdk.config.orgName} / ${sdk.config.tenantName}`
          : "Managed session",
        tone: sdk.isAuthenticated() ? "ok" : "warn",
      });
    } catch (error) {
      next.push({
        label: "UiPath session",
        detail: errorText(error),
        tone: "danger",
      });
    }

    try {
      const jobs = await listJobs({ force: true });
      next.push({
        label: "Data Service",
        detail: `${jobs.length} active run${jobs.length === 1 ? "" : "s"} reachable`,
        tone: "ok",
      });
    } catch (error) {
      next.push({
        label: "Data Service",
        detail: errorText(error),
        tone: "danger",
      });
    }

    try {
      const health = await fetchHealth();
      next.push({
        label: "LLM Gateway",
        detail: healthLabel(health),
        tone: health.status === "ok" ? "ok" : "warn",
      });
    } catch (error) {
      next.push({
        label: "LLM Gateway",
        detail: errorText(error),
        tone: "danger",
      });
    }

    setRows(next);
    setCheckedAt(new Date());
    setLoading(false);
    checkingRef.current = false;
  }

  return (
    <div ref={ref} className="relative">
      <MenuIconButton
        label="System status"
        open={open}
        tone={overallTone}
        onClick={toggleStatusMenu}
      >
        <StatusIcon />
      </MenuIconButton>
      {open && (
        <MenuPanel width="w-[min(24rem,calc(100vw-2rem))]">
          <MenuHeader
            title="System Status"
            subtitle={
              checkedAt ? `Checked ${checkedAt.toLocaleTimeString()}` : "Live checks"
            }
            action={
              <button
                type="button"
                onClick={() => void refreshStatus()}
                disabled={loading}
                className="rounded-md border border-line2 bg-surface px-2.5 py-1 text-[11px] font-semibold text-uipath-slate transition hover:border-uipath-orange hover:text-uipath-orange disabled:opacity-60"
              >
                {loading ? "Checking" : "Refresh"}
              </button>
            }
          />
          <div className="space-y-2 px-3 py-3">
            {(rows.length ? rows : statusSkeletonRows).map((row) => (
              <StatusLine key={row.label} row={row} loading={loading && rows.length === 0} />
            ))}
          </div>
        </MenuPanel>
      )}
    </div>
  );
}

export function ActivityMenu() {
  const [open, setOpen] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState<string | null>(null);
  const ref = useDropdownDismiss(open, setOpen);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const next = await listJobs();
        if (!cancelled) {
          setJobs(next);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(errorText(e));
      }
    };
    void refresh();
    const id = window.setInterval(() => {
      if (typeof document !== "undefined" && !document.hidden) void refresh();
    }, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (open) void listJobs().then(setJobs).catch((e) => setError(errorText(e)));
  }, [open]);

  const actionCount = jobs.filter(
    (job) => job.status === "awaiting_review" || job.status === "failed",
  ).length;
  const recent = [...jobs]
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .slice(0, 6);

  return (
    <div ref={ref} className="relative">
      <MenuIconButton
        label="Activity"
        open={open}
        badge={actionCount}
        onClick={() => setOpen((v) => !v)}
      >
        <BellIcon />
      </MenuIconButton>
      {open && (
        <MenuPanel width="w-[min(25rem,calc(100vw-2rem))]">
          <MenuHeader
            title="Activity"
            subtitle={
              actionCount > 0
                ? `${actionCount} item${actionCount === 1 ? "" : "s"} need attention`
                : "No urgent items"
            }
          />
          <div className="max-h-[24rem] overflow-y-auto px-3 py-3">
            {error ? (
              <div className="rounded-md border border-uipath-danger/25 bg-uipath-danger/5 px-3 py-2 text-xs text-uipath-danger">
                {error}
              </div>
            ) : recent.length === 0 ? (
              <div className="rounded-md border border-dashed border-line2 bg-canvas px-3 py-5 text-center text-xs text-uipath-muted">
                No recent runs yet.
              </div>
            ) : (
              <div className="space-y-2">
                {recent.map((job) => (
                  <ActivityItem
                    key={job.id}
                    job={job}
                    onClick={() => setOpen(false)}
                  />
                ))}
              </div>
            )}
          </div>
          <div className="border-t border-line2 bg-canvas px-3 py-3">
            <Link
              to="/jobs"
              onClick={() => setOpen(false)}
              className="inline-flex w-full items-center justify-center rounded-md border border-line2 bg-surface px-3 py-2 text-xs font-semibold text-uipath-slate transition hover:border-uipath-orange hover:text-uipath-orange"
            >
              View all runs
            </Link>
          </div>
        </MenuPanel>
      )}
    </div>
  );
}

export function SettingsMenu() {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>("light");
  const [motion, setMotion] = useState<Motion>("standard");
  const ref = useDropdownDismiss(open, setOpen);

  useEffect(() => {
    setTheme(document.documentElement.classList.contains("dark") ? "dark" : "light");
    try {
      setMotion(localStorage.getItem(MOTION_KEY) === "reduced" ? "reduced" : "standard");
    } catch {
      setMotion("standard");
    }
  }, []);

  const applyTheme = (next: Theme) => {
    setTheme(next);
    document.documentElement.classList.toggle("dark", next === "dark");
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Ignore private browsing or quota failures.
    }
  };

  const applyMotion = (next: Motion) => {
    setMotion(next);
    document.documentElement.classList.toggle("app-reduce-motion", next === "reduced");
    try {
      localStorage.setItem(MOTION_KEY, next);
    } catch {
      // Ignore private browsing or quota failures.
    }
  };

  return (
    <div ref={ref} className="relative">
      <MenuIconButton
        label="Settings"
        open={open}
        onClick={() => setOpen((v) => !v)}
      >
        <SettingsIcon />
      </MenuIconButton>
      {open && (
        <MenuPanel width="w-[min(22rem,calc(100vw-2rem))]">
          <MenuHeader title="Settings" subtitle="App preferences" />
          <div className="space-y-4 px-3 py-3">
            <SettingBlock
              label="Theme"
              description="Controls the app appearance on this browser."
            >
              <SegmentedControl
                value={theme}
                options={[
                  { value: "light", label: "Light" },
                  { value: "dark", label: "Dark" },
                ]}
                onChange={applyTheme}
              />
            </SettingBlock>
            <SettingBlock
              label="Motion"
              description="Reduces animation for calmer review sessions."
            >
              <SegmentedControl
                value={motion}
                options={[
                  { value: "standard", label: "Standard" },
                  { value: "reduced", label: "Reduced" },
                ]}
                onChange={applyMotion}
              />
            </SettingBlock>
          </div>
        </MenuPanel>
      )}
    </div>
  );
}

type StatusRow = {
  label: string;
  detail: string;
  tone: Tone;
};

const statusSkeletonRows: StatusRow[] = [
  { label: "UiPath session", detail: "Checking...", tone: "muted" },
  { label: "Data Service", detail: "Checking...", tone: "muted" },
  { label: "LLM Gateway", detail: "Checking...", tone: "muted" },
];

function MenuIconButton({
  label,
  open,
  badge,
  tone,
  onClick,
  children,
}: {
  label: string;
  open: boolean;
  badge?: number;
  tone?: Tone;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative inline-flex h-8 w-8 items-center justify-center rounded-md border text-white/90 transition ${
        open
          ? "border-uipath-orange bg-white/10 text-uipath-orange"
          : "border-white/20 bg-white/10 hover:border-uipath-orange hover:text-uipath-orange"
      }`}
      title={label}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
    >
      {children}
      {tone ? (
        <span
          className={`absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border border-uipath-navy ${toneDotClass(tone)}`}
          aria-hidden
        />
      ) : null}
      {badge ? (
        <span className="absolute -right-1.5 -top-1.5 flex min-w-[16px] items-center justify-center rounded-full bg-uipath-orange px-1 text-[9px] font-bold leading-4 text-white">
          {badge > 9 ? "9+" : badge}
        </span>
      ) : null}
    </button>
  );
}

function MenuPanel({
  width,
  children,
}: {
  width: string;
  children: React.ReactNode;
}) {
  return (
    <div
      role="menu"
      className={`absolute right-0 top-10 z-50 overflow-hidden rounded-lg border border-line2 bg-surface text-uipath-ink shadow-card ${width}`}
    >
      {children}
    </div>
  );
}

function MenuHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line2 bg-canvas px-4 py-3">
      <div className="min-w-0">
        <div className="text-sm font-bold text-uipath-ink">{title}</div>
        <div className="mt-0.5 truncate text-xs text-uipath-muted">{subtitle}</div>
      </div>
      {action}
    </div>
  );
}

function StatusLine({
  row,
  loading,
}: {
  row: StatusRow;
  loading?: boolean;
}) {
  return (
    <div className="flex items-start gap-3 rounded-md border border-line2 bg-canvas px-3 py-2">
      <span
        className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${toneDotClass(row.tone)} ${
          loading ? "animate-pulse" : ""
        }`}
      />
      <div className="min-w-0 flex-1">
        <div className="text-xs font-bold text-uipath-ink">{row.label}</div>
        <div className="mt-0.5 truncate text-[11px] text-uipath-muted">
          {row.detail}
        </div>
      </div>
    </div>
  );
}

function ActivityItem({
  job,
  onClick,
}: {
  job: Job;
  onClick: () => void;
}) {
  const meta = activityMeta(job);
  return (
    <Link
      to={`/jobs/${job.id}`}
      onClick={onClick}
      className="block rounded-md border border-line2 bg-surface px-3 py-2 transition hover:border-uipath-orange hover:bg-canvas"
    >
      <div className="flex items-start gap-3">
        <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${toneDotClass(meta.tone)}`} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="truncate text-xs font-bold text-uipath-ink">
              {job.project_name || job.source_filename || job.source_url || "Untitled run"}
            </div>
            <span className="shrink-0 text-[10px] text-uipath-muted">
              {formatRelativeTime(job.updated_at)}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-uipath-muted">
            <span>{meta.label}</span>
            <span className="text-uipath-muted/60">-</span>
            <span>{activeStageLabel(job)}</span>
          </div>
        </div>
      </div>
    </Link>
  );
}

function SettingBlock({
  label,
  description,
  children,
}: {
  label: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-md border border-line2 bg-canvas px-3 py-3">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-bold text-uipath-ink">{label}</div>
          <div className="mt-0.5 text-[11px] leading-relaxed text-uipath-muted">
            {description}
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}

function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="grid grid-cols-2 rounded-md border border-line2 bg-surface p-0.5">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            className={`rounded px-2 py-1.5 text-[11px] font-semibold transition ${
              active
                ? "bg-uipath-orange text-white shadow-sm"
                : "text-uipath-muted hover:bg-canvas hover:text-uipath-ink"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function useDropdownDismiss<T extends HTMLElement = HTMLDivElement>(
  open: boolean,
  setOpen: (open: boolean) => void,
) {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, setOpen]);
  return ref;
}

function activeStageLabel(job: Job): string {
  const stage =
    job.stages.find((s) => s.status !== "approved") ??
    job.stages[job.stages.length - 1];
  if (!stage) return "No stage";
  return LIFECYCLE_STAGES.find((item) => item.kind === stage.kind)?.label ?? stage.kind;
}

function activityMeta(job: Job): { label: string; tone: Tone } {
  switch (job.status) {
    case "awaiting_review":
      return { label: "Review required", tone: "warn" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "running":
    case "uploaded":
      return { label: "Running", tone: "ok" };
    case "approved":
      return { label: "Approved", tone: "muted" };
    default:
      return { label: "Updated", tone: "muted" };
  }
}

function healthLabel(health: HealthInfo): string {
  return `${health.llm_provider} - ${health.model_display}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toneDotClass(tone: Tone): string {
  switch (tone) {
    case "ok":
      return "bg-uipath-success";
    case "warn":
      return "bg-uipath-orange";
    case "danger":
      return "bg-uipath-danger";
    default:
      return "bg-white/35";
  }
}

function StatusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 12h4l3 8 4-16 3 8h4" />
    </svg>
  );
}

function BellIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.52a2 2 0 0 1-1 1.72l-.15.1a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.1a2 2 0 0 1-1-1.72v-.52a2 2 0 0 1 1-1.72l.15-.1a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}
