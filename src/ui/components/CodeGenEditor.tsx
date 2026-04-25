
import { useEffect, useMemo, useRef, useState } from "react";
import {
  openStageInStudio,
  saveStageOutput,
  stageZipUrl,
  type StageDetail,
} from "@/lib/api";

// =======================================================================
//  Phase IV HITL editor — Generated UiPath code.
//
//  Payload shape (mirrors backend/app/services/stages/code_gen.py):
//
//    {
//      project_type: "rpa" | "agent" | "maestro" | "mixed",
//      files: [
//        { path, language, role, source_section, content }
//      ],
//      skill_mapping: { "Main.xaml": "uipath-rpa", ... },
//      todo_count: number,
//      validation_status: "ok" | "errors" | "skipped" | "cli_missing",
//      validation_errors: [{ path, line, message, kind }]
//    }
//
//  Layout: file tree on the left, shiki-highlighted viewer on the right
//  with an "Edit" toggle that drops into a plain textarea. Autosaves via
//  the same 800 ms debounce pattern as TestCaseEditor. Top action row
//  has "Download ZIP" (link) and "Open in Studio" (POST) buttons.
// =======================================================================

type CodeFile = {
  path: string;
  language: string;
  role: string;
  source_section: string;
  content: string;
};

type ValidationError = {
  path: string;
  line: number;
  message: string;
  kind: "selector_todo" | "broken";
};

type CodePayload = {
  project_type: string;
  files: CodeFile[];
  skill_mapping: Record<string, string>;
  todo_count: number;
  validation_status: string;
  validation_errors: ValidationError[];
};

const TODO_MARKER = "TODO_SELECTOR";

function normalize(input: unknown): CodePayload {
  const obj = (input ?? {}) as Record<string, unknown>;
  const filesRaw = Array.isArray(obj.files)
    ? (obj.files as Array<Record<string, unknown>>)
    : [];
  const files: CodeFile[] = filesRaw.map((f) => ({
    path: String(f.path ?? ""),
    language: String(f.language ?? "text"),
    role: String(f.role ?? "scaffold"),
    source_section: String(f.source_section ?? ""),
    content: String(f.content ?? ""),
  })).filter((f) => f.path.length > 0);
  const errorsRaw = Array.isArray(obj.validation_errors)
    ? (obj.validation_errors as Array<Record<string, unknown>>)
    : [];
  const errors: ValidationError[] = errorsRaw.map((e) => ({
    path: String(e.path ?? ""),
    line: Number(e.line ?? 0) || 0,
    message: String(e.message ?? ""),
    kind: (String(e.kind ?? "broken") === "selector_todo"
      ? "selector_todo"
      : "broken") as ValidationError["kind"],
  }));
  return {
    project_type: String(obj.project_type ?? "rpa"),
    files,
    skill_mapping:
      obj.skill_mapping && typeof obj.skill_mapping === "object"
        ? (obj.skill_mapping as Record<string, string>)
        : {},
    todo_count: Number(obj.todo_count ?? 0) || 0,
    validation_status: String(obj.validation_status ?? "skipped"),
    validation_errors: errors,
  };
}

type Props = {
  stage: StageDetail;
  readOnly?: boolean;
};

export function CodeGenEditor({ stage, readOnly = false }: Props) {
  const [payload, setPayload] = useState<CodePayload>(() =>
    normalize(stage.output?.content_json),
  );
  const [selected, setSelected] = useState<string>(
    () => normalize(stage.output?.content_json).files[0]?.path ?? "",
  );
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [studioMsg, setStudioMsg] = useState<string | null>(null);
  const [studioBusy, setStudioBusy] = useState(false);

  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!dirtyRef.current) {
      const next = normalize(stage.output?.content_json);
      setPayload(next);
      if (!next.files.find((f) => f.path === selected) && next.files[0]) {
        setSelected(next.files[0].path);
      }
    }
  }, [stage.output?.id, stage.output?.version]);

  function scheduleSave(next: CodePayload) {
    if (readOnly) return;
    dirtyRef.current = true;
    setPayload(next);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      void doSave(next);
    }, 800);
  }

  async function doSave(next: CodePayload) {
    setSaving(true);
    setError(null);
    try {
      await saveStageOutput(
        stage.id,
        next as unknown as Record<string, unknown>,
      );
      dirtyRef.current = false;
      setSavedAt(new Date());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  function updateFileContent(path: string, content: string) {
    const files = payload.files.map((f) =>
      f.path === path ? { ...f, content } : f,
    );
    const todo_count = files.reduce(
      (acc, f) => acc + (f.content.match(/TODO_SELECTOR/g)?.length ?? 0),
      0,
    );
    scheduleSave({ ...payload, files, todo_count });
  }

  async function onOpenInStudio() {
    setStudioBusy(true);
    setStudioMsg(null);
    try {
      const res = await openStageInStudio(stage.id);
      setStudioMsg(res.hint || res.status);
    } catch (e) {
      setStudioMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setStudioBusy(false);
    }
  }

  const activeFile = useMemo(
    () => payload.files.find((f) => f.path === selected) ?? null,
    [payload.files, selected],
  );

  const tree = useMemo(() => buildTree(payload.files), [payload.files]);

  return (
    <div className="card p-0 overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap border-b border-uipath-line bg-gradient-to-r from-uipath-cloud to-transparent px-4 py-2.5">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-uipath-ink">
            Generated UiPath Project
          </span>
          <span className="rounded-full border border-uipath-line bg-white px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
            {payload.project_type}
          </span>
          <span className="text-[10px] text-uipath-muted tabular-nums">
            · {payload.files.length} files · {payload.todo_count} TODO selectors
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
              payload.validation_status === "ok"
                ? "bg-uipath-success/10 text-uipath-success"
                : payload.validation_status === "errors"
                  ? "bg-uipath-danger/10 text-uipath-danger"
                  : "bg-uipath-line text-uipath-muted"
            }`}
            title={`Validation status: ${payload.validation_status}`}
          >
            {payload.validation_status}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <a
            href={stageZipUrl(stage.id)}
            download
            className="inline-flex items-center gap-1 rounded-md border border-uipath-line bg-white px-3 py-1.5 text-xs font-semibold text-uipath-ink hover:border-uipath-orange hover:text-uipath-orange transition"
          >
            ↓ Download ZIP
          </a>
          <button
            type="button"
            onClick={onOpenInStudio}
            disabled={studioBusy}
            className="inline-flex items-center gap-1 rounded-md bg-uipath-orange px-3 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-uipath-orangeDark transition disabled:opacity-60"
          >
            {studioBusy ? "Opening…" : "🚀 Open in Studio"}
          </button>
        </div>
      </div>

      {/* Banner — regeneration warning */}
      {!readOnly && (
        <div className="border-b border-uipath-line bg-uipath-cloud/40 px-4 py-2 text-[11px] text-uipath-muted">
          These files were generated by the agent. Edits are autosaved.
          Re-running `code_gen` will overwrite them. For UI activities,
          resolve every <code className="font-mono text-uipath-orange">{TODO_MARKER}</code> marker at the client site via
          `uip rpa uia-configure-target` (see `selectors_checklist.md`).
        </div>
      )}

      {studioMsg && (
        <div className="border-b border-uipath-line bg-uipath-orange/5 px-4 py-2 text-[11px] text-uipath-ink">
          <span className="font-semibold">Studio:</span> {studioMsg}
        </div>
      )}

      {/* Body — file tree + viewer */}
      <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside className="border-b lg:border-b-0 lg:border-r border-uipath-line bg-uipath-cloud/30 max-h-[70vh] overflow-y-auto">
          <div className="px-3 pt-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-uipath-muted">
            Files
          </div>
          <FileTree
            tree={tree}
            selected={selected}
            onSelect={(path) => {
              setSelected(path);
              setEditing(false);
            }}
            files={payload.files}
          />
        </aside>

        <div className="min-w-0 flex flex-col max-h-[70vh]">
          {activeFile ? (
            <>
              <div className="flex items-center justify-between gap-2 border-b border-uipath-line bg-white px-4 py-2">
                <div className="flex items-center gap-2 min-w-0">
                  <code className="truncate text-[11px] font-mono text-uipath-ink">
                    {activeFile.path}
                  </code>
                  <span className="rounded-full border border-uipath-line px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-uipath-muted">
                    {activeFile.language}
                  </span>
                  {activeFile.content.includes(TODO_MARKER) && (
                    <span className="rounded-full bg-uipath-orange/10 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-uipath-orange">
                      TODOs inside
                    </span>
                  )}
                </div>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => setEditing((v) => !v)}
                    className="text-[11px] font-semibold text-uipath-orange hover:text-uipath-orangeDark"
                  >
                    {editing ? "Preview" : "Edit"}
                  </button>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-auto bg-white">
                {editing && !readOnly ? (
                  <textarea
                    value={activeFile.content}
                    onChange={(e) =>
                      updateFileContent(activeFile.path, e.target.value)
                    }
                    spellCheck={false}
                    className="block w-full h-full min-h-[50vh] resize-none border-0 bg-white p-4 font-mono text-[12px] leading-5 text-uipath-ink outline-none"
                  />
                ) : (
                  <CodeViewer
                    content={activeFile.content}
                    language={activeFile.language}
                  />
                )}
              </div>
            </>
          ) : (
            <div className="p-8 text-center text-xs italic text-uipath-muted">
              No files generated yet.
            </div>
          )}
        </div>
      </div>

      {/* Footer — save state + validation summary */}
      <div className="flex items-center justify-between gap-3 border-t border-uipath-line bg-white px-4 py-2 text-[11px]">
        <div className="text-uipath-muted">
          {saving
            ? "Saving…"
            : error
              ? <span className="text-uipath-danger">{error}</span>
              : savedAt
                ? `Saved ${savedAt.toLocaleTimeString()}`
                : ""}
        </div>
        <div className="text-uipath-muted">
          {payload.validation_errors.length > 0 && (
            <span>
              {payload.validation_errors.filter((e) => e.kind === "broken").length} blocking ·{" "}
              {payload.validation_errors.filter((e) => e.kind === "selector_todo").length} selector TODOs
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
//  File tree — group files by top-level folder so 20+ files stay readable.
// ---------------------------------------------------------------------

type TreeNode =
  | { kind: "file"; path: string; name: string }
  | { kind: "folder"; name: string; children: TreeNode[] };

function buildTree(files: CodeFile[]): TreeNode[] {
  const root: Record<string, TreeNode> = {};
  for (const f of files) {
    const parts = f.path.split("/");
    if (parts.length === 1) {
      root[f.path] = { kind: "file", path: f.path, name: parts[0] };
      continue;
    }
    const folder = parts[0];
    const rest = parts.slice(1).join("/");
    if (!root[folder] || root[folder].kind !== "folder") {
      root[folder] = { kind: "folder", name: folder, children: [] };
    }
    (root[folder] as { kind: "folder"; name: string; children: TreeNode[] }).children.push({
      kind: "file",
      path: f.path,
      name: rest,
    });
  }
  return Object.values(root).sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

function FileTree({
  tree,
  selected,
  onSelect,
  files,
}: {
  tree: TreeNode[];
  selected: string;
  onSelect: (path: string) => void;
  files: CodeFile[];
}) {
  return (
    <nav className="p-2 space-y-0.5">
      {tree.map((node) => {
        if (node.kind === "file") {
          return (
            <FileRow
              key={node.path}
              path={node.path}
              name={node.name}
              selected={selected === node.path}
              hasTodo={
                files.find((f) => f.path === node.path)?.content.includes(TODO_MARKER) ?? false
              }
              onClick={() => onSelect(node.path)}
            />
          );
        }
        return (
          <div key={node.name} className="mb-1">
            <div className="px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-uipath-muted">
              {node.name}/
            </div>
            {node.children.map((c) => {
              if (c.kind !== "file") return null;
              return (
                <FileRow
                  key={c.path}
                  path={c.path}
                  name={c.name}
                  indent
                  selected={selected === c.path}
                  hasTodo={
                    files.find((f) => f.path === c.path)?.content.includes(TODO_MARKER) ?? false
                  }
                  onClick={() => onSelect(c.path)}
                />
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}

function FileRow({
  name,
  selected,
  indent,
  hasTodo,
  onClick,
}: {
  path: string;
  name: string;
  selected: boolean;
  indent?: boolean;
  hasTodo: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] transition ${
        indent ? "pl-4" : ""
      } ${
        selected
          ? "bg-uipath-orange/15 text-uipath-orange font-semibold"
          : "text-uipath-slate hover:bg-white hover:text-uipath-ink"
      }`}
    >
      <span className="truncate flex-1">{name}</span>
      {hasTodo && (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-uipath-orange" title="Has TODO_SELECTOR markers" />
      )}
    </button>
  );
}

// ---------------------------------------------------------------------
//  Shiki-based code viewer — lazy-loaded so it stays out of the SSR
//  bundle and the initial page chunk.
// ---------------------------------------------------------------------

const LANG_MAP: Record<string, string> = {
  xml: "xml",
  xaml: "xml",
  csharp: "csharp",
  json: "json",
  python: "python",
  markdown: "markdown",
  yaml: "yaml",
  text: "text",
};

function CodeViewer({ content, language }: { content: string; language: string }) {
  const [html, setHtml] = useState<string>("");
  const lang = LANG_MAP[language] ?? "text";

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const shiki = await import("shiki");
        const out = await shiki.codeToHtml(content, {
          lang,
          theme: "github-light",
        });
        if (!cancelled) setHtml(out);
      } catch (e) {
        if (!cancelled) {
          setHtml(
            `<pre style="padding:1rem;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;white-space:pre-wrap;">${escapeHtml(content)}</pre>`,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [content, lang]);

  return (
    <div
      className="code-viewer text-[12px] leading-5"
      // Shiki returns safe HTML with highlight styles inline.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
