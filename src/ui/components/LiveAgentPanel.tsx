
import { useEffect, useRef, useState } from "react";
import { lazy, Suspense } from "react";
import { subscribeJobEvents, type AgentEvent } from "@/lib/sse";
import { rewriteImageUrlsForRender } from "@/lib/api";
import "streamdown/styles.css";
import { MermaidCode, MermaidPre } from "./MermaidCode";
import { JobImage } from "./JobImage";

// Streamdown is client-only — dynamic import keeps it out of the SSR bundle.
const Streamdown: any = lazy(() => import("streamdown").then((m) => ({ default: m.Streamdown as any })));

type Props = {
  jobId: string;
  onTerminal?: (type: "completed" | "failed", event: AgentEvent) => void;
};

type TimelineItem = {
  seq: number;
  type: string;
  label: string;
  detail?: string;
  tone: "info" | "tool" | "progress" | "success" | "error";
};

function humanizeTool(tool: string) {
  return tool.replace(/_/g, " ");
}

const SECTION_LABELS: Record<string, string> = {
  document_version_history: "Document Version History",
  signoff: "Process / Agentic Design Document Sign-Off",
  purpose: "Purpose of the Document",
  key_roles_contacts: "Key Roles & Contacts",
  objectives: "Objectives",
  prerequisites: "Minimum Prerequisites for Automation",
  process_overview_business_case: "Process Overview and Business Case",
  applications_used: "Applications Used in the Process",
  as_is_process_map: "As-Is Process Map",
  keystrokes_as_is: "Keystrokes Steps (AS-IS)",
  process_overview_to_be: "Process Overview (TO-BE)",
  to_be_functional_map: "To-Be Functional Process Map",
  functional_requirements: "Functional Requirements",
  non_functional_requirements: "Non-Functional Requirements",
  solution_io_integration: "Solution Input/Output Integration & Contexts",
  ixp_taxonomy: "IxP Taxonomy",
  out_of_scope: "Out of Scope for Automation",
  known_business_exceptions: "Known Business Exceptions",
  known_technical_exceptions: "Known Application / Technical Exceptions",
  unknown_exceptions: "Unknown Exceptions",
  uat_scope: "UAT Scope",
  uat_success_matrix: "UAT Success Matrix",
  continuous_improvement: "Continuous Improvement & Prompt Maintenance",
  reporting_requirements: "Reporting Requirements",
  risk_mitigation: "Risk Mitigation & Change Management Considerations",
  abbreviations: "Abbreviations",
};

/**
 * Claude streams a single JSON object where each key is an ADD section name
 * and each value is a markdown string. The raw token stream looks like:
 *
 *     ```json
 *     {
 *       "document_version_history": "| Version |...",
 *       "signoff": "**Process Owner** ...
 *
 * This helper converts that live stream into readable markdown for the
 * preview pane — complete pairs become `## Label\n\n<markdown>` chunks, and
 * the currently-streaming pair is shown as a heading + partial value so the
 * user sees words actually landing instead of raw JSON escapes.
 */
function cleanStreamingJson(raw: string): string {
  // Strip optional ```json fence opener
  let s = raw.replace(/^```(?:json)?\s*/i, "");

  // Pull out every key + value pair, complete or partial.
  // Complete: "key": "value",
  // Partial:  "key": "val-so-far  (no closing quote yet)
  const re =
    /"([a-z_]+)"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/gs;

  const chunks: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const key = m[1];
    if (!(key in SECTION_LABELS)) continue;
    const label = SECTION_LABELS[key];
    let value = m[2];
    // Decode common JSON escapes
    value = value
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "  ")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
    chunks.push(`## ${label}\n\n${value}`);
  }

  if (chunks.length === 0) {
    // Nothing parseable yet — show the raw buffer so the user sees activity.
    return raw;
  }

  return chunks.join("\n\n---\n\n");
}

export function LiveAgentPanel({ jobId, onTerminal }: Props) {
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [tokenBuffer, setTokenBuffer] = useState("");
  const [progress, setProgress] = useState<{ pct: number; label: string } | null>(
    null,
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const seenSeqs = useRef(new Set<number>());

  useEffect(() => {
    setItems([]);
    setTokenBuffer("");
    setProgress(null);
    seenSeqs.current.clear();

    const unsub = subscribeJobEvents(jobId, (ev) => {
      if (!ev || !ev.type || ev.type === "ping" || !ev.created_at) return;
      if (seenSeqs.current.has(ev.seq)) return;
      seenSeqs.current.add(ev.seq);

      if (ev.type === "agent.token") {
        const delta = String(ev.payload.delta ?? "");
        setTokenBuffer((buf) => buf + delta);
        return;
      }

      if (ev.type === "stage.progress") {
        const pct = Number(ev.payload.pct ?? 0);
        const label = String(ev.payload.label ?? "");
        setProgress({ pct, label });
      }

      const item = toTimelineItem(ev);
      if (item) {
        setItems((prev) => mergeTimelineItem(prev, item));
      }

      if (ev.type === "stage.completed" && onTerminal) {
        onTerminal("completed", ev);
      }
      if (ev.type === "stage.failed" && onTerminal) {
        onTerminal("failed", ev);
      }
    });

    return unsub;
  }, [jobId, onTerminal]);

  // Autoscroll to bottom on updates
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items, tokenBuffer]);

  return (
    <div className="card p-0 overflow-hidden flex flex-col">
      <div className="flex items-center justify-between border-b border-uipath-line bg-uipath-navy px-5 py-3">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-uipath-orange animate-pulse" />
          <h3 className="text-sm font-semibold uppercase tracking-wider text-white">
            Live Agent Activity
          </h3>
        </div>
        {progress && (
          <span className="text-xs text-white/70">{progress.label}</span>
        )}
      </div>

      {progress && (
        <div className="h-1 bg-uipath-line">
          <div
            className="h-full bg-uipath-orange transition-all duration-300"
            style={{ width: `${Math.max(0, Math.min(100, progress.pct))}%` }}
          />
        </div>
      )}

      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto bg-white px-5 py-4 text-sm min-h-[360px] max-h-[520px]"
      >
        {items.length === 0 && !tokenBuffer && (
          <p className="text-uipath-muted italic">
            Waiting for the agent to start…
          </p>
        )}

        <ol className="space-y-3">
          {items.map((item) => (
            <li key={item.seq} className="flex gap-3">
              <div
                className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                  item.tone === "success"
                    ? "bg-uipath-success"
                    : item.tone === "error"
                      ? "bg-uipath-danger"
                      : item.tone === "tool"
                        ? "bg-uipath-orange"
                        : item.tone === "progress"
                          ? "bg-uipath-navy"
                          : "bg-uipath-muted"
                }`}
              />
              <div className="flex-1">
                <div className="text-uipath-ink">{item.label}</div>
                {item.detail && (
                  <div className="text-xs text-uipath-muted mt-0.5 whitespace-pre-wrap">
                    {item.detail}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>

        {tokenBuffer && (
          <div className="mt-4 rounded-md border border-uipath-line bg-uipath-cloud p-4 text-sm leading-relaxed text-uipath-slate max-h-[420px] overflow-y-auto streamdown-live">
            <Streamdown
              parseIncompleteMarkdown
              components={{
                img: JobImage as any,
                pre: MermaidPre as any,
                code: MermaidCode as any,
              }}
            >
              {rewriteImageUrlsForRender(cleanStreamingJson(tokenBuffer))}
            </Streamdown>
            <span className="inline-block w-1.5 h-3.5 bg-uipath-orange ml-0.5 align-middle animate-pulse" />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Collapse consecutive timeline items so the agent panel shows one entry
 * per logical step instead of appending a new bullet for every emit:
 *   - a new `agent.thinking` replaces the previous thinking row in place
 *   - a `tool_result` promotes the previous `tool_call` row for the same
 *     tool (carrying over its seq so the React key stays stable)
 * Anything else appends normally.
 */
function mergeTimelineItem(
  prev: TimelineItem[],
  next: TimelineItem,
): TimelineItem[] {
  if (prev.length === 0) return [next];
  const last = prev[prev.length - 1];

  if (next.type === "agent.thinking" && last.type === "agent.thinking") {
    return [...prev.slice(0, -1), { ...next, seq: last.seq }];
  }

  if (
    next.type === "agent.tool_result" &&
    last.type === "agent.tool_call" &&
    extractToolName(last.label) === extractToolName(next.label)
  ) {
    return [
      ...prev.slice(0, -1),
      { ...next, seq: last.seq, label: next.label },
    ];
  }

  return [...prev, next];
}

function extractToolName(label: string): string {
  // "Tool call: ffmpeg extract audio" / "Tool result: ffmpeg extract audio"
  const idx = label.indexOf(":");
  return idx >= 0 ? label.slice(idx + 1).trim() : label;
}

function toTimelineItem(ev: AgentEvent): TimelineItem | null {
  switch (ev.type) {
    case "stage.started":
      return {
        seq: ev.seq,
        type: ev.type,
        label: `Stage started: ${String(ev.payload.kind ?? "")}`,
        tone: "info",
      };
    case "stage.completed":
      return {
        seq: ev.seq,
        type: ev.type,
        label: "Stage completed — ready for review",
        tone: "success",
      };
    case "stage.failed":
      return {
        seq: ev.seq,
        type: ev.type,
        label: "Stage failed",
        detail: String(ev.payload.error ?? ""),
        tone: "error",
      };
    case "stage.approved":
      return {
        seq: ev.seq,
        type: ev.type,
        label: "Stage approved",
        tone: "success",
      };
    case "stage.progress":
      return {
        seq: ev.seq,
        type: ev.type,
        label: `Progress: ${ev.payload.label ?? ""} (${ev.payload.pct ?? 0}%)`,
        tone: "progress",
      };
    case "agent.thinking":
      return {
        seq: ev.seq,
        type: ev.type,
        label: String(ev.payload.text ?? ""),
        tone: "info",
      };
    case "agent.tool_call":
      return {
        seq: ev.seq,
        type: ev.type,
        label: `Tool call: ${humanizeTool(String(ev.payload.tool ?? ""))}`,
        detail: ev.payload.args ? JSON.stringify(ev.payload.args) : undefined,
        tone: "tool",
      };
    case "agent.tool_result":
      return {
        seq: ev.seq,
        type: ev.type,
        label: `Tool result: ${humanizeTool(String(ev.payload.tool ?? ""))}`,
        detail: String(ev.payload.summary ?? ""),
        tone: "tool",
      };
    default:
      return null;
  }
}
