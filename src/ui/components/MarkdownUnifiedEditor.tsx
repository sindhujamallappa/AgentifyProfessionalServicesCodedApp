
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lazy, Suspense } from "react";
import { EditorView, lineNumbers } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { oneDark } from "@codemirror/theme-one-dark";
import "streamdown/styles.css";
import { resolveImageUrlsInMarkdownAsync, rewriteImageUrlsForRender } from "@/lib/api";
import { prepareMarkdownForPreview } from "@/lib/markdownPreview";
import { MermaidCode, MermaidPre } from "./MermaidCode";
import { JobImage } from "./JobImage";
import { ReviewPlaceholderLink } from "./ReviewPlaceholderLink";

const CodeMirror: any = lazy(() => import("@uiw/react-codemirror"));

const Streamdown: any = lazy(() => import("streamdown").then((m) => ({ default: m.Streamdown as any })));
const markdownPreviewComponents = {
  img: JobImage as any,
  pre: MermaidPre as any,
  code: MermaidCode as any,
  a: ReviewPlaceholderLink as any,
};

type Props = {
  value: string;
  onChange: (next: string) => void;
  readOnly?: boolean;
  height?: number;
  tocItems?: { label: string; key: string }[];
};

// Pass `image://` URLs through unchanged so the JobImage component
// override resolves them per-image. Streamdown's default urlTransform
// would otherwise blank the URL before our component sees it.
function previewUrlTransform(url: string): string {
  if (url.startsWith("image://")) return url;
  if (url.startsWith("/api/")) return ""; // dead reference-app endpoint
  return url;
}

export function MarkdownUnifiedEditor({
  value,
  onChange,
  readOnly = false,
  height = 720,
  tocItems = [],
}: Props) {
  // Preview mirror of the editor value, debounced so re-rendering Streamdown
  // on every keystroke doesn't feel janky for a 50k-char doc.
  const [previewValue, setPreviewValue] = useState(value);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setPreviewValue(value), 200);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [value]);

  const [resolvedPreview, setResolvedPreview] = useState(previewValue);
  useEffect(() => {
    resolveImageUrlsInMarkdownAsync(previewValue).then(setResolvedPreview);
  }, [previewValue]);

  // Dark-mode detection — watches the <html> element for a `dark` class
  // toggle so the CodeMirror theme swaps in sync with the app's theme.
  const [isDark, setIsDark] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const update = () => setIsDark(root.classList.contains("dark"));
    update();
    const obs = new MutationObserver(update);
    obs.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  // Draggable divider. splitPct is the % width of the editor pane; preview
  // takes the rest. Clamp to [20, 80] so neither pane collapses.
  const [splitPct, setSplitPct] = useState(50);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const onDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const paneRect = paneRef.current?.getBoundingClientRect();
    if (!paneRect) return;
    const onMove = (ev: MouseEvent) => {
      const x = ev.clientX - paneRect.left;
      const pct = (x / paneRect.width) * 100;
      setSplitPct(Math.max(20, Math.min(80, pct)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, []);

  // Bidirectional synced scroll — whichever pane the user scrolls, the
  // other follows in the same ratio. `syncLockUntilRef` suppresses the
  // opposite handler for a short window after a programmatic scroll so
  // we don't feedback-loop ourselves into a jitter.
  const editorScrollerRef = useRef<HTMLElement | null>(null);
  const previewScrollerRef = useRef<HTMLDivElement | null>(null);
  const syncLockUntilRef = useRef(0);

  const syncFromEditor = useCallback(() => {
    if (performance.now() < syncLockUntilRef.current) return;
    const ed = editorScrollerRef.current;
    const pv = previewScrollerRef.current;
    if (!ed || !pv) return;
    const edMax = ed.scrollHeight - ed.clientHeight;
    if (edMax <= 0) return;
    const ratio = ed.scrollTop / edMax;
    const pvMax = pv.scrollHeight - pv.clientHeight;
    syncLockUntilRef.current = performance.now() + 80;
    pv.scrollTop = ratio * pvMax;
  }, []);

  const syncFromPreview = useCallback(() => {
    if (performance.now() < syncLockUntilRef.current) return;
    const ed = editorScrollerRef.current;
    const pv = previewScrollerRef.current;
    if (!ed || !pv) return;
    const pvMax = pv.scrollHeight - pv.clientHeight;
    if (pvMax <= 0) return;
    const ratio = pv.scrollTop / pvMax;
    const edMax = ed.scrollHeight - ed.clientHeight;
    syncLockUntilRef.current = performance.now() + 80;
    ed.scrollTop = ratio * edMax;
  }, []);

  // CodeMirror owns its scroller; wire the listener once the view exists.
  const handleCreateEditor = useCallback(
    (view: EditorView) => {
      const scroller = view.scrollDOM;
      editorScrollerRef.current = scroller;
      scroller.addEventListener("scroll", syncFromEditor, { passive: true });
    },
    [syncFromEditor],
  );
  useEffect(() => {
    return () => {
      const el = editorScrollerRef.current;
      if (el) el.removeEventListener("scroll", syncFromEditor);
    };
  }, [syncFromEditor]);

  // TOC jump-to: scroll both panes to the matching section. Works by
  // finding the marker offset in the raw text (line number × line height).
  const onTocClick = useCallback(
    (key: string) => {
      const scroller = editorScrollerRef.current;
      if (!scroller) return;
      const marker = `<!-- section:${key} -->`;
      const idx = value.indexOf(marker);
      if (idx < 0) return;
      const before = value.slice(0, idx);
      const lineNumber = before.split("\n").length;
      const approxLineHeight = 22;
      scroller.scrollTop = Math.max(0, (lineNumber - 2) * approxLineHeight);
      syncFromEditor();
    },
    [value, syncFromEditor],
  );

  const extensions = useMemo(
    () => [
      markdown(),
      lineNumbers(),
      EditorView.lineWrapping,
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
    ],
    [readOnly],
  );

  return (
    <div className="flex w-full border border-uipath-line rounded-md overflow-hidden bg-uipath-canvas">
      {tocItems.length > 0 && (
        <aside
          className="shrink-0 border-r border-uipath-line bg-uipath-cloud/40 overflow-y-auto text-xs"
          style={{ width: 200, height }}
        >
          <div className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-uipath-muted border-b border-uipath-line sticky top-0 bg-uipath-cloud/70 backdrop-blur">
            Sections
          </div>
          <ul className="py-1">
            {tocItems.map((it) => (
              <li key={it.key}>
                <button
                  type="button"
                  onClick={() => onTocClick(it.key)}
                  className="w-full text-left px-3 py-1.5 hover:bg-uipath-orangeSoft/40 text-uipath-slate hover:text-uipath-ink truncate"
                  title={it.label}
                >
                  {it.label}
                </button>
              </li>
            ))}
          </ul>
        </aside>
      )}

      <div ref={paneRef} className="flex flex-1 min-w-0" style={{ height }}>
        <div className="min-w-0" style={{ width: `${splitPct}%` }}>
          <CodeMirror
            value={value}
            height={`${height}px`}
            theme={isDark ? oneDark : "light"}
            extensions={extensions}
            basicSetup={{
              lineNumbers: false,
              foldGutter: true,
              highlightActiveLine: true,
              autocompletion: false,
              searchKeymap: true,
            }}
            onChange={onChange}
            onCreateEditor={handleCreateEditor}
            readOnly={readOnly}
            className="md-unified-cm text-sm"
          />
        </div>

        <div
          onMouseDown={onDragStart}
          className="w-1.5 cursor-col-resize bg-uipath-line hover:bg-uipath-orange/60 transition-colors shrink-0"
          role="separator"
          aria-orientation="vertical"
        />

        <div
          ref={previewScrollerRef}
          onScroll={syncFromPreview}
          className="min-w-0 overflow-y-auto bg-surface px-6 py-4 prose prose-sm dark:prose-invert max-w-none streamdown-live"
          style={{ width: `${100 - splitPct}%`, height }}
        >
          <Streamdown
            parseIncompleteMarkdown
            urlTransform={previewUrlTransform}
            components={markdownPreviewComponents}
          >
            {rewriteImageUrlsForRender(prepareMarkdownForPreview(resolvedPreview))}
          </Streamdown>
        </div>
      </div>
    </div>
  );
}
