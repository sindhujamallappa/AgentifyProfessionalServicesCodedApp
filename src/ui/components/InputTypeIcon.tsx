import type { Job } from "@/lib/api";

const COMMON = {
  width: 14,
  height: 14,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** Small icon badge indicating the source document type of a job. */
export function InputTypeIcon({
  type,
  size = "md",
}: {
  type: Job["input_type"];
  size?: "sm" | "md";
}) {
  const dim = size === "sm" ? "h-5 w-5" : "h-6 w-6";
  const wrapper = `flex ${dim} shrink-0 items-center justify-center rounded-md bg-uipath-orangeSoft text-uipath-orange`;

  switch (type) {
    case "doc":
    case "pdd_doc":
      return (
        <div className={wrapper} title="BRD / SOP document">
          <svg {...COMMON}>
            <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="9" y1="13" x2="15" y2="13" />
            <line x1="9" y1="17" x2="15" y2="17" />
          </svg>
        </div>
      );
    case "pdf":
      return (
        <div className={wrapper} title="PDF document">
          <svg {...COMMON}>
            <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="8" y1="13" x2="16" y2="13" />
            <line x1="8" y1="17" x2="13" y2="17" />
          </svg>
        </div>
      );
    case "video":
      return (
        <div className={wrapper} title="Video recording">
          <svg {...COMMON}>
            <polygon points="23 7 16 12 23 17 23 7" />
            <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
          </svg>
        </div>
      );
    case "transcript":
      return (
        <div className={wrapper} title="Transcript">
          <svg {...COMMON}>
            <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
          </svg>
        </div>
      );
    case "meeting_url":
      return (
        <div className={wrapper} title="Meeting URL">
          <svg {...COMMON}>
            <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" />
          </svg>
        </div>
      );
  }
}
