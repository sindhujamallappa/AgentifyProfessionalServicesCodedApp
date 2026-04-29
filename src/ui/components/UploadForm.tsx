
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { uploadFile } from "@/lib/api";

type TabKey = "pdd_doc" | "video" | "transcript";

// Reject anything an attacker could use to exhaust storage / DoS the
// downstream extractor. The cap is generous for real BRDs/transcripts but
// stops the obvious 1GB-blob abuse since the file goes straight to a bucket.
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

const TABS: { key: TabKey; label: string; hint: string; accept?: string }[] = [
  {
    key: "pdd_doc",
    label: "Upload BRD/SOP",
    hint: "Upload an existing BRD/SOP (.docx / .pdf). We'll normalize it to the standard template.",
    accept: ".docx,.pdf",
  },
  {
    key: "video",
    label: "Video Recording",
    hint: "Upload a process walkthrough (.mp4 / .m4a / .wav / .mp3). We'll transcribe and generate the ADD.",
    accept: ".mp4,.m4a,.wav,.mp3,.webm",
  },
  {
    key: "transcript",
    label: "Transcript",
    hint: "Upload a transcript file (.txt / .md).",
    accept: ".txt,.md",
  },
];

export function UploadForm() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<TabKey>("pdd_doc");
  const [projectName, setProjectName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeTab = TABS.find((t) => t.key === tab)!;
  const trimmedName = projectName.trim();

  const canSubmit = !submitting && file !== null && trimmedName.length > 0;

  function validateFileForTab(selected: File): string | null {
    const name = selected.name.toLowerCase();
    if (tab === "pdd_doc" && !name.endsWith(".docx") && !name.endsWith(".pdf")) {
      return "Upload BRD/SOP supports .docx and .pdf files only.";
    }
    if (tab === "transcript" && !name.endsWith(".txt") && !name.endsWith(".md")) {
      return "Transcript upload supports .txt and .md files only.";
    }
    return null;
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!trimmedName) {
      setError("Enter a project name first");
      return;
    }
    if (!file) {
      setError("Choose a file first");
      return;
    }
    const fileError = validateFileForTab(file);
    if (fileError) {
      setError(fileError);
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      const mb = Math.round(file.size / (1024 * 1024));
      setError(`File is ${mb} MB — uploads are capped at 100 MB.`);
      return;
    }
    setSubmitting(true);
    // Warm the JobDetailPage chunk in parallel with the upload round-trip
    // so the route is parsed by the time we navigate.
    void import("@/routes/JobDetailPage");
    try {
      const { job_id, job } = await uploadFile(tab, file, trimmedName);
      navigate(`/jobs/${job_id}`, { state: { job, fromUpload: true } });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-6 border-b border-uipath-line">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => {
              setTab(t.key);
              setFile(null);
              setError(null);
            }}
            className={`px-4 py-2 text-sm font-medium -mb-px border-b-2 transition ${
              tab === t.key
                ? "border-uipath-orange text-uipath-orange"
                : "border-transparent text-uipath-muted hover:text-uipath-slate"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <p className="text-sm text-uipath-muted mb-4">{activeTab.hint}</p>

      <form onSubmit={onSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor="project-name"
            className="block text-xs font-semibold uppercase tracking-wider text-uipath-ink"
          >
            Project Name <span className="text-uipath-orange">*</span>
          </label>
          <input
            id="project-name"
            type="text"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="e.g. Invoice Processing"
            maxLength={120}
            required
            className="w-full rounded-md border border-uipath-line bg-white px-3 py-2 text-sm text-uipath-ink placeholder:text-uipath-muted focus:outline-none focus:ring-2 focus:ring-uipath-orange/50 focus:border-uipath-orange transition"
          />
          <p className="text-[11px] text-uipath-muted">
            Used as the project name across every generated document (ADD,
            ASDD, Test Cases) and the UiPath Studio project folder.
          </p>
        </div>

        <label className="flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-uipath-line bg-uipath-cloud px-6 py-6 cursor-pointer hover:border-uipath-orange transition">
          <span className="text-sm font-medium text-uipath-slate">
            {file ? file.name : "Click to choose a file"}
          </span>
          <span className="text-xs text-uipath-muted">
            {activeTab.accept ?? ""}
          </span>
          <input
            type="file"
            accept={activeTab.accept}
            className="hidden"
            onChange={(e) => {
              const selected = e.target.files?.[0] ?? null;
              setFile(selected);
              setError(selected ? validateFileForTab(selected) : null);
            }}
          />
        </label>

        {error && (
          <div className="rounded-md border border-uipath-danger/30 bg-uipath-danger/5 px-3 py-2 text-sm text-uipath-danger">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-3">
          <button
            type="submit"
            className="btn-primary"
            disabled={!canSubmit}
          >
            {submitting ? "Uploading…" : "Start ADD Generation"}
          </button>
        </div>
      </form>
    </div>
  );
}
