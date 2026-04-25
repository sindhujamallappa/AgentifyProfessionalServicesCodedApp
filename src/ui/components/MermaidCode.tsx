
import { Children, isValidElement, useEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

/* -----------------------------------------------------------------------
   Lazy-load mermaid (~500 KB). Initialised once with "base" theme so
   every variable we provide is authoritative — no built-in overrides.
   ----------------------------------------------------------------------- */

const MERMAID_LIGHT = {
  primaryColor: "#FFE7DE",
  primaryTextColor: "#11213D",
  primaryBorderColor: "#FA4616",
  secondaryColor: "#F0F9FC",
  secondaryTextColor: "#11213D",
  secondaryBorderColor: "#D5E3E8",
  tertiaryColor: "#E8F4F8",
  tertiaryTextColor: "#3C4858",
  tertiaryBorderColor: "#D5E3E8",
  lineColor: "#3C4858",
  textColor: "#11213D",
  mainBkg: "#FFE7DE",
  nodeBorder: "#FA4616",
  nodeTextColor: "#11213D",
  edgeLabelBackground: "#FFFFFF",
  defaultLinkColor: "#3C4858",
  clusterBkg: "#F0F9FC",
  clusterBorder: "#D5E3E8",
  titleColor: "#11213D",
  actorBkg: "#FFE7DE",
  actorBorder: "#FA4616",
  actorTextColor: "#11213D",
  actorLineColor: "#3C4858",
  signalColor: "#3C4858",
  signalTextColor: "#11213D",
  noteBkgColor: "#F0F9FC",
  noteBorderColor: "#D5E3E8",
  noteTextColor: "#11213D",
  activationBkgColor: "#FFE7DE",
  activationBorderColor: "#FA4616",
  background: "#FFFFFF",
  fontFamily: "system-ui, sans-serif",
  fontSize: "14px",
};

const MERMAID_DARK = {
  primaryColor: "#4A1A0A",
  primaryTextColor: "#F0F4F5",
  primaryBorderColor: "#FA4616",
  secondaryColor: "#1D2D34",
  secondaryTextColor: "#C8D8DF",
  secondaryBorderColor: "#425259",
  tertiaryColor: "#253840",
  tertiaryTextColor: "#A8B5B9",
  tertiaryBorderColor: "#425259",
  lineColor: "#7A9098",
  textColor: "#F0F4F5",
  mainBkg: "#4A1A0A",
  nodeBorder: "#FA4616",
  nodeTextColor: "#F0F4F5",
  edgeLabelBackground: "#253840",
  defaultLinkColor: "#7A9098",
  clusterBkg: "#1D2D34",
  clusterBorder: "#425259",
  titleColor: "#F0F4F5",
  actorBkg: "#4A1A0A",
  actorBorder: "#FA4616",
  actorTextColor: "#F0F4F5",
  actorLineColor: "#7A9098",
  signalColor: "#7A9098",
  signalTextColor: "#F0F4F5",
  noteBkgColor: "#1D2D34",
  noteBorderColor: "#425259",
  noteTextColor: "#C8D8DF",
  activationBkgColor: "#4A1A0A",
  activationBorderColor: "#FA4616",
  background: "#172125",
  fontFamily: "system-ui, sans-serif",
  fontSize: "14px",
};

let mermaidLib: Awaited<typeof import("mermaid")> | null = null;
let mermaidLoadPromise: Promise<void> | null = null;
let mermaidAppliedTheme: "light" | "dark" = "light";

function applyMermaidTheme(
  mod: Awaited<typeof import("mermaid")>,
  dark: boolean,
) {
  const want = dark ? "dark" : "light";
  if (mermaidAppliedTheme === want && mermaidLib) return;
  mermaidAppliedTheme = want;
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

/* -----------------------------------------------------------------------
   Sanitise LLM-generated mermaid source.
   ----------------------------------------------------------------------- */

function sanitizeMermaid(raw: string): string {
  let s = raw
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2013|\u2014/g, "-")
    .replace(/<br\s*\/>/gi, "<br>")
    .trim();

  if (s.startsWith("```")) {
    s = s.replace(/^```[a-zA-Z]*\n?/, "").replace(/```$/, "").trim();
  }

  // Pre-pass: strip commas inside any bracketed / parenthesised / braced
  // node label and inside pipe-wrapped edge labels. Commas inside
  // `A[label, with comma]` or `-->|foo, bar|` break mermaid's flowchart
  // parser, and simply quoting doesn't always rescue them (older
  // mermaid versions + certain label shapes still error). Mirrors the
  // backend `_MERMAID_RISKY` scrub so the web preview and the exported
  // docx PNG render identically.
  const scrubCommas = (inner: string) => inner.replace(/,/g, " ");
  s = s.replace(/(\[)([^\]\n]*)(\])/g, (_m, o, c, cl) => `${o}${scrubCommas(c)}${cl}`);
  s = s.replace(/(\()([^)\n]*)(\))/g, (_m, o, c, cl) => `${o}${scrubCommas(c)}${cl}`);
  s = s.replace(/(\{)([^}\n]*)(\})/g, (_m, o, c, cl) => `${o}${scrubCommas(c)}${cl}`);

  const needsQuoting = /[():,/?&%#]/;
  const shapeRe =
    /(\s|^)([A-Za-z_][\w-]*)\s*(\[\[|\[\(|\(\(|\(\[|\{\{|\{|\[|\(|>)([^\]\)\}>\n"]+?)(\]\]|\)\]|\)\)|\]\)|\}\}|\}|\]|\)|\])/g;
  s = s.replace(shapeRe, (_m, pre, id, open, label, close) => {
    const trimmed = label.trim().replace(/\//g, "-");
    if (trimmed.startsWith('"') || !needsQuoting.test(trimmed)) {
      return `${pre}${id}${open}${trimmed}${close}`;
    }
    return `${pre}${id}${open}"${trimmed}"${close}`;
  });

  // Replace "/" and "," in edge labels (|label| syntax) to prevent
  // rendering errors. Commas in edge labels also trip mermaid's parser.
  s = s.replace(
    /\|([^|]+)\|/g,
    (_m, lbl: string) => `|${lbl.replace(/\//g, "-").replace(/,/g, " ")}|`,
  );

  s = s.replace(
    /([A-Za-z_][\w-]*)\{(?!\{)([^}]+)\}(?!\})/g,
    "$1{{$2}}",
  );

  s = s.replace(/\r\n?/g, "\n");
  return s;
}

/* -----------------------------------------------------------------------
   Helpers
   ----------------------------------------------------------------------- */

function looksLikeCompleteDiagram(code: string): boolean {
  const trimmed = code.trim();
  if (trimmed.length < 20) return false;
  const hasHeader =
    /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|mindmap|timeline|quadrantChart)/m.test(
      trimmed,
    );
  if (!hasHeader) return false;
  return /-->|---|==>|-.->|:::|->/.test(trimmed);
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
    if (!looksLikeCompleteDiagram(code)) return;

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

  const streaming = !rendered && !looksLikeCompleteDiagram(code);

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
