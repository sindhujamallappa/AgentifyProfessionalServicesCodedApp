import type { Job } from "@/lib/api";

export type StatusMeta = {
  label: string;
  chip: string;
  dot: string;
};

// Single source of truth for job-status pill text and chip/dot classes.
// Labels here use the short variants ("Queued", "Review") that match the
// dashboard strip and detail page — the older long forms in the jobs table
// were drifting apart.
const STATUS_META: Record<string, StatusMeta> = {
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
  pending: {
    label: "Pending",
    chip: "bg-uipath-line text-uipath-muted",
    dot: "bg-uipath-line",
  },
  soon: {
    label: "Soon",
    chip: "bg-uipath-line/60 text-uipath-muted",
    dot: "bg-uipath-line/60",
  },
};

const FALLBACK_META: StatusMeta = {
  label: "—",
  chip: "bg-uipath-line text-uipath-muted",
  dot: "bg-uipath-line",
};

export function getStatusMeta(status: string): StatusMeta {
  return STATUS_META[status] ?? FALLBACK_META;
}

const INPUT_TYPE_LABELS: Record<Job["input_type"], string> = {
  doc: "Word Document",
  pdf: "PDF Document",
  pdd_doc: "BRD/SOP Document",
  video: "Video Recording",
  transcript: "Transcript",
  meeting_url: "Meeting URL",
};

export function getInputTypeLabel(type: Job["input_type"]): string {
  return INPUT_TYPE_LABELS[type] ?? type;
}
