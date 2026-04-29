
import { useEffect, useRef, useState } from "react";
import { lazy, Suspense } from "react";
import { getAsset } from "@uipath/uipath-typescript";
import {
  openStageInStudio,
  rewriteImageUrlsForRender,
  sendStageToAutopilot,
  type StageDetail,
} from "@/lib/api";
import { MermaidPre, MermaidCode } from "./MermaidCode";
import { StudioLaunchModal, type Phase } from "./StudioLaunchModal";
import { JobImage } from "./JobImage";
import { StageRunStats } from "./StageRunStats";
import "streamdown/styles.css";

const studioLogoSrc = getAsset("/uipath-studio-pro-white.png");

// Autopilot paste flow is much shorter than the Studio launch — the
// UIA lookup + clipboard + SendKeys is typically well under 2 seconds,
// so the stepper has three tight phases instead of four.
const AUTOPILOT_PHASES: Phase[] = [
  { label: "Finding Autopilot input", ms: 500 },
  { label: "Pasting briefing", ms: 400 },
  { label: "Submitting to Autopilot", ms: 600 },
];
const AUTOPILOT_TITLES = {
  launching: "Sending briefing to Autopilot…",
  success: "Briefing sent to Autopilot",
  error: "Could not send to Autopilot",
  subtitleLaunching: "Focusing the Autopilot panel in Studio",
  subtitleSuccess: "Watch the Studio panel for the reply",
};

// Client-only — Streamdown touches `window`.
const Streamdown: any = lazy(() => import("streamdown").then((m) => ({ default: m.Streamdown as any })));

// =======================================================================
//  StudioHandoffView — static "code gen lives in UiPath Studio" panel.
//
//  Renders on the code_gen stage at every status. The stage handler
//  short-circuits the LLM path and writes the handoff markdown
//  (steps + Autopilot briefing) to `content_md`. This component renders
//  that markdown and exposes one primary action: "Open in UiPath
//  Studio", which scaffolds or re-opens
//  `~/Documents/UiPath/<process_name>` via the existing
//  /open-in-studio route.
// =======================================================================

type Props = {
  stage: StageDetail;
  readOnly?: boolean;
};

type StudioResult = {
  status: "ok" | "error" | "missing_cli";
  hint: string;
  project_dir?: string;
};

export function StudioHandoffView({ stage }: Props) {
  const cj = (stage.output?.content_json ?? {}) as Record<string, unknown>;
  const rawMd = String(stage.output?.content_md ?? "").trim();
  const processName = String(
    cj.process_name ?? extractProjectNameFromMarkdown(rawMd) ?? "UiPathProject",
  );
  const md = studioHandoffMarkdown(rawMd, cj, processName);

  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<StudioResult | null>(null);
  // Banner visibility is driven separately from `busy` so the banner
  // can stay open on success (to show all checks) or on error (to show
  // Retry) after the POST has already resolved. Dismissed manually.
  const [modalOpen, setModalOpen] = useState(false);

  // Parallel state for the Send-to-Autopilot flow. Uses the same
  // banner component with a different phase list + copy. Disabled
  // until the Studio launch has succeeded at least once — trying to
  // UIA-type into Studio before it's even visible would never work.
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoResult, setAutoResult] = useState<StudioResult | null>(null);
  const [autoOpen, setAutoOpen] = useState(false);

  const bodyRef = useRef<HTMLDivElement>(null);

  // Inject a "Copy" button into every <pre><code> block in the body.
  // Uses a MutationObserver because React's `dangerouslySetInnerHTML`
  // re-sets innerHTML on every parent re-render (e.g. when the user
  // clicks the Open-in-Studio button and `setBusy` fires a re-render)
  // — a plain useEffect wipes the injected buttons on every state
  // change. The observer also handles the Streamdown path where
  // blocks may mount asynchronously.
  useEffect(() => {
    const root = bodyRef.current;
    if (!root) return;
    const applied = new WeakSet<HTMLPreElement>();

    function attach(pre: HTMLPreElement) {
      if (applied.has(pre)) return;
      applied.add(pre);
      // Force wrap + light theme with `!important` so the typography
      // plugin's `.prose pre` defaults (dark bg, overflow-x: auto) lose.
      pre.style.setProperty("position", "relative", "important");
      pre.style.setProperty("white-space", "pre-wrap", "important");
      pre.style.setProperty("word-break", "break-word", "important");
      pre.style.setProperty("overflow-wrap", "anywhere", "important");
      pre.style.setProperty("overflow-x", "hidden", "important");
      pre.style.setProperty("max-width", "100%", "important");
      pre.style.setProperty("padding-right", "4rem", "important");
      // Distinct block tint — uses CSS theme variables so the block
      // automatically adapts to light/dark mode without JS re-processing.
      pre.style.setProperty("background-color", "rgb(var(--canvas))", "important");
      pre.style.setProperty("color", "rgb(var(--body))", "important");
      pre.style.setProperty("border", "1px solid rgb(var(--line2))", "important");
      pre.style.setProperty("border-radius", "0.5rem", "important");
      pre.style.setProperty(
        "box-shadow",
        "inset 0 1px 2px rgba(0, 0, 0, 0.06)",
        "important",
      );
      const code = pre.querySelector("code");
      if (code) {
        const c = code as HTMLElement;
        c.style.setProperty("white-space", "pre-wrap", "important");
        c.style.setProperty("word-break", "break-word", "important");
        c.style.setProperty("overflow-wrap", "anywhere", "important");
        c.style.setProperty("max-width", "100%", "important");
        c.style.setProperty("display", "block", "important");
        c.style.setProperty("background-color", "transparent", "important");
        c.style.setProperty("color", "rgb(var(--body))", "important");
      }
      // Icon-only button — uses inline SVG so there's no external-font
      // or icon-library dependency. Idle → clipboard icon, success →
      // checkmark, failure → cross. All SVGs stroke via `currentColor`
      // so the status-colour changes animate through the icon too.
      const ICON_COPY =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
      const ICON_CHECK =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
      const ICON_FAIL =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

      const btn = document.createElement("button");
      btn.type = "button";
      btn.title = "Copy to clipboard";
      btn.setAttribute("aria-label", "Copy to clipboard");
      btn.innerHTML = ICON_COPY;
      const baseStyles: Record<string, string> = {
        position: "absolute",
        top: "8px",
        right: "8px",
        "z-index": "10",
        width: "28px",
        height: "28px",
        display: "inline-flex",
        "align-items": "center",
        "justify-content": "center",
        padding: "0",
        color: "rgb(var(--body-soft))",
        "background-color": "rgb(var(--surface))",
        border: "1px solid rgb(var(--line2))",
        "border-radius": "6px",
        "box-shadow": "0 2px 8px rgba(0, 0, 0, 0.15)",
        cursor: "pointer",
        transition: "color 150ms, border-color 150ms, transform 150ms",
      };
      Object.entries(baseStyles).forEach(([k, v]) =>
        btn.style.setProperty(k, v, "important"),
      );
      btn.addEventListener("mouseenter", () => {
        btn.style.setProperty("color", "#FA4616", "important");
        btn.style.setProperty("border-color", "#FA4616", "important");
        btn.style.setProperty("transform", "scale(1.05)", "important");
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.setProperty("color", "rgb(var(--body-soft))", "important");
        btn.style.setProperty("border-color", "rgb(var(--line2))", "important");
        btn.style.setProperty("transform", "scale(1)", "important");
      });
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        const codeEl = pre.querySelector("code");
        const text = (codeEl?.textContent ?? pre.textContent ?? "").trimEnd();
        try {
          await navigator.clipboard.writeText(text);
          btn.innerHTML = ICON_CHECK;
          btn.title = "Copied!";
          btn.style.setProperty("color", "#31D263", "important");
          btn.style.setProperty("border-color", "#31D263", "important");
          setTimeout(() => {
            btn.innerHTML = ICON_COPY;
            btn.title = "Copy to clipboard";
            btn.style.setProperty("color", "rgb(var(--body-soft))", "important");
            btn.style.setProperty("border-color", "rgb(var(--line2))", "important");
          }, 1400);
        } catch {
          btn.innerHTML = ICON_FAIL;
          btn.title = "Copy failed — clipboard access denied";
          btn.style.setProperty("color", "#F5222D", "important");
          btn.style.setProperty("border-color", "#F5222D", "important");
          setTimeout(() => {
            btn.innerHTML = ICON_COPY;
            btn.title = "Copy to clipboard";
            btn.style.setProperty("color", "rgb(var(--body-soft))", "important");
            btn.style.setProperty("border-color", "rgb(var(--line2))", "important");
          }, 1400);
        }
      });
      pre.appendChild(btn);
    }

    function scan() {
      root!
        .querySelectorAll<HTMLPreElement>("pre")
        .forEach((pre) => attach(pre));
    }

    // Initial pass.
    scan();
    // Re-scan on ANY DOM change inside the body. Covers:
    //   - React re-setting innerHTML on each parent re-render
    //   - Streamdown async mounts for markdown blocks
    //   - Streaming content appending new <pre> elements
    const observer = new MutationObserver(() => scan());
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  async function handleOpen() {
    setBusy(true);
    setResult(null);
    setModalOpen(true);
    try {
      const res = await openStageInStudio(stage.id);
      setResult({
        status: res.status,
        hint: res.hint,
        project_dir: res.project_dir,
      });
    } catch (e) {
      setResult({
        status: "error",
        hint: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  }

  function handleModalClose() {
    setModalOpen(false);
    // Keep the inline result banner visible on the panel after the
    // modal closes so errors (and the success confirmation) remain
    // legible once the user scrolls through the briefing.
  }

  function handleModalRetry() {
    // Same path as the primary button — reset state and re-invoke.
    handleOpen();
  }

  async function handleSendAutopilot() {
    setAutoBusy(true);
    setAutoResult(null);
    setAutoOpen(true);
    try {
      const res = await sendStageToAutopilot(stage.id);
      // AutopilotResult doesn't carry a project_dir; the banner tolerates
      // an undefined project_dir so pass through as-is with the shape it
      // expects.
      setAutoResult({
        status: res.status === "ok" ? "ok" : "error",
        hint: res.hint,
      });
    } catch (e) {
      setAutoResult({
        status: "error",
        hint: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setAutoBusy(false);
    }
  }

  function handleAutoClose() {
    setAutoOpen(false);
  }

  function handleAutoRetry() {
    handleSendAutopilot();
  }

  // Send-to-Autopilot is only meaningful after Studio has been
  // successfully launched for this project in the current session.
  const studioReady = result?.status === "ok";

  return (
    <section className="rounded-2xl border border-uipath-line bg-white/90 backdrop-blur shadow-card overflow-hidden">
      {/* Header row — process name + primary action */}
      <div className="flex items-center justify-between gap-3 border-b border-uipath-line bg-gradient-to-r from-uipath-orangeSoft/40 to-transparent px-5 py-3 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <span className="h-2.5 w-2.5 rounded-full bg-uipath-orange" />
          <span className="text-[11px] font-bold uppercase tracking-wider text-uipath-ink">
            Studio Handoff
          </span>
          <span className="text-xs text-uipath-muted truncate">
            Project: <code className="font-mono text-uipath-ink">{processName}</code>
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm font-bold uppercase tracking-wider text-uipath-ink">
            Generate Code Using
          </span>
          <button
            type="button"
            onClick={handleOpen}
            disabled={busy}
            title="Open in UiPath Studio"
            aria-label="Open in UiPath Studio"
            className="inline-flex items-center gap-2 rounded-md bg-uipath-orange p-3 shadow-sm transition-all duration-200 ease-out hover:bg-uipath-orangeDark hover:scale-105 hover:shadow-lg active:scale-100 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100 animate-cta-glow"
          >
          {busy ? (
            <span className="text-xs font-bold uppercase tracking-wider text-white">
              Opening…
            </span>
          ) : (
            <img
              src={studioLogoSrc}
              alt="Open in UiPath Studio Pro"
              className="h-5 w-auto"
            />
          )}
          </button>
          {/* Secondary action — only meaningful once Studio is open
              with the project loaded. Pastes the briefing straight
              into Studio's Autopilot panel via Windows UI Automation
              and presses Enter. */}
          <button
            type="button"
            onClick={handleSendAutopilot}
            disabled={!studioReady || autoBusy}
            title={
              studioReady
                ? "Paste the briefing into Studio's Autopilot and submit"
                : "Open in UiPath Studio first"
            }
            aria-label="Send to Autopilot"
            className="inline-flex items-center gap-2 rounded-md border border-uipath-orange bg-white px-3 py-2 text-xs font-bold uppercase tracking-wider text-uipath-orange shadow-sm transition-all duration-200 ease-out hover:bg-uipath-orange hover:text-white hover:scale-105 hover:shadow-md active:scale-100 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100 disabled:hover:bg-white disabled:hover:text-uipath-orange"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
            {autoBusy ? "Sending…" : "Send to Autopilot"}
          </button>
        </div>
      </div>

      {/* Launch progress — inline banner for the Open-in-Studio flow. */}
      <StudioLaunchModal
        open={modalOpen}
        result={result}
        onClose={handleModalClose}
        onRetry={handleModalRetry}
      />

      {/* Autopilot progress — same banner component, re-parameterized
          with the 3-phase Autopilot flow copy. Stacks below the launch
          banner when both are visible (the launch one stays visible
          after success until the user dismisses it). */}
      <StudioLaunchModal
        open={autoOpen}
        result={autoResult}
        onClose={handleAutoClose}
        onRetry={handleAutoRetry}
        phases={AUTOPILOT_PHASES}
        titles={AUTOPILOT_TITLES}
      />

      {/* Result banner */}
      {result && (
        <div
          className={`px-5 py-2.5 text-xs border-b border-uipath-line ${
            result.status === "ok"
              ? "bg-uipath-success/5 text-uipath-success"
              : result.status === "missing_cli"
                ? "bg-uipath-orangeSoft/40 text-uipath-ink"
                : "bg-uipath-danger/5 text-uipath-danger"
          }`}
        >
          <div className="font-semibold">{result.hint}</div>
          {result.project_dir && (
            <div className="mt-1 font-mono text-[11px] opacity-80">
              {result.project_dir}
            </div>
          )}
        </div>
      )}

      <StageRunStats stage={stage} className="px-5 pt-3" />

      {/* Static markdown body */}
      <div
        ref={bodyRef}
        className="px-5 py-5 text-sm leading-relaxed text-uipath-slate prose prose-sm max-w-none"
        data-color-mode="light"
      >
        {md ? (
          <Streamdown
            components={{
              img: JobImage as any,
              pre: MermaidPre as any,
              code: MermaidCode as any,
            }}
          >
            {rewriteImageUrlsForRender(md)}
          </Streamdown>
        ) : (
          <p className="italic text-uipath-muted">
            Handoff content will appear here once the stage completes.
          </p>
        )}
      </div>
    </section>
  );
}

function studioHandoffMarkdown(
  rawMd: string,
  contentJson: Record<string, unknown>,
  processName: string,
): string {
  const instructions = typeof contentJson.instructions === "string"
    ? contentJson.instructions.trim()
    : "";
  const prompt = typeof contentJson.prompt === "string"
    ? contentJson.prompt.trim()
    : "";
  if (instructions || prompt) {
    return [
      `# Studio Handoff — ${processName}`,
      "",
      "## Instructions",
      "",
      instructions || "Follow the Studio handoff steps for this project.",
      "",
      "## Prompt",
      "",
      "```text",
      prompt || "Use ADD.docx and ASDD.docx as the source of truth to scaffold the UiPath project.",
      "```",
      "",
    ].join("\n");
  }

  if (isLegacyAddHeavyBriefing(rawMd)) {
    return buildLegacyStudioPromptOnlyMarkdown(processName);
  }

  return rawMd;
}

function isLegacyAddHeavyBriefing(md: string): boolean {
  return (
    /##\s+\d+\.\s+Agent Design Document \(key sections\)/i.test(md) ||
    /##\s+\d+\.\s+Agentic Solution Design Document \(key sections\)/i.test(md)
  );
}

function extractProjectNameFromMarkdown(md: string): string | null {
  const match = /^#\s+(?:Build Automation Briefing|Studio Handoff)\s+[—-]\s+(.+?)\s*$/m.exec(md);
  return match?.[1]?.trim() || null;
}

function buildLegacyStudioPromptOnlyMarkdown(processName: string): string {
  const projectId = processName.replace(/[^\w\-]+/g, "") || "UiPathProject";
  const instructions = [
    "1. Export or open the Studio handoff bundle for this project.",
    "2. Keep ADD.docx, ASDD.docx, TestCases.xlsx, briefing.md, and project.json together in the same project folder.",
    "3. Open UiPath Studio and create a Blank Process or open the generated project folder.",
    "4. Open Autopilot in Studio and paste only the prompt below.",
    "5. After Autopilot scaffolds the project, compare the generated workflows, assets, queues, and config against ASDD.docx before running.",
  ].join("\n");
  const prompt = [
    `You are UiPath Studio Autopilot. Build the automation project for "${processName}".`,
    "",
    "Use ADD.docx, ASDD.docx, and TestCases.xlsx from the project folder as the source of truth.",
    `Create or update the UiPath project named "${projectId}".`,
    "Follow ASDD.docx for the implementation architecture and use ADD.docx only to validate business behavior.",
    "Do not invent applications, credentials, queues, schemas, assets, or human steps not present in the documents.",
    "Return a concise implementation summary listing created/updated files, open gaps, and first debug run steps.",
  ].join("\n");

  return [
    `# Studio Handoff — ${processName}`,
    "",
    "## Instructions",
    "",
    instructions,
    "",
    "## Prompt",
    "",
    "```text",
    prompt,
    "```",
    "",
  ].join("\n");
}
