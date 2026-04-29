import { useEffect, useRef, useState } from "react";

type Props = {
  open: boolean;
  title: string;
  blob: Blob | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
};

export function DocxPreviewModal({
  open,
  title,
  blob,
  loading,
  error,
  onClose,
}: Props) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const styleRef = useRef<HTMLDivElement | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose, open]);

  useEffect(() => {
    if (!open || loading || error || !blob || !bodyRef.current) return;

    let cancelled = false;
    const body = bodyRef.current;
    const styles = styleRef.current ?? undefined;
    body.innerHTML = "";
    if (styles) styles.innerHTML = "";
    setRenderError(null);
    setRendering(true);

    import("docx-preview")
      .then(({ renderAsync }) => {
        if (cancelled) return null;
        return renderAsync(blob, body, styles, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          breakPages: true,
          // Browser-only DOCX preview cannot reliably recalculate Word
          // header/footer fields such as page numbers and section refs.
          // Keep exported DOCX unchanged, but avoid misleading preview values.
          renderHeaders: false,
          renderFooters: false,
          renderFootnotes: true,
          renderEndnotes: true,
          useBase64URL: true,
          className: "docx-preview-document",
        });
      })
      .catch((err) => {
        if (!cancelled) setRenderError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setRendering(false);
      });

    return () => {
      cancelled = true;
      body.innerHTML = "";
      if (styles) styles.innerHTML = "";
    };
  }, [blob, error, loading, open]);

  if (!open) return null;

  const message = error ?? renderError;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="docx-preview-title"
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 px-3 py-4 sm:px-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex h-[min(92vh,980px)] w-[min(1180px,96vw)] flex-col overflow-hidden rounded-lg border border-line2 bg-surface text-uipath-ink shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line2 bg-uipath-ink px-4 py-3 text-white sm:px-5">
          <div className="min-w-0">
            <h2
              id="docx-preview-title"
              className="truncate text-sm font-semibold uppercase tracking-[0.16em] text-white/90"
              title={title}
            >
              Word Preview
            </h2>
            <div className="mt-1 truncate text-xs text-white/60" title={title}>
              {title}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-md border border-white/20 bg-white/10 text-lg leading-none text-white transition hover:border-uipath-orange hover:text-uipath-orange"
              aria-label="Close preview"
            >
              ×
            </button>
          </div>
        </div>

        <div className="relative min-h-0 flex-1 overflow-auto bg-uipath-cloud/80">
          <div ref={styleRef} className="hidden" />
          {(loading || rendering) && (
            <div className="absolute inset-x-0 top-0 z-10 border-b border-uipath-orange/20 bg-surface/95 px-4 py-2 text-xs font-semibold text-uipath-muted shadow-sm">
              {loading ? "Generating Word preview..." : "Rendering Word preview..."}
            </div>
          )}
          {message ? (
            <div className="m-5 rounded-md border border-uipath-danger/30 bg-uipath-danger/5 px-4 py-3 text-sm text-uipath-danger">
              {message}
            </div>
          ) : (
            <div ref={bodyRef} className="docx-preview-frame min-h-full px-3 py-5 sm:px-6" />
          )}
        </div>
      </div>
    </div>
  );
}
