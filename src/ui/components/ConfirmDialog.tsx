import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// Custom-styled replacement for window.confirm used by the delete flow.
// Two pieces:
//   1. <ConfirmDialogHost/>  — mounted once at the App root, listens to a
//      module-level subscriber and renders the modal when a request is
//      pushed.
//   2. requestConfirm(req)   — imperative API used by callers; returns a
//      Promise<boolean> that resolves with the user's choice.

export type ConfirmRequest = {
  title: string;
  label?: string;
  bullets?: string[];
  footnote?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
};

type Pending = {
  req: ConfirmRequest;
  resolve: (value: boolean) => void;
};

type Listener = (p: Pending | null) => void;

let current: Pending | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l(current);
}

export function requestConfirm(req: ConfirmRequest): Promise<boolean> {
  // If another request is already on-screen, resolve it as cancelled so
  // we don't stack overlapping modals — the new one takes over.
  if (current) {
    current.resolve(false);
    current = null;
  }
  return new Promise<boolean>((resolve) => {
    current = { req, resolve };
    emit();
  });
}

export function ConfirmDialogHost() {
  const [pending, setPending] = useState<Pending | null>(current);

  useEffect(() => {
    const l: Listener = (p) => setPending(p);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  if (!pending) return null;

  const close = (ok: boolean) => {
    if (!current) return;
    const r = current.resolve;
    current = null;
    emit();
    r(ok);
  };

  return createPortal(
    <ConfirmDialog
      req={pending.req}
      onCancel={() => close(false)}
      onConfirm={() => close(true)}
    />,
    document.body,
  );
}

function ConfirmDialog({
  req,
  onCancel,
  onConfirm,
}: {
  req: ConfirmRequest;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const tone = req.tone ?? "danger";
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  // Focus the safe (cancel) button on open, lock body scroll, restore
  // focus on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      previous?.focus?.();
    };
  }, []);

  // Esc cancels, Enter confirms, Tab is trapped between the two buttons.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        onConfirm();
        return;
      }
      if (e.key === "Tab") {
        const a = cancelRef.current;
        const b = confirmRef.current;
        if (!a || !b) return;
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === a) {
            e.preventDefault();
            b.focus();
          }
        } else {
          if (active === b) {
            e.preventDefault();
            a.focus();
          }
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, onConfirm]);

  // Tailwind's JIT only picks up classes that appear literally in the
  // source — dynamic `bg-${tone}` strings would never make it into the
  // generated stylesheet. Keep these as full static strings per tone.
  const t =
    tone === "danger"
      ? {
          accentBar: "bg-uipath-danger",
          iconBg: "bg-uipath-danger/10 text-uipath-danger",
          bullet: "bg-uipath-danger",
          confirmBtn:
            "bg-uipath-danger hover:bg-uipath-danger/90 focus:ring-uipath-danger/40",
        }
      : {
          accentBar: "bg-uipath-orange",
          iconBg: "bg-uipath-orange/10 text-uipath-orange",
          bullet: "bg-uipath-orange",
          confirmBtn:
            "bg-uipath-orange hover:bg-uipath-orangeDark focus:ring-uipath-orange/40",
        };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      className="fixed inset-0 z-[100] flex items-center justify-center px-4 py-6"
    >
      <style>{`
        @keyframes confirmDialogFade {
          from { opacity: 0; }
          to   { opacity: 1; }
        }
        @keyframes confirmDialogPop {
          from { opacity: 0; transform: translateY(8px) scale(0.96); }
          to   { opacity: 1; transform: translateY(0)   scale(1); }
        }
      `}</style>

      {/* Backdrop */}
      <button
        type="button"
        aria-label="Cancel"
        onClick={onCancel}
        className="absolute inset-0 cursor-default bg-uipath-ink/55 backdrop-blur-sm"
        style={{ animation: "confirmDialogFade 160ms ease-out both" }}
      />

      {/* Card */}
      <div
        className="relative w-full max-w-md overflow-hidden rounded-2xl border border-uipath-line bg-white shadow-card"
        style={{ animation: "confirmDialogPop 200ms cubic-bezier(0.2, 0.8, 0.2, 1) both" }}
      >
        {/* Top accent stripe — colored by tone */}
        <div className={`h-[3px] ${t.accentBar}`} />

        <div className="px-6 pt-6 pb-2 flex items-start gap-4">
          <span
            className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${t.iconBg}`}
            aria-hidden
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 6h18" />
              <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
              <path d="M10 11v6" />
              <path d="M14 11v6" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <h2
              id="confirm-dialog-title"
              className="text-base font-bold text-uipath-ink leading-snug"
            >
              {req.title}
            </h2>
            {req.label && (
              <div
                className="mt-2 truncate rounded-md border border-uipath-line bg-uipath-cloud px-2.5 py-1.5 text-xs font-mono text-uipath-slate"
                title={req.label}
              >
                {req.label}
              </div>
            )}
          </div>
        </div>

        {req.bullets && req.bullets.length > 0 && (
          <div className="px-6 pt-3">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-uipath-muted">
              This will remove from your UiPath tenant
            </p>
            <ul className="mt-2 space-y-1.5">
              {req.bullets.map((b, i) => (
                <li
                  key={i}
                  className="flex items-start gap-2 text-xs text-uipath-slate"
                >
                  <span
                    aria-hidden
                    className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${t.bullet}`}
                  />
                  <span className="leading-relaxed">{b}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {req.footnote && (
          <div className="mx-6 mt-4 flex items-start gap-2 rounded-md border border-uipath-danger/25 bg-uipath-danger/5 px-3 py-2 text-[11px] font-medium text-uipath-danger">
            <svg
              aria-hidden
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="mt-0.5 shrink-0"
            >
              <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <span>{req.footnote}</span>
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-2 border-t border-uipath-line bg-uipath-cloud/40 px-6 py-3">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="rounded-md border border-uipath-line bg-white px-4 py-1.5 text-xs font-semibold text-uipath-slate transition hover:border-uipath-muted hover:text-uipath-ink focus:outline-none focus:ring-2 focus:ring-uipath-line"
          >
            {req.cancelLabel ?? "Cancel"}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            className={`inline-flex items-center gap-1.5 rounded-md ${t.confirmBtn} px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition focus:outline-none focus:ring-2`}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M3 6h18" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            </svg>
            {req.confirmLabel ?? "Delete"}
          </button>
        </div>
      </div>
    </div>
  );
}
