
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

// Single-section CodeMirror editor with a live preview alongside it.
// 50/50 fixed split — drops the TOC + drag-handle of the whole-doc
// editor since a single section doesn't need them. Shares the CodeMirror
// theme + Streamdown preview setup used by the full-document editor so edit
// behavior feels identical in both modes.

const loadCodeMirror = () => import("@uiw/react-codemirror");
const CodeMirror: any = lazy(loadCodeMirror);

const loadStreamdown = () =>
  import("streamdown").then((m) => ({ default: m.Streamdown as any }));
const Streamdown: any = lazy(loadStreamdown);
const markdownPreviewComponents = {
  img: JobImage as any,
  pre: MermaidPre as any,
  code: MermaidCode as any,
  a: ReviewPlaceholderLink as any,
};

export function preloadSectionEditorAssets() {
  void loadCodeMirror();
  void loadStreamdown();
}

// Pass `image://` URLs through unchanged so the JobImage component
// override does its own per-image resolution. Without our urlTransform,
// Streamdown's default sanitizer would blank the URL before it reaches
// the component.
function previewUrlTransform(url: string): string {
  return url;
}

type Props = {
  value: string;
  onChange: (next: string) => void;
  height?: number;
};

export function SectionEditor({ value, onChange, height = 360 }: Props) {
  const [isDark, setIsDark] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const update = () => setIsDark(root.classList.contains("dark"));
    update();
    const obs = new MutationObserver(update);
    obs.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  // Debounced preview mirror so Streamdown doesn't re-parse on every
  // keystroke for long sections (keystroke tables with images can be 10k+
  // chars).
  const [previewValue, setPreviewValue] = useState(value);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setPreviewValue(value), 200);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [value]);

  // Async resolver: swaps image://{job}/{file} → blob: URLs fetched from
  // the bucket SDK. Sync version was a no-op and relied on a /api/ fallback
  // that doesn't exist in this browser-only app, so images rendered as
  // broken icons. useMemo + useState keeps the resolved string stable across
  // re-renders and only re-fetches when the raw markdown changes.
  const [resolvedPreview, setResolvedPreview] = useState(previewValue);
  useEffect(() => {
    let cancelled = false;
    if (!previewValue.includes('image://')) {
      setResolvedPreview(previewValue);
      return;
    }
    resolveImageUrlsInMarkdownAsync(previewValue).then((resolved) => {
      if (!cancelled) setResolvedPreview(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [previewValue]);

  // Bidirectional synced scroll between the editor and preview panes.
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

  const extensions = useMemo(
    () => [
      markdown(),
      lineNumbers(),
      EditorView.lineWrapping,
      EditorState.readOnly.of(false),
    ],
    [],
  );

  return (
    <div
      className="flex w-full border border-uipath-line rounded-md overflow-hidden bg-uipath-canvas"
      style={{ height }}
    >
      <div className="w-1/2 min-w-0">
        <Suspense fallback={<div className="h-full bg-uipath-cloud/40" />}>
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
            className="md-unified-cm text-sm"
          />
        </Suspense>
      </div>
      <div className="w-px bg-uipath-line shrink-0" aria-hidden />
      <div
        ref={previewScrollerRef}
        onScroll={syncFromPreview}
        className="w-1/2 min-w-0 overflow-y-auto bg-surface px-6 py-4 prose prose-sm dark:prose-invert max-w-none streamdown-live"
      >
        <Suspense fallback={<div className="h-full rounded bg-uipath-cloud/40" />}>
          <Streamdown
            parseIncompleteMarkdown
            urlTransform={previewUrlTransform}
            components={markdownPreviewComponents}
          >
            {rewriteImageUrlsForRender(prepareMarkdownForPreview(resolvedPreview))}
          </Streamdown>
        </Suspense>
      </div>
    </div>
  );
}
