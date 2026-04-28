
import { Children, isValidElement, useEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import {
  MERMAID_DARK,
  MERMAID_LIGHT,
  looksLikeCompleteMermaidDiagram,
  sanitizeMermaid,
} from "../../shared/mermaid";

/* -----------------------------------------------------------------------
   Lazy-load mermaid (~500 KB). Initialised once with "base" theme so
   every variable we provide is authoritative — no built-in overrides.
   ----------------------------------------------------------------------- */

let mermaidLib: Awaited<typeof import("mermaid")> | null = null;
let mermaidLoadPromise: Promise<void> | null = null;

function applyMermaidTheme(
  mod: Awaited<typeof import("mermaid")>,
  dark: boolean,
) {
  mod.default.initialize({
    startOnLoad: false,
    theme: "base",
    themeVariables: dark ? MERMAID_DARK : MERMAID_LIGHT,
    securityLevel: "loose",
    flowchart: { curve: "basis", padding: 16 },
  });
}

function loadMermaid(dark: boolean): Promise<void> {
  if (!mermaidLoadPromise) {
    mermaidLoadPromise = import("mermaid").then((mod) => {
      mermaidLib = mod;
      applyMermaidTheme(mod, dark);
    });
  } else if (mermaidLib) {
    applyMermaidTheme(mermaidLib, dark);
  }
  return mermaidLoadPromise;
}

let _mermaidIdCounter = 0;

function extractText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement(node)) {
    return extractText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

/* -----------------------------------------------------------------------
   MermaidBlock — renders mermaid to SVG client-side, then displays the
   SVG inside an <iframe srcdoc>. The iframe boundary gives total CSS
   isolation — no Tailwind resets, no dark-mode overrides can leak in.
   Height is synced via postMessage from inside the iframe.
   ----------------------------------------------------------------------- */

function MermaidBlock({ source }: { source: string }) {
  const code = sanitizeMermaid(source);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const instanceId = useRef(`mi-${Math.random().toString(36).slice(2)}`);
  const [height, setHeight] = useState(200);
  const [svgHtml, setSvgHtml] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);
  const [isDark, setIsDark] = useState(false);

  // Track dark mode changes — re-render diagram when theme switches.
  useEffect(() => {
    const html = document.documentElement;
    setIsDark(html.classList.contains("dark"));
    const observer = new MutationObserver(() => {
      const nowDark = html.classList.contains("dark");
      setIsDark((prev) => {
        if (prev !== nowDark) setSvgHtml(null); // clear stale SVG
        return nowDark;
      });
    });
    observer.observe(html, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  // Render mermaid to SVG string (runs in the parent page, not in the iframe).
  useEffect(() => {
    if (!looksLikeCompleteMermaidDiagram(code)) return;

    let cancelled = false;
    const renderId = `mermaid-${++_mermaidIdCounter}-${Date.now()}`;

    loadMermaid(isDark)
      .then(async () => {
        const mod = mermaidLib!;
        try {
          applyMermaidTheme(mod, isDark);
          await mod.default.parse(code);
          const { svg } = await mod.default.render(renderId, code);
          if (!cancelled) {
            setSvgHtml(svg);
            setErr(null);
            setRendered(true);
          }
        } catch (e) {
          if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
        } finally {
          const stale = document.getElementById(renderId);
          if (stale) stale.remove();
        }
      })
      .catch((e) => {
        if (!cancelled) setErr(String(e));
      });

    return () => { cancelled = true; };
  }, [code, isDark]);

  // Listen for height reports — scoped to this instance's ID so multiple
  // diagrams on the same page don't overwrite each other's heights.
  useEffect(() => {
    const id = instanceId.current;
    function onMessage(e: MessageEvent) {
      if (
        e.data &&
        typeof e.data === "object" &&
        e.data.type === "mermaid-height" &&
        e.data.id === id &&
        typeof e.data.height === "number"
      ) {
        setHeight(e.data.height);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const streaming = !rendered && !looksLikeCompleteMermaidDiagram(code);

  if (streaming) {
    return (
      <div className="my-3 rounded-md border border-uipath-line bg-white p-4">
        <div className="text-xs italic text-uipath-muted flex items-center gap-2">
          <span className="inline-block h-2 w-2 rounded-full bg-uipath-orange animate-pulse" />
          Drawing diagram…
          <pre className="ml-auto text-[10px] font-mono text-uipath-muted/70 truncate max-w-[50%]">
            {code.slice(0, 60)}
          </pre>
        </div>
      </div>
    );
  }

  if (err) {
    return (
      <div className="my-3 rounded-md border border-uipath-line bg-white p-4">
        <details open>
          <summary className="text-xs text-uipath-danger mb-2 cursor-pointer">
            Mermaid error — click to see source ({err.split("\n")[0].slice(0, 100)})
          </summary>
          <pre className="text-[11px] text-uipath-muted whitespace-pre-wrap bg-uipath-cloud p-2 rounded mt-2 font-mono">
            {code
              .split("\n")
              .map((line, i) => `${String(i + 1).padStart(3)}  ${line}`)
              .join("\n")}
          </pre>
        </details>
      </div>
    );
  }

  if (!svgHtml) {
    return (
      <div className="my-3 rounded-md border border-uipath-line bg-white p-4">
        <div className="text-xs italic text-uipath-muted">Rendering…</div>
      </div>
    );
  }

  const bgColor = isDark ? "#172125" : "#ffffff";

  // Self-contained HTML document for the iframe. The script inside
  // measures content height and posts it to the parent so we can
  // size the iframe exactly — no scrollbars, no wasted space.
  const srcdoc = `<!DOCTYPE html>
<html><head><style>
  *, *::before, *::after { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { background: ${bgColor}; overflow: hidden; }
  .wrap { display: flex; justify-content: center; padding: 8px; }
  .wrap svg { max-width: 100%; height: auto; }
</style></head><body>
  <div class="wrap">${svgHtml}</div>
  <script>
    var instanceId = ${JSON.stringify(instanceId.current)};
    function report() {
      var h = document.querySelector('.wrap').scrollHeight;
      parent.postMessage({ type: 'mermaid-height', id: instanceId, height: h + 16 }, '*');
    }
    report();
    new ResizeObserver(report).observe(document.querySelector('.wrap'));
  </script>
</body></html>`;

  return (
    <div className="my-3 rounded-md border border-uipath-line overflow-hidden">
      <iframe
        ref={iframeRef}
        srcDoc={srcdoc}
        sandbox="allow-scripts"
        title="Mermaid diagram"
        style={{
          width: "100%",
          height,
          border: "none",
          display: "block",
          background: bgColor,
        }}
      />
    </div>
  );
}

/* -----------------------------------------------------------------------
   Exported overrides for react-markdown / Streamdown / MDEditor.
   Detect mermaid fenced code blocks → MermaidBlock. Everything else
   falls through to default <pre>/<code>.
   ----------------------------------------------------------------------- */

export function MermaidPre({
  children,
  className: preClassName,
  ...props
}: {
  children?: ReactNode;
  className?: string;
} & React.HTMLAttributes<HTMLPreElement>) {
  const childArray = Children.toArray(children);

  const mermaidBlock = childArray.find(
    (c) => isValidElement(c) && c.type === MermaidBlock,
  );
  if (mermaidBlock) return <>{mermaidBlock}</>;

  const codeEl = childArray.find(
    (c): c is ReactElement<{ className?: string; children?: ReactNode }> =>
      isValidElement(c) &&
      (c.type === "code" ||
        (typeof c.type === "string" && c.type === "code") ||
        (typeof c.type === "object" &&
          (c.type as { displayName?: string }).displayName === "code") ||
        (typeof c.type === "function" &&
          ((c.type as { displayName?: string }).displayName === "code" ||
            (c.type as Function).name === "code"))),
  );

  const codeClassName = codeEl?.props.className ?? "";
  const isMermaid =
    /language-mermaid/i.test(codeClassName) ||
    /language-mermaid/i.test(preClassName ?? "");
  if (isMermaid) {
    const source = extractText(codeEl?.props.children ?? children).replace(/\n$/, "");
    return <MermaidBlock source={source} />;
  }

  const rawText = extractText(children);
  if (
    /^\s*(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|mindmap)/m.test(rawText)
  ) {
    return <MermaidBlock source={rawText.replace(/\n$/, "")} />;
  }

  return (
    <pre className={preClassName} {...props}>
      {children}
    </pre>
  );
}

export function MermaidCode({
  className,
  children,
  ...props
}: {
  inline?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const isMermaid = /language-mermaid/.test(className ?? "");
  if (isMermaid) {
    const source = extractText(children).replace(/\n$/, "");
    return <MermaidBlock source={source} />;
  }
  return (
    <code className={className} {...props}>
      {children}
    </code>
  );
}
